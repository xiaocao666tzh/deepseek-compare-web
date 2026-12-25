import ipaddr from 'ipaddr.js'

const windowMs = 60_000
const limit = 120
const clients = new Map()

// 仅在 Vercel 上使用平台提供的地址，其他环境按连接来源计数。
function clientAddress(req) {
  const forwarded = process.env.VERCEL === '1' && req.headers['x-vercel-forwarded-for']
  const address = forwarded || req.socket.remoteAddress
  return ipaddr.isValid(address) ? ipaddr.process(address).toString() : 'unknown'
}

// 每个实例独立维护滑动窗口。返回 0 表示放行，否则返回需要等待的秒数。
export function retryAfter(req, now = Date.now()) {
  const key = clientAddress(req)
  let times = clients.get(key)
  if (!times) {
    if (clients.size >= 10_000) return 60
    times = []
    clients.set(key,times)
    function expire() {
      const remaining = times.at(-1) + windowMs - Date.now()
      if (remaining > 0) setTimeout(expire,remaining).unref()
      else clients.delete(key)
    }
    setTimeout(expire,windowMs).unref()
  }
  while (times.length && times[0] <= now - windowMs) times.shift()
  if (times.length >= limit) return Math.ceil((times[0] + windowMs - now)/1000)
  times.push(now)
  return 0
}
