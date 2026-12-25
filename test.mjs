import { retryAfter } from './server/rate-limit.js'
import https from 'node:https'
import { syncBuiltinESMExports } from 'node:module'
import { PassThrough } from 'node:stream'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { identify } from './src/identify.js'
import probe from './api/probe.js'
import { parseReply } from './src/protocol.js'
import analyze from './api/analyze.js'
import samples from './samples.json' with { type: 'json' }

// 验证滑动窗口边界和不同来源的独立额度。
const client = { headers:{}, socket:{ remoteAddress:'192.0.2.1' } }
const start = Date.now()
for (let i=0; i<120; i++) assert.equal(retryAfter(client,start+i),0)
assert.equal(retryAfter(client,start+1000),59)
assert.equal(retryAfter({...client,socket:{remoteAddress:'192.0.2.2'}},start+1000),0)
assert.equal(retryAfter(client,start+60000),0)
assert.equal(retryAfter(client,start+60000),1)

// 模拟上游 HTTPS 连接，验证代理只转发当次请求的密钥。
const originalRequest = https.request
const forwarded = []
https.request = (url, options, respond) => {
  const req = new PassThrough()
  let body = ''
  req.on('data', part => { body += part })
  req.on('end', () => {
    forwarded.push([options.headers.Authorization, body.includes('test-secret')])
    const res = new PassThrough()
    res.statusCode = 200
    respond(res)
    res.end('{"choices":[]}')
  })
  return req
}
syncBuiltinESMExports()
const server = createServer(probe).listen(0,'127.0.0.1')
await once(server,'listening')
try {
  for (const [base_url, expected, mode='grid'] of [['https://127.0.0.1',400,'text'],['http://example.org',400],['https://127.0.0.1',403],['https://[::1]',403],['https://169.254.169.254',403]]) {
    const res = await fetch('http://127.0.0.1:'+server.address().port, {
      method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({base_url,model:'test',mode,index:0})
    })
    assert.equal(res.status,expected)
  }
  for (const authorization of ['Bearer test-secret', '', 'Basic invalid']) {
    const headers = {'Content-Type':'application/json'}
    if (authorization) headers.Authorization = authorization
    const res = await fetch('http://127.0.0.1:'+server.address().port, {
      method:'POST', headers,
      body:JSON.stringify({base_url:'https://1.1.1.1/v1',model:'test',mode:'grid',index:0})
    })
    assert.equal(res.status,authorization === 'Basic invalid' ? 400 : 200)
    assert.equal(res.headers.get('cache-control'),'no-store')
    assert.equal((await res.text()).includes('test-secret'),false)
  }
  // 前面已发送 8 次请求，使用无效正文验证限流早于上游调用。
  for (let i=8; i<=120; i++) {
    const res = await fetch('http://127.0.0.1:'+server.address().port, {
      method:'POST', headers:{'Content-Type':'application/json','X-Forwarded-For':'192.0.2.'+i},
      body:'{}'
    })
    assert.equal(res.status,i===120 ? 429 : 400)
    if (i===120) {
      const wait = Number(res.headers.get('Retry-After'))
      assert.ok(wait > 0 && wait <= 60)
      assert.equal((await res.json()).retry_after,wait)
    }
  }
  assert.deepEqual(forwarded,[['Bearer test-secret',false],[undefined,false]])
} finally {
  server.close()
  https.request = originalRequest
  syncBuiltinESMExports()
}

