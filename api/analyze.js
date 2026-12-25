import samples from '../samples.json' with { type: 'json' }

function grid(top) {
  const values = Object.values(top)
  const best = Math.max(...values)
  return values.every(v => Math.abs(best-v-Math.round((best-v)*16)/16) <= 2e-6)
}

function overlap(a, b) {
  return Object.keys(a).reduce((sum,k) => sum + (Object.hasOwn(b,k) ? Math.exp(Math.min(a[k], b[k])) : 0), 0)
}

// 双侧精确 McNemar 检验，只计入两端结论不同的配对。
function probability(pos, neg) {
  const n = pos + neg
  let term = 1, sum = 1
  for (let i = 1; i <= Math.min(pos,neg); i++) {
    term *= (n-i+1)/i
    sum += term
  }
  return Math.min(1, 2*sum/2**n)
}

function compare(ids, answers) {
  let valid = 0, official = 0, target = 0, pos = 0, neg = 0, ref = 0, score = 0
  ids.forEach((id,i) => {
    const [a,b] = samples.grid[id].rows
    const first = answers[i]
    if (!first) return
    const x = grid(a.top)
    const y = grid(first.map(pair => pair[1]))
    ref += overlap(a.top,b.top)
    const reference = Object.values(a.top)
    for (const [index,value] of first) {
      if (index >= 0) score += Math.exp(Math.min(reference[index],value))
    }
    valid++
    official += Number(x)
    target += Number(y)
    if (y && !x) pos++
    if (x && !y) neg++
  })
  const p = valid ? probability(pos,neg) : null
  const minimum = 16
  const enough = valid >= minimum
  const modelHint = '请检查实际调用的模型是否为 DeepSeek V4.1 Flash 1214。本站无法检测 1017 版本或其他模型。'
  let verdict, reason
  if (!valid) {
    verdict = '证据不足'
    reason = modelHint + '若已确认使用 1214，请检查接口是否支持返回首个 token 的前五名候选概率。'
  } else if (enough && target >= .8*valid && p < .025) {
    verdict = '偏离官方样本'
    reason = '多数题呈现此前 OpenCode 的概率网格特征，其他服务也可能有此特征。'
  } else if (target) {
    verdict = p < .025 || target >= .8*valid ? '倾向偏离官方样本' : '部分命中网格（参考）'
    reason = '测试端有 ' + target + '/' + valid + ' 题命中网格，官方为 ' + official + '/' + valid + '。'
    reason += p < .025 ? '命中率差异显著。' : '命中率差异未达到显著水平。'
    if (target < .8*valid) reason += '命中率未达到正式判定偏离所需的 80%。'
  } else if (score/valid >= ref/valid-.15) {
    verdict = enough ? '符合官方样本' : '倾向符合官方样本'
    reason = '未命中网格，候选概率与官方样本的重合度达到参考阈值。'
  } else {
    verdict = '概率重合度偏低（参考）'
    reason = '未命中网格，候选概率重合度比官方两轮低超过 15 个百分点。' + modelHint
  }
  if (valid && !enough) reason += '有效样本少于正式判定所需的 ' + minimum + ' 对，结果仅供参考。'
  return { valid, total: ids.length, official, target, p, verdict, reason,
    overlap: valid ? score/valid : null,
    reference_overlap: valid ? ref/valid : null }
}

function validRow(row, id) {
  if (row === null) return true
  if (!Array.isArray(row) || row.length !== 5) return false
  const count = Object.keys(samples.grid[id].rows[0].top).length
  const seen = new Set()
  let sum = 0
  for (const pair of row) {
    if (!Array.isArray(pair) || pair.length !== 2) return false
    const [index, value] = pair
    if (!Number.isInteger(index) || index < -1 || index >= count || seen.has(index)) return false
    if (index >= 0) seen.add(index)
    if (!Number.isFinite(value) || value > 0 || value <= -9999) return false
    sum += Math.exp(value)
  }
  return sum <= 1.0001
}

export default async function analyze(req,res) {
  function reply(status, value = {}) {
    res.writeHead(status, { 'Content-Type':'application/json', 'Cache-Control':'no-store' })
    res.end(JSON.stringify(value))
  }
  if (req.method !== 'POST') return reply(405)
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') return reply(415)
  let rows = req.body
  if (rows === undefined) {
    try {
      let raw = ''
      for await (const part of req) {
        raw += part
        if (raw.length > 8192) return reply(413)
      }
      rows = JSON.parse(raw)
    } catch { return reply(400) }
  }
  if (!Array.isArray(rows) || rows.length !== samples.grid.length || !rows.every(validRow)) return reply(400)
  return reply(200, compare(samples.grid.map((_,i) => i), rows))
}
