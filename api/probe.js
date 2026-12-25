import { retryAfter } from '../server/rate-limit.js'
import { requestBody, decode } from '../src/protocol.js'
import { lookup } from 'node:dns/promises'
import { request } from 'node:https'
import { randomUUID } from 'node:crypto'
import ipaddr from 'ipaddr.js'
import samples from '../samples.json' with { type: 'json' }

// 固定本次连接的公网地址，保留原主机名用于 TLS 证书校验，不跟随重定向。
async function send(url, body, authorization) {
  const host = url.hostname.replace(/^\[|\]$/g, '')
  const { address, family } = await lookup(host)
  if (ipaddr.process(address).range() !== 'unicast') return [0, '']
  return new Promise((resolve, reject) => {
    const headers = { 'Content-Type': 'application/json' }
    if (authorization) headers.Authorization = authorization
    if (host === 'opencode.ai') headers['x-opencode-session'] = 'session-' + randomUUID()
    const req = request(url, {
      agent: false, family, method: 'POST', headers, signal: AbortSignal.timeout(45000),
      lookup: (_, options, done) => done(null, address, family)
    }, res => {
      let raw = ''
      res.setEncoding('utf8')
      res.on('data', part => {
        raw += part
        if (raw.length > 262144) res.destroy(new Error('响应过长'))
      })
      res.on('error', reject)
      res.on('end', () => resolve([res.statusCode, raw]))
    })
    req.on('error', reject)
    req.end(JSON.stringify(body))
  })
}

export default async function probe(req, res) {
  function reply(status, value) {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    res.end(JSON.stringify(value))
  }
  if (req.method !== 'POST') return reply(405, {})
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') return reply(415, {})
  const wait = retryAfter(req)
  if (wait) {
    res.setHeader('Retry-After', String(wait))
    return reply(429, { retry_after: wait })
  }
  const authorization = req.headers.authorization
  if (authorization && (authorization.length > 4103 || !/^Bearer [^\s]+$/i.test(authorization))) return reply(400, {})
  let input, url
  try {
    input = req.body
    if (!input) {
      let raw = ''
      req.setEncoding('utf8')
      for await (const part of req) {
        raw += part
        if (raw.length > 8192) return reply(413, {})
      }
      input = JSON.parse(raw)
    }
    url = new URL(input.base_url)
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
        input.mode !== 'grid' || !Number.isInteger(input.index) ||
        !samples.grid[input.index] || typeof input.model !== 'string' || !input.model.trim() ||
        input.model.length > 200 || input.api_key !== undefined)
      return reply(400, {})
    url.pathname = url.pathname.replace(/\/+$/, '') + '/chat/completions'
  } catch { return reply(400, {}) }

  try {
    const [status, raw] = await send(url, requestBody(input), authorization)
    if (!status) return reply(403, {})
    return reply(200, decode(status,raw))
  } catch { return reply(502, {}) }
}