assert.equal(parseReply('data: {"choices":[{"delta":{"content":"鱼"}}]}\n\ndata: [DONE]').text,'鱼')
assert.equal(parseReply('{"choices":[{"message":{"content":"雨"}}]}').text,'雨')
const nativeFetch = globalThis.fetch
const analysis = createServer(analyze).listen(0,'127.0.0.1')
await once(analysis,'listening')
const endpoint = 'http://127.0.0.1:'+analysis.address().port
try {
  const input = {transport:'cloud',api_key:'test-secret',base_url:'https://test.invalid/v1',model:'test-model',concurrency:3,interval_seconds:0,auto_supplement:true}
  let last, reply
  const run = () => identify(input,event => last=event)
  globalThis.location = {origin:'https://site.invalid'}
  let directCalls = 0, analyses = 0
  const route = async (url,options) => {
    const body = JSON.parse(options.body)
    if (url === '/api/analyze') {
      analyses++
      assert.equal(options.credentials,'omit')
      assert.deepEqual(options.headers,{'Content-Type':'application/json'})
      assert.equal(options.body.includes('"'),false)
      return nativeFetch(endpoint,options)
    }
    if (url === '/api/probe') {
      assert.equal(input.transport,'cloud')
      assert.equal('api_key' in body,false)
      assert.equal(options.headers.Authorization,'Bearer test-secret')
      assert.equal(options.redirect,'error')
      return Response.json(reply(body))
    }
    directCalls++
    assert.equal(String(url),'https://test.invalid/v1/chat/completions')
    assert.equal(options.headers.Authorization,'Bearer test-secret')
    assert.equal(options.redirect,'error')
    assert.equal(body.top_logprobs,5)
    assert.equal(body.model,'test-model')
    const index = samples.grid.findIndex(row => row.prompt === body.messages[0].content)
    const {token,top} = official({index})
    const top_logprobs = Object.entries(top).map(([token,logprob]) => ({token,logprob}))
    return Response.json({choices:[{message:{content:token+'test-secret'},logprobs:{content:[{token,top_logprobs}]}}]})
  }
  function official({index}) {
    const {top} = samples.grid[index].rows[0]
    const token = Object.keys(top)[0]
    return {text:token,token,top}
  }
  globalThis.fetch = route
  reply = official
  const same = await run()
  assert.equal(same.verdict,'符合官方样本')
  assert.equal(same.valid,21)
  assert.equal(same.p,1)
  assert.deepEqual(last,{sent:21,completed:21,total:21})
  reply = () => ({text:'a',token:'a',top:{a:-2,b:-3,c:-4,d:-5,e:-6}})
  const different = await run()
  assert.equal(different.verdict,'偏离官方样本')
  assert.equal(different.p,2**-20)
  reply = () => ({text:'a',token:'a',top:{a:-2,b:-3.01,c:-4,d:-5,e:-6}})
  const lowOverlap = await run()
  assert.equal(lowOverlap.verdict,'概率重合度偏低（参考）')
  assert.match(lowOverlap.reason,/15 个百分点。请检查实际调用的模型是否为 DeepSeek V4\.1 Flash 1214。本站无法检测 1017 版本或其他模型。/)
  reply = () => ({text:'鱼'})
  const missing = await run()
  assert.equal(missing.retried,21)
  assert.equal(missing.valid,0)
  assert.equal(missing.verdict,'证据不足')
  assert.match(missing.reason,/DeepSeek V4\.1 Flash 1214.*无法检测 1017 版本或其他模型/)
  assert.doesNotMatch(same.reason,/1214/)
  assert.doesNotMatch(different.reason,/1214/)
  assert.deepEqual(last,{sent:42,completed:42,total:42})
  reply = () => ({status:400,flags:['logprob']})
  assert.equal((await run()).retried,0)
  assert.equal(last.sent,21)
  reply = request => request.thinking ? {status:400,flags:['thinking']} : official(request)
  assert.equal((await run()).valid,21)
  assert.deepEqual(last,{sent:42,completed:21,total:21})
  globalThis.fetch = async () => new Response('{}',{status:429,headers:{'Retry-After':'35'}})
  await assert.rejects(run(),/35 秒后重试/)
  globalThis.fetch = route
  input.transport = 'local'
  assert.deepEqual(await run(),same)
  assert.equal(directCalls,21)
  const before = analyses
  let calls = 0
  globalThis.fetch = async () => { calls++; throw new Error('模拟跨域失败') }
  await assert.rejects(run(),/CORS/)
  assert.equal(calls,3)
  assert.equal(analyses,before)
  input.base_url = location.origin
  await assert.rejects(run(),/独立测试端/)
  assert.equal(calls,3)
  const invalid = await nativeFetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(Array(21).fill('无效'))})
  assert.equal(invalid.status,400)
  console.log('两种请求方式、云端评分、密钥隔离、异常处理、进度和地址限制验证通过')
} finally {
  globalThis.fetch = nativeFetch
  analysis.close()
}