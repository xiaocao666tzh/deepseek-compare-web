import samples from '../samples.json' with { type: 'json' }

export function requestBody({index, model, stream, thinking}) {
  const body = {
    model: model.trim(), messages: [{ role: 'user', content: samples.grid[index].prompt }],
    temperature: 1, top_p: 1, max_tokens: 1, seed: 42, logprobs: true, top_logprobs: 5, stream: !!stream
  }
  if (thinking) body.thinking = { type: 'disabled' }
  return body
}

export function parseReply(raw) {
  const packets = raw.trimStart().startsWith('{') ? [JSON.parse(raw)] :
    raw.split(/\r?\n/).filter(line => line.startsWith('data:'))
      .map(line => line.slice(5).trim()).filter(line => line && line !== '[DONE]').map(line => JSON.parse(line))
  let text = '', token, top
  for (const packet of packets) {
    const choice = packet.choices?.[0]
    if (!choice) continue
    text += choice.text || choice.delta?.content || choice.message?.content || ''
    const logs = choice.logprobs
    if (!logs || top) continue
    const entry = logs.content?.[0]
    if (!entry && !logs.tokens?.length) continue
    token = entry?.token ?? logs.tokens?.[0]
    const pairs = entry ? (entry.top_logprobs ?? []).map(row => [row.token, row.logprob])
      : Object.entries(logs.top_logprobs?.[0] ?? {})
    top = Object.fromEntries(pairs.filter(([k,v]) => typeof k === 'string' && Number.isFinite(v)
      && v > -9999 && v <= 1e-6).map(([k,v]) => [k, Math.min(0,v)]))
  }
  return { text, token, top }
}

export function decode(status, raw) {
  if (status < 200 || status >= 300) {
    const flags = [400,422].includes(status) ? ['thinking','stream','logprob'].filter(k => raw.toLowerCase().includes(k)) : []
    return { status, flags }
  }
  try { return parseReply(raw) }
  catch { return { text: '' } }
}
