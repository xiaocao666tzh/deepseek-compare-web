import { useState } from 'react'
import { Cloud, GitBranch, Radar, Star } from 'lucide-react'
import { createRoot } from 'react-dom/client'
import { identify } from './identify.js'
import './style.css'

export function useAction() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function perform(task: () => Promise<void>) {
    setBusy(true)
    setError('')
    try {
      await task()
    } catch (error) {
      setError(String(error))
    } finally {
      setBusy(false)
    }
  }
  return { busy, error, perform }
}
export const fmt = (value?: number | null) => (value == null ? '—' : Number(value.toPrecision(4)).toString())
export const pct = (value?: number | null) => (value == null ? '—' : (100 * value).toFixed(1) + '%')

type Result = {
  verdict: string
  reason: string
  valid: number
  total: number
  official: number
  target: number
  p: number | null
  overlap: number | null
  reference_overlap: number | null
  issues?: Record<string, number>
  retried?: number
  recovered?: number
}

type Progress = { sent: number; completed: number; total: number }

export default function IdentifyPage() {
  const [transport, setTransport] = useState('local')
  const [result, setResult] = useState<Result>()
  const [progress, setProgress] = useState<Progress>()
  const action = useAction()
  const total = 21
  return (
    <div className="pair">
      <section>
        <h2>测试端 API</h2>
        <form className="stack" autoComplete="off" onChange={() => {
          setResult(undefined)
          setProgress(undefined)
        }}
          onSubmit={(event) => {
            event.preventDefault()
            const raw = Object.fromEntries(new FormData(event.currentTarget))
            setResult(undefined)
            setProgress({ sent: 0, completed: 0, total })
            action.perform(async () => {
              setResult(await identify({
                ...raw, transport, auto_supplement: raw.auto_supplement === 'on',
                concurrency: Number(raw.concurrency), interval_seconds: Number(raw.interval_seconds),
              }, setProgress))
            })
          }}>
          <label>请求方式
            <select value={transport} disabled={action.busy} onChange={event => setTransport(event.target.value)}>
              <option value="local">本地 · 浏览器直连</option>
              <option value="cloud">云端 · 本站代理</option>
            </select>
            <small>{transport === 'local'
              ? '从浏览器直接请求待测接口，可能受到浏览器 CSP/CORS 策略限制。密钥仅发送给待测接口。'
              : '请求和 API Key 经本站代理转发到待测接口，以解决 CORS 问题。代理不保存 API Key。'}</small>
          </label>
          <label>API 基础地址
            <input name="base_url" type="url" pattern="https://.+" title="请填写公网 HTTPS 地址" required disabled={action.busy} placeholder="https://example.com/v1" />
          </label>
          <label>模型 ID
            <input name="model" required disabled={action.busy} defaultValue="deepseek-flash" />
          </label>
          <label>API 密钥
            <input name="api_key" type="password" disabled={action.busy} placeholder={transport === 'local' ? '仅发送给待测接口' : '经本站代理转发，不保存'} />
          </label>
          <label>并发数（1～16）
            <input name="concurrency" type="number" min={1} max={16} step={1} defaultValue={3} required disabled={action.busy} />
          </label>
          <label>检测间隔（秒）
            <input name="interval_seconds" type="number" min={0} step="any" defaultValue={0} required disabled={action.busy} />
            <small>相邻请求的最小发送间隔，含并发和重试。填 0 不限速。</small>
          </label>
          <label>
            <span><input type="checkbox" name="auto_supplement" defaultChecked disabled={action.busy}
              style={{ width: 'auto' }} /> 自动补测</span>
            <small>可重试的异常题各补测一次，最多增加 21 次检测。</small>
          </label>
          <p>基础检测 {total} 次，每次请求生成一个 token。补测和接口兼容性重试可能增加费用。</p>
          <button className="primary" disabled={action.busy}>
            <Radar />{action.busy ? '正在检测，请保持页面打开…' : '开始识别'}
          </button>
          {progress && (
            <div>
              <div className="row">
                <strong>已发送 {progress.sent} 个请求</strong>
                <small>已完成 {progress.completed} / {progress.total} 次检测</small>
              </div>
              <progress aria-label="检测进度" value={progress.completed} max={progress.total} />
            </div>
          )}
          {action.error && <p role="alert">{action.error}</p>}
        </form>
      </section>
      <section aria-live="polite">
        <div className="row">
          <span className="symbol reference"><Cloud /></span>
          <div><h2>DeepSeek 官方基准</h2><small>deepseek-flash</small></div>
        </div>
        {result && (
          <>
            <h2>{result.verdict}</h2>
            <p>{result.reason}</p>
            <div className="detail">
              有效配对 <b>{result.valid} / {result.total}</b>
              官方网格命中率 <b>{result.valid ? pct(result.official / result.valid) : '—'}</b>
              测试端网格命中率 <b>{result.valid ? pct(result.target / result.valid) : '—'}</b>
              双侧 p 值 <b>{fmt(result.p)}</b>
              官方两轮概率重合度 <b>{pct(result.reference_overlap)}</b>
              测试端与官方重合度 <b>{pct(result.overlap)}</b>
            </div>
            <p>p 值检验网格命中率的差异，不能表示官方身份的概率。</p>
            {result.issues && Object.keys(result.issues).length > 0 && <>
              <h3>概率检测异常</h3>
              <p>首轮{Object.entries(result.issues).map(([name, count]) => `${name} ${count} 题`).join('，')}。
                补测 {result.retried} 题，恢复 {result.recovered} 题，最终有效 {result.valid}/{result.total}。</p>
            </>}
          </>
        )}
        <div className="method">
          <h2>检测逻辑 · 如何识别输出层量化迹象</h2>
          <p>如果模型输出的分数（logits）被量化到固定间隔，候选词之间的分数差也会呈现固定步长。本站只检查 <strong>1/16（0.0625）</strong> 这一种步长。</p>

          <h3>1　取首个 token 的前五名候选</h3>
          <p>对 21 道固定题各生成一个 token，读取前五名候选的对数概率（logprobs）。首个 token 与正文开头不符、候选不足或概率异常的题不参与计分。</p>

          <h3>2　逐题检查差值是否落在网格上</h3>
          <p>对每个候选，用最高对数概率减去它的对数概率。五个差值与最近的 1/16 整数倍相差都不超过 0.000002，才算该题命中。最高分自身的差值为 0。</p>

          <h3>3　与官方样本逐题配对</h3>
          <p>网格命中率等于命中题数除以有效题数。至少有 <strong>16 对</strong>有效样本、测试端命中率<strong>达到 80%</strong>，且双侧 <strong>p 值小于 0.025</strong>，才判为“偏离官方样本”。</p>
          <p><strong>结果边界</strong>　网格命中只能说明接口返回的分数差呈现这种规律，无法确定量化发生在哪一层、量化位数或服务来源。未命中也不能排除其他步长或量化方式。</p>
        </div>
      </section>
    </div>
  )
}

const githubRepository = 'xiaocao666tzh/deepseek-compare-web'
const githubUrl = `https://github.com/${githubRepository}`

createRoot(document.getElementById('root')!).render(
  <main>
    <header className="page-header">
      <div>
        <h1><img src="/logo-192.png" width="52" height="52" alt="" />Deepseek 量化检测</h1>
        <p>通过对比待测接口与官方样本的候选 token 概率分布，检查对数概率差是否呈现 1/16 步长的量化特征。</p>
      </div>
      <div className="github-project">
        <a className="github-repository" href={githubUrl} target="_blank" rel="noopener noreferrer">
          <GitBranch aria-hidden="true" /> {githubRepository}
        </a>
        <a className="github-star" href={githubUrl} target="_blank" rel="noopener noreferrer" aria-label="前往 GitHub 为项目点 Star">
          <Star aria-hidden="true" /> Star
        </a>
      </div>
    </header>
    <IdentifyPage />
  </main>
)
