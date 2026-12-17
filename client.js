/**
 * dsh-vllm-load — Client half.
 *
 * One surface: a global panel in the left sidebar that shows the live load of
 * every configured vLLM provider. The Host polls each provider's `/metrics`,
 * parses the Prometheus counters, and serves the normalized snapshot on the
 * same-origin route `/api/vllm-load/state`; this module only reads that route.
 */

window.__ModuleLoader__.load({
  id: '@dyapple/dsh-vllm-load',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const PANEL_ID = 'vllm-load'
    const STATE_ROUTE = '/api/vllm-load/state'
    const POLL_MS = 2000

    const CSS = `
.vll-load{box-sizing:border-box;width:100%;height:100%;overflow:auto;padding:28px 32px 48px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:inherit}
.vll-load-inner{max-width:1080px;margin:0 auto;display:flex;flex-direction:column;gap:18px}
.vll-head{display:flex;align-items:flex-start;gap:12px}
.vll-head-main{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;gap:4px}
.vll-title{font-size:18px;font-weight:660;letter-spacing:-.01em}
.vll-meta{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.vll-refresh{display:inline-flex;align-items:center;justify-content:center;gap:6px;box-sizing:border-box;height:30px;padding:0 10px;border:.5px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;line-height:18px;cursor:pointer;flex:none}
.vll-refresh:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2)}
.vll-refresh:disabled{opacity:.55;cursor:default}
.vll-refresh:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.vll-refresh[data-busy="true"] svg{animation:vll-spin .9s linear infinite}
@keyframes vll-spin{to{transform:rotate(360deg)}}
.vll-banner{padding:9px 12px;border:.5px solid var(--dsw-alias-state-error-primary);border-radius:9px;background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 8%,transparent);color:var(--dsw-alias-state-error-primary);font-size:12px;line-height:18px;overflow-wrap:anywhere}
.vll-banner[data-tone="warn"]{border-color:var(--dsw-alias-state-warn-primary);background:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 8%,transparent);color:var(--dsw-alias-state-warn-primary)}
.vll-summary{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:12px}
.vll-sum-card{padding:13px 15px;border:.5px solid var(--dsw-alias-border-l1);border-radius:12px;background:var(--dsw-alias-bg-layer-1);min-width:0}
.vll-sum-label{font-size:11.5px;line-height:16px;color:var(--dsw-alias-label-secondary);margin-bottom:5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.vll-sum-value{font-size:22px;line-height:27px;font-weight:670;letter-spacing:-.02em;font-variant-numeric:tabular-nums;white-space:nowrap}
.vll-sum-unit{font-size:11px;font-weight:400;color:var(--dsw-alias-label-secondary);margin-left:4px;letter-spacing:0}
.vll-sum-value[data-tone="warn"]{color:var(--dsw-alias-state-warn-primary)}
.vll-sum-value[data-tone="error"]{color:var(--dsw-alias-state-error-primary)}
.vll-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(440px,1fr));gap:14px}
.vll-card{box-sizing:border-box;display:flex;flex-direction:column;gap:11px;min-width:0;padding:15px 17px 14px;border:.5px solid var(--dsw-alias-border-l1);border-radius:12px;background:var(--dsw-alias-bg-layer-1)}
.vll-card-head{display:flex;align-items:center;gap:8px;min-width:0;flex-wrap:wrap}
.vll-dot{width:8px;height:8px;border-radius:50%;flex:none;background:var(--dsw-alias-state-idle-primary)}
.vll-dot[data-tone="ok"]{background:var(--dsw-alias-state-success-primary)}
.vll-dot[data-tone="warn"]{background:var(--dsw-alias-state-warn-primary)}
.vll-dot[data-tone="error"]{background:var(--dsw-alias-state-error-primary)}
.vll-dot[data-tone="idle"]{background:var(--dsw-alias-state-idle-primary)}
.vll-card-title{font-size:15px;line-height:22px;font-weight:640;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.vll-card-route{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:10.5px;line-height:16px;color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-2);padding:1px 6px;border-radius:5px;flex:none}
.vll-card-host{font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary);min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1 1 140px}
.vll-card-source{font-size:10px;line-height:16px;padding:0 6px;border:.5px solid var(--dsw-alias-border-l2);border-radius:999px;color:var(--dsw-alias-label-secondary);flex:none;white-space:nowrap}
.vll-card-status{font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary);flex:none;font-variant-numeric:tabular-nums}
.vll-card-status[data-tone="ok"]{color:var(--dsw-alias-state-success-primary)}
.vll-card-status[data-tone="warn"]{color:var(--dsw-alias-state-warn-primary)}
.vll-card-status[data-tone="error"]{color:var(--dsw-alias-state-error-primary)}
.vll-card-status[data-tone="idle"]{color:var(--dsw-alias-label-secondary)}
.vll-models{font-size:11.5px;line-height:17px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.vll-kpis{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:10px}
.vll-kpi{min-width:0;display:flex;flex-direction:column;gap:3px}
.vll-kpi-label{font-size:10.5px;line-height:14px;color:var(--dsw-alias-label-secondary);white-space:nowrap}
.vll-kpi-value{font-size:17px;line-height:22px;font-weight:650;letter-spacing:-.01em;font-variant-numeric:tabular-nums;white-space:nowrap}
.vll-kpi-value[data-tone="warn"]{color:var(--dsw-alias-state-warn-primary)}
.vll-kpi-value[data-tone="error"]{color:var(--dsw-alias-state-error-primary)}
.vll-kpi-unit{font-size:10.5px;font-weight:400;color:var(--dsw-alias-label-secondary);margin-left:3px}
.vll-bar{height:4px;border-radius:999px;background:var(--dsw-alias-bg-layer-2);overflow:hidden;margin-top:2px}
.vll-bar-fill{height:100%;border-radius:inherit;background:var(--dsw-alias-brand-primary);transition:width .25s ease}
.vll-bar-fill[data-tone="warn"]{background:var(--dsw-alias-state-warn-primary)}
.vll-bar-fill[data-tone="error"]{background:var(--dsw-alias-state-error-primary)}
.vll-sparks{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}
.vll-spark{min-width:0;display:flex;flex-direction:column;gap:4px;color:var(--dsw-alias-brand-primary)}
.vll-spark[data-tone="warn"]{color:var(--dsw-alias-state-warn-primary)}
.vll-spark[data-tone="error"]{color:var(--dsw-alias-state-error-primary)}
.vll-spark[data-tone="idle"]{color:var(--dsw-alias-label-secondary)}
.vll-spark-head{display:flex;align-items:baseline;justify-content:space-between;gap:8px;font-size:10.5px;line-height:14px;color:var(--dsw-alias-label-secondary)}
.vll-spark-head > span:last-child{color:var(--dsw-alias-label-primary);font-variant-numeric:tabular-nums}
.vll-spark svg{display:block;width:100%;height:40px;overflow:visible}
.vll-spark-line{fill:none;stroke:currentColor;stroke-width:1.5;stroke-linecap:round;stroke-linejoin:round}
.vll-spark-area{fill:currentColor;fill-opacity:.12;stroke:none}
.vll-spark-empty{min-height:58px;justify-content:center;color:var(--dsw-alias-label-secondary)}
.vll-spark-empty-row{display:flex;align-items:baseline;justify-content:space-between;font-size:10.5px;line-height:14px}
.vll-card-error{font-size:11.5px;line-height:17px;color:var(--dsw-alias-state-error-primary);overflow-wrap:anywhere}
.vll-card-note{font-size:11.5px;line-height:17px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.vll-empty{padding:28px 20px;border:.5px dashed var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-layer-1);display:flex;flex-direction:column;gap:6px;text-align:center}
.vll-empty-title{font-size:14px;line-height:21px;font-weight:640}
.vll-empty-text{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);max-width:600px;margin:0 auto}
.vll-other{font-size:12px;color:var(--dsw-alias-label-secondary)}
.vll-other summary{cursor:pointer;user-select:none;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);outline:none}
.vll-other summary:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px;border-radius:4px}
.vll-other-list{display:flex;flex-direction:column;gap:6px;margin-top:10px}
.vll-other-row{display:flex;align-items:baseline;gap:8px;flex-wrap:wrap;padding:6px 10px;border:.5px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-layer-1)}
.vll-other-name{color:var(--dsw-alias-label-primary);font-size:12px}
.vll-other-row code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:10.5px;color:var(--dsw-alias-label-secondary)}
.vll-other-reason{font-size:11px;line-height:16px;overflow-wrap:anywhere;flex:1 1 220px}
.vll-other-hint{font-size:11px;line-height:17px;margin-top:8px}
@media (max-width:900px){.vll-summary{grid-template-columns:repeat(3,minmax(0,1fr))}}
@media (max-width:820px){.vll-kpis{grid-template-columns:repeat(3,minmax(0,1fr))}}
@media (max-width:720px){.vll-load{padding:18px}.vll-summary{grid-template-columns:repeat(2,minmax(0,1fr))}.vll-cards{grid-template-columns:minmax(0,1fr)}}
@media (max-width:560px){.vll-kpis{grid-template-columns:repeat(2,minmax(0,1fr))}.vll-sparks{grid-template-columns:minmax(0,1fr)}}
@media (prefers-reduced-motion:reduce){.vll-bar-fill{transition:none}.vll-refresh[data-busy="true"] svg{animation:none}}
`

    /** @param {unknown} value - any value. @returns {string} readable error text. */
    function formatError(value) {
      if (value instanceof Error) return value.message
      return String(value)
    }

    /** @param {number} value - epoch milliseconds. @returns {string} local HH:mm:ss. */
    function clock(value) {
      if (!Number.isFinite(value) || value <= 0) return '—'
      const date = new Date(value)
      const pad = (part) => String(part).padStart(2, '0')
      return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
    }

    /** @param {number|null|undefined} value - finite number or null. @returns {string} integer text with separators. */
    function formatCount(value) {
      if (!Number.isFinite(value)) return '—'
      return Math.round(value).toLocaleString('zh-CN')
    }

    /** @param {number|null|undefined} value - percentage. @returns {string} percentage text. */
    function formatPct(value) {
      if (!Number.isFinite(value)) return '—'
      return `${value.toFixed(1)}%`
    }

    /** @param {number|null|undefined} value - tokens per second. @returns {string} compact rate. */
    function formatRate(value) {
      if (!Number.isFinite(value)) return '—'
      if (value >= 10000) return `${(value / 1000).toFixed(0)}k`
      if (value >= 1000) return `${(value / 1000).toFixed(1)}k`
      if (value >= 100) return String(Math.round(value))
      return value.toFixed(1)
    }

    /** @param {number|null|undefined} value - KV-cache percentage. @returns {'brand'|'warn'|'error'} tone. */
    function kvTone(value) {
      if (!Number.isFinite(value)) return 'brand'
      if (value >= 85) return 'error'
      if (value >= 65) return 'warn'
      return 'brand'
    }

    /** @param {string} status - provider status. @returns {string} Chinese label. */
    function statusLabel(status) {
      if (status === 'online') return '在线'
      if (status === 'no-metrics') return '无指标'
      if (status === 'pending') return '启动中'
      if (status === 'auth') return '鉴权失败'
      if (status === 'offline') return '离线'
      if (status === 'error') return '读取失败'
      return '探测中'
    }

    /** @param {string} status - provider status. @returns {'ok'|'warn'|'idle'|'error'} dot tone. */
    function statusTone(status) {
      if (status === 'online') return 'ok'
      if (status === 'no-metrics' || status === 'pending') return 'idle'
      if (status === 'auth') return 'warn'
      return 'error'
    }

    /** @param {string} status - provider status. @returns {string} tone key used by CSS. */
    function dataTone(tone) {
      return tone === 'ok' ? 'ok' : tone === 'warn' ? 'warn' : tone === 'error' ? 'error' : tone === 'idle' ? 'idle' : undefined
    }

    /**
     * A tiny line chart for the recent series in one provider card.
     * @param {{ label: string, values: Array<number|null|undefined>, tone?: string, format?: (value: number) => string }} props - chart data.
     */
    function Sparkline(props) {
      const points = []
      for (const value of props.values) {
        if (Number.isFinite(value)) points.push(value)
      }
      if (points.length < 2) {
        return h('div', { className: 'vll-spark vll-spark-empty', 'data-tone': 'idle' },
          h('div', { className: 'vll-spark-empty-row' },
            h('span', null, props.label),
            h('span', null, '等待采样'),
          ),
        )
      }
      const width = 240
      const height = 48
      const pad = 4
      let min = Math.min(...points)
      let max = Math.max(...points)
      if (max === min) {
        max += 1
        min -= 1
      }
      const step = (width - pad * 2) / (points.length - 1)
      const yOf = (value) => height - pad - ((value - min) / (max - min)) * (height - pad * 2)
      const coords = points.map((value, index) => [pad + index * step, yOf(value)])
      const line = coords.map(([x, y], index) => `${index === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ')
      const last = coords[coords.length - 1]
      const first = coords[0]
      const area = `${line} L${last[0].toFixed(1)},${height - pad} L${first[0].toFixed(1)},${height - pad} Z`
      const format = typeof props.format === 'function' ? props.format : (value) => String(value)
      return h('div', { className: 'vll-spark', 'data-tone': props.tone ?? 'brand' },
        h('div', { className: 'vll-spark-head' },
          h('span', null, props.label),
          h('span', null, format(points[points.length - 1])),
        ),
        h('svg', { viewBox: `0 0 ${width} ${height}`, preserveAspectRatio: 'none', 'aria-hidden': 'true' },
          h('path', { className: 'vll-spark-area', d: area }),
          h('path', { className: 'vll-spark-line', d: line, vectorEffect: 'non-scaling-stroke' }),
        ),
      )
    }

    /**
     * One summary figure above the provider cards.
     * @param {{ label: string, value: string, unit?: string, tone?: string }} props - figure.
     */
    function SummaryCard(props) {
      return h('div', { className: 'vll-sum-card' },
        h('div', { className: 'vll-sum-label' }, props.label),
        h('div', { className: 'vll-sum-value', 'data-tone': dataTone(props.tone) },
          props.value,
          props.unit === undefined ? null : h('span', { className: 'vll-sum-unit' }, props.unit),
        ),
      )
    }

    /**
     * One metric cell inside a provider card.
     * @param {{ label: string, value: string, unit?: string, tone?: string, bar?: number }} props - metric.
     */
    function Kpi(props) {
      const tone = dataTone(props.tone)
      return h('div', { className: 'vll-kpi' },
        h('div', { className: 'vll-kpi-label' }, props.label),
        h('div', { className: 'vll-kpi-value', 'data-tone': tone },
          props.value,
          props.unit === undefined ? null : h('span', { className: 'vll-kpi-unit' }, props.unit),
        ),
        props.bar === undefined
          ? null
          : h('div', { className: 'vll-bar' },
            h('div', {
              className: 'vll-bar-fill',
              'data-tone': tone,
              style: { width: `${Math.max(0, Math.min(100, Number.isFinite(props.bar) ? props.bar : 0))}%` },
            }),
          ),
      )
    }

    /**
     * A single vLLM provider card.
     * @param {{ provider: object }} props - normalized provider snapshot.
     */
    function ProviderCard(props) {
      const provider = props.provider
      const status = provider.status ?? 'unknown'
      const tone = statusTone(status)
      const online = status === 'online'
      const kv = provider.kvCachePct
      const waiting = provider.waiting
      const models = Array.isArray(provider.models) && provider.models.length > 0 ? provider.models.join(' · ') : '未声明模型'
      const engines = Number.isFinite(provider.engines) && provider.engines > 1 ? ` · ${provider.engines} engines` : ''
      const replicas = Number.isFinite(provider.replicas) && provider.replicas > 0 ? ` · ${provider.replicas} 副本` : ''
      const sleeping = provider.awake === false ? ' · 休眠中' : ''
      const history = Array.isArray(provider.history) ? provider.history : []
      const source = provider.source === 'modeldeploy' ? 'ModelDeploy' : null
      const fallbackMessage = status === 'unknown' ? '尚未完成探测' : status === 'pending' ? '服务启动中' : '服务不可用'
      const errorLine = !online
        ? (provider.error || fallbackMessage)
          + (provider.stale ? ' · 显示上次数据' : '')
          + (status === 'no-metrics' ? ' · 仅影响负载数据' : '')
        : ''
      const errorClass = status === 'no-metrics' || status === 'pending' ? 'vll-card-note' : 'vll-card-error'
      return h('article', { className: 'vll-card' },
        h('div', { className: 'vll-card-head' },
          h('span', { className: 'vll-dot', 'data-tone': tone }),
          h('span', { className: 'vll-card-title', title: provider.displayName }, provider.displayName || provider.id),
          h('span', { className: 'vll-card-route' }, provider.id),
          h('span', { className: 'vll-card-host', title: provider.endpoint }, provider.host),
          source === null ? null : h('span', { className: 'vll-card-source' }, source),
          h('span', { className: 'vll-card-status', 'data-tone': dataTone(tone) },
            statusLabel(status),
            Number.isFinite(provider.latencyMs) ? ` · ${provider.latencyMs} ms` : '',
          ),
        ),
        h('div', { className: 'vll-models' }, models + engines + replicas + sleeping),
        h('div', { className: 'vll-kpis' },
          h(Kpi, { label: '运行中', value: formatCount(provider.running), unit: '请求' }),
          h(Kpi, { label: '排队中', value: formatCount(waiting), unit: '请求', tone: Number.isFinite(waiting) && waiting > 0 ? 'warn' : undefined }),
          h(Kpi, { label: 'KV 缓存', value: formatPct(kv), tone: kvTone(kv), bar: Number.isFinite(kv) ? kv : 0 }),
          h(Kpi, { label: '生成速度', value: formatRate(provider.genTps), unit: 'tok/s' }),
          h(Kpi, { label: '输入速度', value: formatRate(provider.promptTps), unit: 'tok/s' }),
          h(Kpi, { label: '前缀命中', value: formatPct(provider.prefixHitPct) }),
        ),
        h('div', { className: 'vll-sparks' },
          h(Sparkline, {
            label: 'KV 缓存趋势',
            values: history.map((point) => point.kv),
            tone: kvTone(kv),
            format: formatPct,
          }),
          h(Sparkline, {
            label: '生成速度趋势',
            values: history.map((point) => point.gen),
            format: (value) => `${formatRate(value)} tok/s`,
          }),
        ),
        errorLine === '' ? null : h('div', { className: errorClass, role: 'status' }, errorLine),
      )
    }

    /** Left-sidebar global-panel icon. */
    function PanelIcon(props) {
      const size = props?.size ?? 16
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 24 24',
        fill: 'none',
        'aria-hidden': 'true',
        focusable: 'false',
        style: { display: 'block' },
      },
        h('rect', { x: 4, y: 13, width: 4, height: 7, rx: 1.2, fill: 'currentColor', opacity: 0.45 }),
        h('rect', { x: 10, y: 9, width: 4, height: 11, rx: 1.2, fill: 'currentColor', opacity: 0.72 }),
        h('rect', { x: 16, y: 5, width: 4, height: 15, rx: 1.2, fill: 'currentColor' }),
      )
    }

    /** Full-page model-load dashboard. */
    function Dashboard() {
      const [data, setData] = React.useState(null)
      const [error, setError] = React.useState(null)
      const [busy, setBusy] = React.useState(false)

      const applyData = (next) => {
        setData((previous) => {
          if (previous !== null && next !== null
            && previous.generatedAt === next.generatedAt
            && previous.loading === next.loading
            && previous.ok === next.ok
            && previous.error === next.error) return previous
          return next
        })
      }

      const loadState = async (force) => {
        try {
          const response = await fetch(`${STATE_ROUTE}${force ? '?force=1' : ''}`, {
            headers: { accept: 'application/json' },
            credentials: 'same-origin',
            cache: 'no-store',
          })
          const text = await response.text()
          if (!response.ok) throw new Error(`接口返回 HTTP ${response.status}`)
          const next = text === '' ? null : JSON.parse(text)
          applyData(next)
          setError(null)
        } catch (caught) {
          setError(formatError(caught))
        }
      }

      React.useEffect(() => {
        let alive = true
        let timer
        const poll = async () => {
          if (!alive) return
          await loadState(false)
          if (alive) timer = setTimeout(poll, POLL_MS)
        }
        void poll()
        return () => {
          alive = false
          clearTimeout(timer)
        }
      }, [])

      const manualRefresh = async () => {
        if (busy) return
        setBusy(true)
        try {
          await loadState(true)
        } finally {
          setBusy(false)
        }
      }

      const providers = Array.isArray(data?.providers) ? data.providers : []
      const unconfirmed = Array.isArray(data?.unconfirmed) ? data.unconfirmed : []
      const totals = data?.totals ?? {}
      const loading = data?.loading === true || (data === null && error === null)
      const refreshSeconds = data?.refreshMs > 0 ? Math.round(data.refreshMs / 100) / 10 : 3
      const meta = loading || !data?.generatedAt
        ? '正在探测已配置的 provider…'
        : `已配置 ${data.configured ?? 0} 个 provider · 识别到 ${providers.length} 个 vLLM · 每 ${refreshSeconds} 秒刷新 · 更新于 ${clock(data.generatedAt)}`
      const banner = error !== null
        ? `无法读取看板状态${data?.generatedAt ? '（保留上次数据）' : ''}：${error}`
        : data?.ok === false ? `看板刷新失败：${data.error ?? '未知错误'}` : null
      const modelDeploy = data?.modelDeploy
      let modelDeployBanner = null
      let modelDeployTone = 'warn'
      if (modelDeploy?.enabled === true && modelDeploy.ok === false) {
        if (modelDeploy.configured === false) {
          modelDeployBanner = `ModelDeploy 数据源未启用：请配置凭据 ${modelDeploy.cookieRef ?? 'MODELDEPLOY_COOKIE'}`
          modelDeployTone = 'warn'
        } else {
          modelDeployBanner = `ModelDeploy 数据源读取失败：${modelDeploy.error ?? '未知错误'}`
          modelDeployTone = 'error'
        }
      }

      return h('div', { className: 'vll-load' },
        h('style', null, CSS),
        h('div', { className: 'vll-load-inner' },
          h('header', { className: 'vll-head' },
            h('div', { className: 'vll-head-main' },
              h('div', { className: 'vll-title' }, '模型服务负载'),
              h('div', { className: 'vll-meta' }, meta),
            ),
            h('button', {
              className: 'vll-refresh',
              type: 'button',
              disabled: busy,
              'data-busy': busy ? 'true' : 'false',
              onClick: manualRefresh,
              'aria-label': '立即刷新负载',
            },
              h('svg', { width: 14, height: 14, viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': 'true' },
                h('path', {
                  d: 'M20 11a8 8 0 0 0-14.9-3M4 4v4h4M4 13a8 8 0 0 0 14.9 3M20 20v-4h-4',
                  stroke: 'currentColor',
                  'stroke-width': 1.8,
                  'stroke-linecap': 'round',
                  'stroke-linejoin': 'round',
                }),
              ),
              busy ? '刷新中' : '刷新',
            ),
          ),
          banner === null ? null : h('div', { className: 'vll-banner', role: 'status' }, banner),
          modelDeployBanner === null
            ? null
            : h('div', { className: 'vll-banner', 'data-tone': modelDeployTone, role: 'status' }, modelDeployBanner),
          h('section', { className: 'vll-summary', 'aria-label': '负载总览' },
            h(SummaryCard, { label: '在线服务', value: `${formatCount(totals.online)}`, unit: `/ ${formatCount(totals.providers)}` }),
            h(SummaryCard, { label: '运行中请求', value: formatCount(totals.running) }),
            h(SummaryCard, { label: '排队请求', value: formatCount(totals.waiting), tone: Number.isFinite(totals.waiting) && totals.waiting > 0 ? 'warn' : undefined }),
            h(SummaryCard, { label: 'KV 缓存峰值', value: formatPct(totals.maxKv), tone: kvTone(totals.maxKv) }),
            h(SummaryCard, { label: '生成吞吐', value: formatRate(totals.genTps), unit: 'tok/s' }),
          ),
          providers.length === 0
            ? h('div', { className: 'vll-empty' },
              h('div', { className: 'vll-empty-title' },
                loading ? '正在探测已配置的 provider…' : '还没有识别到 vLLM provider'),
              h('div', { className: 'vll-empty-text' },
                loading
                  ? '看板会自动读取各端点的 /metrics 与 /v1/models。'
                  : '看板只展示 /metrics 含 vLLM 指标、或 /models 声明 owned_by=vllm 的已配置 provider。若某个自部署服务暂时不可达，可在插件配置的 include 中强制纳入。'),
            )
            : h('section', { className: 'vll-cards', 'aria-label': 'vLLM 服务' },
              providers.map((provider) => h(ProviderCard, { key: provider.id, provider })),
            ),
          unconfirmed.length > 0
            ? h('details', { className: 'vll-other' },
              h('summary', null, `其他已配置 provider（${unconfirmed.length}）`),
              h('div', { className: 'vll-other-list' },
                unconfirmed.map((item) => h('div', { className: 'vll-other-row', key: item.id },
                  h('span', { className: 'vll-other-name' }, item.displayName || item.id),
                  h('code', null, item.id),
                  h('span', { className: 'vll-other-reason' }, item.reason ?? '未确认为 vLLM'),
                )),
              ),
              h('div', { className: 'vll-other-hint' },
                '看板自动探测 /metrics 与 /v1/models，只纳入 vLLM 服务；可在插件配置的 include 中强制纳入某个 provider，或用 exclude 永久排除。'),
            )
            : null,
        ),
      )
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        // The dashboard is a global panel: a left-sidebar entry plus the main
        // panel body the shell renders when that entry is selected.
        ctx.effect(() => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist',
          id: PANEL_ID,
          order: 30,
          label: '模型负载',
        }, PanelIcon)), 'vllm-load: sidebar entry')

        ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: PANEL_ID,
        }, Dashboard)), 'vllm-load: dashboard panel')
      },
    }
  },
})
