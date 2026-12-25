import { requestBody, decode } from './protocol.js'
import samples from '../samples.json' with { type: 'json' }

function requestHeaders(key = '') {
  const headers = { 'Content-Type':'application/json' }
  if (key.trim()) headers.Authorization = 'Bearer ' + key.trim()
  return headers
}

async function direct(base, key, params) {
  const url = new URL(base)
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
      url.origin === location.origin) throw new Error('请填写独立测试端的 HTTPS 基础地址')
  url.pathname = url.pathname.replace(/\/+$/, '') + '/chat/completions'
  const headers = requestHeaders(key)
  if (url.hostname === 'opencode.ai') headers['x-opencode-session'] = 'session-' + crypto.randomUUID()
  try {
    const response = await fetch(url, {
      method:'POST', headers, body:JSON.stringify(requestBody(params)),
      credentials:'omit', redirect:'error', referrerPolicy:'no-referrer', signal:AbortSignal.timeout(45000)
    })
    const reader = response.body?.pipeThrough(new TextDecoderStream()).getReader()
    let raw = ''
    while (reader) {
      const { done, value } = await reader.read()
      if (done) break
      raw += value
      if (raw.length > 262144) {
        await reader.cancel()
        throw new Error('响应过长')
      }
    }
    return decode(response.status, raw)
  } catch {
    throw new Error('浏览器直连失败，请检查地址、网络和浏览器限制（CSP/CORS）。如需使用本站代理，请手动切换。')
  }
}

async function post(path, payload, key = '') {
  const response = await fetch(path, {
    method:'POST', headers:requestHeaders(key), credentials:'omit',
    redirect:'error', referrerPolicy:'no-referrer', body:JSON.stringify(payload)
  })
  if (path === '/api/probe' && response.status === 429) {
    const wait = Number(response.headers.get('Retry-After')) || 60
    throw new Error('本站代理请求过于频繁，请在 ' + wait + ' 秒后重试，或手动选择浏览器直连。')
  }
  if (!response.ok) throw new Error((path === '/api/probe' ? '云端请求失败，请检查公网 HTTPS 地址和模型参数' : '云端分析失败') + '（' + response.status + '）')
  return response.json()
}

function analyze(rows) {
  // 仅传递数值，避免上游在正文、候选词或错误信息中回显密钥。
  const answers = rows.map(({value}, id) => {
    if (!value) return null
    const tokens = Object.keys(samples.grid[id].rows[0].top)
    return Object.entries(value).map(([token,prob]) => [tokens.indexOf(token),prob])
  })
  return post('/api/analyze', answers)
}

function issue({text,token,top}) {
  if (!text) return '正文为空或响应异常'
  if (!top || !Object.keys(top).length) return '缺少首词概率'
  if (!token || !text.startsWith(token)) return '概率与正文错位'
  if (Object.keys(top).length !== 5) return '有效候选数量异常'
  if (Object.values(top).reduce((s,v) => s+Math.exp(v),0) > 1.0001) return '概率和超限'
}

export async function identify(input, update) {
  const { base_url, model, api_key, concurrency, interval_seconds, auto_supplement } = input
  const ids = samples.grid.map((_,i) => i)
  let total = ids.length
  let sent = 0, completed = 0, next = 0
  const report = () => update({sent,completed,total})
  // 并发任务、跨轮请求与兼容性重试共用同一发送队列。
  let queue = Promise.resolve()
  async function ask(index, stream) {
    let thinking = true
    try {
      while (true) {
        await (queue = queue.then(async () => {
          const delay = next - performance.now()
          if (delay > 0) await new Promise(resolve => setTimeout(resolve,delay))
          next = performance.now() + interval_seconds*1000
          sent++
          report()
        }))
        const params = { model, index, stream, thinking }
        const data = input.transport === 'cloud'
          ? await post('/api/probe', { base_url, mode:'grid', ...params }, api_key)
          : await direct(base_url, api_key ?? '', params)
        if (!data.status) {
          const error = issue(data)
          return { error, value: error ? null : data.top }
        }
        const has = key => data.flags.includes(key)
        if (thinking && has('thinking')) { thinking = false; continue }
        if (stream && has('stream')) { stream = false; continue }
        if (has('logprob')) return { error: '接口拒绝概率参数' }
        if (!stream && has('stream')) return { error: '接口拒绝非流式' }
        throw new Error('测试端请求失败（' + data.status + '），请检查公网地址、密钥、模型和额度。')
      }
    } finally {
      completed++
      report()
    }
  }

  async function collect(group,streams = new Set()) {
    const rows = []
    for (let i=0; i<group.length; i+=concurrency) {
      const batch = await Promise.allSettled(group.slice(i,i+concurrency).map(id => ask(id,streams.has(id))))
      for (const item of batch) {
        if (item.status === 'rejected') throw item.reason
        rows.push(item.value)
      }
    }
    return rows
  }

  const rows = await collect(ids)
  /** @type {Record<string, number>} */
  const issues = {}
  for (const {error} of rows) if (error) issues[error] = (issues[error] ?? 0)+1
  const retry = ids.filter(i => auto_supplement && rows[i].error && rows[i].error !== '接口拒绝概率参数')
  total += retry.length
  report()
  const extra = await collect(retry,new Set(retry.filter(i => rows[i].error === '接口拒绝非流式')))
  retry.forEach((id,i) => { rows[id] = extra[i] })
  return { ...await analyze(rows), issues,
    retried: retry.length, recovered: extra.filter(row => row.value).length }
}