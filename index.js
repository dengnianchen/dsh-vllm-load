/**
 * dsh-vllm-load — Host half.
 *
 * Reads the LLM provider routes configured on the active profile's
 * `@deepseek-ai/dsh-llm-pi-ai` entries, finds the ones that are vLLM servers
 * (`/metrics` exposes `vllm:*` series, or `/v1/models` reports
 * `owned_by: "vllm"`), polls their Prometheus metrics, and republishes one
 * normalized snapshot on the same-origin route
 *   GET /api/vllm-load/state[?force=1]
 *
 * The browser never talks to the model endpoints directly: credentials are
 * resolved on the Host, and no credential value reaches the Client.
 */

const STATE_PATH = '/api/vllm-load/state'
const PROVIDER_ENTRY_NAMES = new Set(['@deepseek-ai/dsh-llm-pi-ai', 'dsh-llm-pi-ai'])
const REF_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/
const MAX_BODY_CHARS = 4 * 1024 * 1024

const DEFAULT_REFRESH_MS = 3_000
const MIN_REFRESH_MS = 1_000
const MAX_REFRESH_MS = 60_000
const DEFAULT_TIMEOUT_MS = 4_000
const MIN_TIMEOUT_MS = 1_000
const MAX_TIMEOUT_MS = 30_000
const DEFAULT_HISTORY_SIZE = 120
const MIN_HISTORY_SIZE = 10
const MAX_HISTORY_SIZE = 600
/** How long a non-vLLM endpoint is left alone before it is probed again. */
const OTHER_PROBE_INTERVAL_MS = 60_000
/** How long an unconfirmed endpoint (network error / missing credential) is left alone. */
const UNKNOWN_PROBE_INTERVAL_MS = 30_000
/** How long a vLLM backend whose metrics endpoint is unavailable is left alone. */
const NO_METRICS_PROBE_INTERVAL_MS = 15_000

/**
 * Normalize the patch row's config; every value falls back to a safe default.
 * @param {unknown} raw - config supplied by the Loader.
 * @returns {{ refreshMs: number, timeoutMs: number, historySize: number, include: string[], exclude: string[] }} usable settings.
 */
export function normalizeConfig(raw) {
  const input = raw !== null && typeof raw === 'object' ? raw : {}
  return {
    refreshMs: clampNumber(input.refreshMs, DEFAULT_REFRESH_MS, MIN_REFRESH_MS, MAX_REFRESH_MS),
    timeoutMs: clampNumber(input.timeoutMs, DEFAULT_TIMEOUT_MS, MIN_TIMEOUT_MS, MAX_TIMEOUT_MS),
    historySize: clampNumber(input.historySize, DEFAULT_HISTORY_SIZE, MIN_HISTORY_SIZE, MAX_HISTORY_SIZE),
    include: stringList(input.include),
    exclude: stringList(input.exclude),
  }
}

/** @param {unknown} value - candidate number. @param {number} fallback - default. @param {number} min - lower bound. @param {number} max - upper bound. @returns {number} clamped integer. */
function clampNumber(value, fallback, min, max) {
  const number = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.round(Math.max(min, Math.min(max, number)))
}

/** @param {unknown} value - array or comma-separated route ids. @returns {string[]} unique trimmed ids. */
function stringList(value) {
  const raw = Array.isArray(value)
    ? value
    : typeof value === 'string' ? value.split(',') : []
  const seen = new Set()
  const result = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const trimmed = item.trim()
    if (trimmed === '' || seen.has(trimmed)) continue
    seen.add(trimmed)
    result.push(trimmed)
  }
  return result
}

/** @param {number} value - arbitrary number. @param {number} digits - decimals. @returns {number} rounded. */
function round(value, digits = 1) {
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

/**
 * Read a Cordis volatile config field or a plain value.
 * @param {unknown} value - volatile wrapper or raw value.
 * @returns {unknown} underlying value.
 */
function readVolatile(value) {
  if (value === null || value === undefined) return undefined
  if (typeof value.get === 'function') {
    try {
      return value.get()
    } catch {
      return undefined
    }
  }
  return value
}

/**
 * vLLM metrics live beside the API root, not under `/v1`.
 * @param {string} baseURL - configured OpenAI-compatible base URL.
 * @returns {string} Prometheus metrics URL.
 */
export function metricsUrlOf(baseURL) {
  const url = new URL(baseURL)
  let path = url.pathname.replace(/\/+$/, '')
  if (/\/v1$/i.test(path)) path = path.slice(0, -3)
  url.pathname = `${path}/metrics`.replace(/\/{2,}/g, '/')
  url.search = ''
  url.hash = ''
  return url.toString()
}

/**
 * @param {string} baseURL - configured OpenAI-compatible base URL.
 * @returns {string} model-list URL.
 */
export function modelsUrlOf(baseURL) {
  return `${baseURL.replace(/\/+$/, '')}/models`
}

/**
 * Strip credentials, query, and fragment from an endpoint for display.
 * @param {string} baseURL - configured endpoint.
 * @returns {string} safe endpoint text.
 */
export function endpointOf(baseURL) {
  try {
    const url = new URL(baseURL)
    url.username = ''
    url.password = ''
    url.search = ''
    url.hash = ''
    return url.toString().replace(/\/$/, '')
  } catch {
    return String(baseURL).replace(/[?#].*$/, '')
  }
}

/** @param {string} baseURL - configured endpoint. @returns {string} host for compact display. */
function hostOf(baseURL) {
  try {
    return new URL(baseURL).host
  } catch {
    return endpointOf(baseURL)
  }
}

/** @param {unknown} error - thrown value. @returns {string} safe, short message. */
function errorText(error) {
  if (error instanceof Error) {
    if (error.name === 'TimeoutError' || error.name === 'AbortError') return '请求超时'
    const message = error.message === '' ? error.name : error.message
    return message.slice(0, 180)
  }
  return String(error).slice(0, 180)
}

/**
 * Find the closing brace of a Prometheus label set, respecting quoted values.
 * @param {string} text - sample line. @param {number} start - index of `{`. @returns {number} index of `}` or -1.
 */
function findLabelEnd(text, start) {
  let inQuote = false
  let escaped = false
  for (let index = start + 1; index < text.length; index += 1) {
    const char = text[index]
    if (inQuote) {
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') inQuote = false
    } else if (char === '"') {
      inQuote = true
    } else if (char === '}') {
      return index
    }
  }
  return -1
}

/**
 * Parse the `key="value"` pairs of one Prometheus label set.
 * @param {string} text - label text without braces.
 * @returns {Record<string, string>} labels.
 */
function parseLabels(text) {
  const labels = {}
  const pattern = /([A-Za-z_][A-Za-z0-9_]*)="((?:\\.|[^"\\])*)"/g
  let match
  while ((match = pattern.exec(text)) !== null) {
    labels[match[1]] = match[2].replace(/\\"/g, '"').replace(/\\\\/g, '\\')
  }
  return labels
}

/**
 * Parse the subset of vLLM Prometheus metrics the dashboard shows.
 * Multiple engines are aggregated: request gauges and token counters are
 * summed, while KV-cache usage takes the busiest engine.
 * @param {string} text - `/metrics` response body.
 * @returns {{ ok: true, running: number|null, waiting: number|null, kvCachePct: number|null, awake: boolean|null, engines: number, models: string[], counters: { gen: number, prompt: number, queries: number, hits: number } } | { ok: false }} parsed metrics.
 */
export function parseVllmMetrics(text) {
  const input = typeof text === 'string' ? text : ''
  let running = 0
  let waiting = 0
  let runningSeen = false
  let waitingSeen = false
  let kvCachePct = null
  let kvSeen = false
  let awake = null
  let gen = 0
  let prompt = 0
  let queries = 0
  let hits = 0
  let genSeen = false
  let promptSeen = false
  let queriesSeen = false
  let hitsSeen = false
  const engines = new Set()
  const models = new Set()

  for (const rawLine of input.split('\n')) {
    const line = rawLine.trim()
    if (!line.startsWith('vllm:')) continue
    let nameEnd = 0
    while (nameEnd < line.length && line[nameEnd] !== '{' && !/\s/.test(line[nameEnd])) nameEnd += 1
    const name = line.slice(0, nameEnd)
    let labels = {}
    let position = nameEnd
    if (line[position] === '{') {
      const end = findLabelEnd(line, position)
      if (end < 0) continue
      labels = parseLabels(line.slice(position + 1, end))
      position = end + 1
    }
    const rest = line.slice(position).trim().split(/\s+/)
    const value = Number(rest[0])
    if (!Number.isFinite(value)) continue
    const isCore = name === 'vllm:num_requests_running'
      || name === 'vllm:num_requests_waiting'
      || name === 'vllm:kv_cache_usage_perc'
      || name === 'vllm:gpu_cache_usage_perc'
      || name === 'vllm:generation_tokens_total'
      || name === 'vllm:prompt_tokens_total'
    if (isCore) {
      engines.add(typeof labels.engine === 'string' ? labels.engine : '0')
      if (typeof labels.model_name === 'string' && labels.model_name !== '') models.add(labels.model_name)
    }
    switch (name) {
      case 'vllm:num_requests_running':
        running += value
        runningSeen = true
        break
      case 'vllm:num_requests_waiting':
        waiting += value
        waitingSeen = true
        break
      case 'vllm:kv_cache_usage_perc':
      case 'vllm:gpu_cache_usage_perc':
        kvCachePct = kvCachePct === null ? value : Math.max(kvCachePct, value)
        kvSeen = true
        break
      case 'vllm:engine_sleep_state':
        if (labels.sleep_state === 'awake') awake = (awake === true) || value >= 0.5
        break
      case 'vllm:generation_tokens_total':
        gen += value
        genSeen = true
        break
      case 'vllm:prompt_tokens_total':
        prompt += value
        promptSeen = true
        break
      case 'vllm:prefix_cache_queries_total':
        queries += value
        queriesSeen = true
        break
      case 'vllm:prefix_cache_hits_total':
        hits += value
        hitsSeen = true
        break
      default:
        break
    }
  }

  if (!runningSeen && !waitingSeen && !kvSeen && !genSeen && !promptSeen) return { ok: false }
  return {
    ok: true,
    running: runningSeen ? round(running, 2) : null,
    waiting: waitingSeen ? round(waiting, 2) : null,
    kvCachePct: kvSeen && kvCachePct !== null ? round(kvCachePct * 100, 1) : null,
    awake,
    engines: engines.size === 0 ? 1 : engines.size,
    models: [...models],
    counters: {
      gen: genSeen ? gen : 0,
      prompt: promptSeen ? prompt : 0,
      queries: queriesSeen ? queries : 0,
      hits: hitsSeen ? hits : 0,
    },
  }
}

/**
 * Derive throughput and prefix-cache hit rate from two counter snapshots.
 * @param {{ at: number, gen: number, prompt: number, queries: number, hits: number } | null} previous - previous sample.
 * @param {{ gen: number, prompt: number, queries: number, hits: number }} counters - current counters.
 * @param {number} at - current epoch milliseconds.
 * @returns {{ genTps: number|null, promptTps: number|null, prefixHitPct: number|null }} rates.
 */
export function computeRates(previous, counters, at) {
  if (previous === null || previous === undefined) {
    return { genTps: null, promptTps: null, prefixHitPct: null }
  }
  const dt = (at - previous.at) / 1000
  if (!(dt > 0)) return { genTps: null, promptTps: null, prefixHitPct: null }
  const rate = (current, before) => {
    if (!Number.isFinite(current) || !Number.isFinite(before) || current < before) return null
    return (current - before) / dt
  }
  const genTps = rate(counters.gen, previous.gen)
  const promptTps = rate(counters.prompt, previous.prompt)
  let prefixHitPct = null
  if (counters.queries >= previous.queries && counters.hits >= previous.hits) {
    const queryDelta = counters.queries - previous.queries
    const hitDelta = counters.hits - previous.hits
    if (queryDelta > 0) {
      prefixHitPct = round(Math.max(0, Math.min(100, (hitDelta / queryDelta) * 100)), 1)
    }
  }
  return {
    genTps: genTps === null ? null : round(genTps, 1),
    promptTps: promptTps === null ? null : round(promptTps, 1),
    prefixHitPct,
  }
}

/**
 * Whether a `/v1/models` reply names vLLM as the serving backend.
 * @param {string} text - response body.
 * @returns {boolean} true when a model reports `owned_by: "vllm"`.
 */
function modelsIndicateVllm(text) {
  try {
    const parsed = JSON.parse(text)
    const rows = Array.isArray(parsed?.data) ? parsed.data
      : Array.isArray(parsed?.models) ? parsed.models
        : []
    if (rows.some(row => String(row?.owned_by ?? row?.ownedBy ?? '').toLowerCase() === 'vllm')) return true
  } catch {
    // Fall through to the textual check for truncated or non-JSON bodies.
  }
  return /"owned_by"\s*:\s*"vllm"/i.test(text)
}

/**
 * Copy only string headers from a provider profile; they stay on the Host.
 * @param {unknown} value - profile.headers.
 * @returns {Record<string, string>} headers.
 */
function plainHeaders(value) {
  const headers = {}
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return headers
  for (const [key, headerValue] of Object.entries(value)) {
    if (typeof headerValue === 'string' && key !== '' && !/[\r\n]/.test(key + headerValue)) {
      headers[key] = headerValue
    }
  }
  return headers
}

/**
 * Resolve a credential reference through the Host credential seam, falling
 * back to the launching environment when the seam is absent.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Host context.
 * @param {string|undefined} ref - apiKeyEnv.
 * @returns {Promise<string|undefined>} secret value, never sent to the Client.
 */
async function resolveApiKey(ctx, ref) {
  if (typeof ref !== 'string' || !REF_PATTERN.test(ref)) return undefined
  const credentials = ctx.get('credentials')
  if (credentials !== undefined) {
    try {
      const hit = await credentials.resolve(ref)
      if (hit !== null && hit !== undefined && typeof hit.value === 'string' && hit.value !== '') return hit.value
    } catch {
      // Fall back to the process environment.
    }
  }
  const env = process.env[ref]
  return typeof env === 'string' && env.length > 0 ? env : undefined
}

/**
 * Read a profile's provider dictionary from the active llm-pi-ai entries.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Host context.
 * @param {{ exclude: string[] }} settings - plugin settings.
 * @returns {Array<object>} configured provider candidates in declaration order.
 */
function discoverProviders(ctx, settings) {
  const found = []
  const seen = new Set()
  const directories = new Map()
  const llm = ctx.get('llm')
  if (llm !== undefined && typeof llm.listConfigurableProviders === 'function') {
    try {
      for (const entry of llm.listConfigurableProviders()) {
        if (entry !== null && typeof entry === 'object' && typeof entry.provider === 'string') {
          directories.set(entry.provider, entry)
        }
      }
    } catch {
      // The directory is optional; the profiles below still carry baseURL.
    }
  }
  const loader = ctx.get('loader')
  if (loader === undefined || typeof loader.entries !== 'function') return found
  let entries
  try {
    entries = [...loader.entries()]
  } catch {
    return found
  }
  for (const entry of entries) {
    const entryName = entry?.options?.name
    if (!PROVIDER_ENTRY_NAMES.has(entryName)) continue
    if (entry?.options?.disabled === true) continue
    const effective = entry?.fiber?.effectiveConfig
    const providers = readVolatile(effective?.providers)
    if (providers === null || typeof providers !== 'object' || Array.isArray(providers)) continue
    for (const [id, profile] of Object.entries(providers)) {
      if (profile === null || typeof profile !== 'object' || Array.isArray(profile)) continue
      if (settings.exclude.includes(id)) continue
      const directory = directories.get(id)
      let baseURL = typeof profile.baseURL === 'string' ? profile.baseURL.trim() : ''
      if (baseURL === '' && typeof directory?.defaultBaseURL === 'string') baseURL = directory.defaultBaseURL.trim()
      if (baseURL === '' && Array.isArray(directory?.baseURLEnv)) {
        for (const envName of directory.baseURLEnv) {
          const envValue = typeof envName === 'string' ? process.env[envName] : undefined
          if (typeof envValue === 'string' && envValue.trim() !== '') {
            baseURL = envValue.trim()
            break
          }
        }
      }
      if (!/^https?:\/\//i.test(baseURL)) continue
      const models = Array.isArray(profile.models)
        ? profile.models
          .map(model => model !== null && typeof model === 'object' && typeof model.id === 'string' ? model.id : null)
          .filter(model => model !== null)
        : []
      const candidate = {
        id,
        displayName: typeof profile.displayName === 'string' && profile.displayName.trim() !== ''
          ? profile.displayName.trim()
          : id,
        baseURL,
        endpoint: endpointOf(baseURL),
        host: hostOf(baseURL),
        apiKeyEnv: typeof profile.apiKeyEnv === 'string' && REF_PATTERN.test(profile.apiKeyEnv)
          ? profile.apiKeyEnv
          : undefined,
        headers: plainHeaders(profile.headers),
        models: [...new Set(models)],
        api: typeof profile.api === 'string' ? profile.api : '',
      }
      if (seen.has(id)) {
        const index = found.findIndex(item => item.id === id)
        if (index >= 0) found[index] = candidate
      } else {
        seen.add(id)
        found.push(candidate)
      }
    }
  }
  return found
}

/**
 * Fetch one text resource with a bounded timeout and body size.
 * @param {string} url - URL to read.
 * @param {Record<string, string>} headers - request headers.
 * @param {number} timeoutMs - timeout.
 * @returns {Promise<{ ok: boolean, status: number, text: string, latencyMs: number, error?: string }>} result.
 */
async function requestText(url, headers, timeoutMs) {
  const startedAt = Date.now()
  try {
    const response = await fetch(url, {
      method: 'GET',
      headers,
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs),
    })
    let text = ''
    try {
      text = await response.text()
    } catch (error) {
      return { ok: false, status: response.status, text: '', latencyMs: Date.now() - startedAt, error: errorText(error) }
    }
    if (text.length > MAX_BODY_CHARS) text = text.slice(0, MAX_BODY_CHARS)
    return { ok: response.ok, status: response.status, text, latencyMs: Date.now() - startedAt }
  } catch (error) {
    return { ok: false, status: 0, text: '', latencyMs: Date.now() - startedAt, error: errorText(error) }
  }
}

/**
 * Build the Host-side request headers for one provider.
 * @param {object} provider - candidate.
 * @param {string|undefined} apiKey - resolved credential.
 * @returns {Record<string, string>} headers.
 */
function headersFor(provider, apiKey) {
  const headers = { accept: 'text/plain, application/json, */*', 'cache-control': 'no-cache' }
  for (const [key, value] of Object.entries(provider.headers)) headers[key] = value
  if (apiKey !== undefined) headers.Authorization = `Bearer ${apiKey}`
  return headers
}

/**
 * Probe one configured provider and decide whether it is a vLLM server.
 * Confirmed vLLM routes stay confirmed, so a later outage is shown as offline
 * instead of silently disappearing from the dashboard.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Host context.
 * @param {object} provider - candidate.
 * @param {{ kind: string }} record - previous detection state.
 * @param {{ timeoutMs: number }} settings - plugin settings.
 * @param {boolean} force - route explicitly included by the user.
 * @returns {Promise<{ kind: 'vllm'|'other'|'unknown', data?: object, status?: string, error?: string, skipReason?: string, latencyMs?: number }>} probe outcome.
 */
async function probeProvider(ctx, provider, record, settings, force) {
  const apiKey = await resolveApiKey(ctx, provider.apiKeyEnv)
  const headers = headersFor(provider, apiKey)
  const knownVllm = force || record.kind === 'vllm'
  /** Only a provider that has served a real metrics sample can become an outage card. */
  const metricsConfirmed = force || record.lastData !== null
  const metrics = await requestText(metricsUrlOf(provider.baseURL), headers, settings.timeoutMs)
  const parsed = metrics.ok ? parseVllmMetrics(metrics.text) : { ok: false }
  const metricsFailure = () => {
    if (metrics.ok) return '指标端点未返回 vLLM 指标'
    if (metrics.status === 401 || metrics.status === 403) return `指标端点不可用 (HTTP ${metrics.status})`
    return metrics.error ?? `指标端点不可用 (HTTP ${metrics.status})`
  }

  if (parsed.ok) {
    return { kind: 'vllm', data: parsed, latencyMs: metrics.latencyMs }
  }

  if (knownVllm) {
    // A backend that already served metrics keeps its card during an outage.
    // One that never exposed metrics stays a muted "no metrics" card so a
    // healthy inference gateway is not reported as a failed service.
    if (!metricsConfirmed) {
      return { kind: 'vllm', status: 'no-metrics', error: metricsFailure(), latencyMs: metrics.latencyMs }
    }
    if (metrics.ok) {
      return { kind: 'vllm', status: 'error', error: '未在 /metrics 发现 vLLM 指标', latencyMs: metrics.latencyMs }
    }
    if (metrics.status === 401 || metrics.status === 403) {
      return { kind: 'vllm', status: 'auth', error: `鉴权失败 (HTTP ${metrics.status})`, latencyMs: metrics.latencyMs }
    }
    return {
      kind: 'vllm',
      status: 'error',
      error: metrics.error ?? `指标端点 HTTP ${metrics.status}`,
      latencyMs: metrics.latencyMs,
    }
  }

  const models = await requestText(modelsUrlOf(provider.baseURL), headers, settings.timeoutMs)
  if (models.ok && modelsIndicateVllm(models.text)) {
    return { kind: 'vllm', status: 'no-metrics', error: metricsFailure(), latencyMs: metrics.latencyMs }
  }

  if (metrics.status === 0 || models.status === 0) {
    return {
      kind: 'unknown',
      skipReason: metrics.error ?? models.error ?? '无法连接',
      latencyMs: metrics.latencyMs,
    }
  }
  if (metrics.status === 401 || metrics.status === 403 || models.status === 401 || models.status === 403) {
    return {
      kind: 'unknown',
      skipReason: `需要凭据或接口不可用 (HTTP ${metrics.status === 401 || metrics.status === 403 ? metrics.status : models.status})`,
      latencyMs: metrics.latencyMs,
    }
  }
  if (metrics.ok) {
    return {
      kind: 'other',
      skipReason: '非 vLLM 端点（/metrics 无 vLLM 指标，/models 未声明 owned_by=vllm）',
      latencyMs: metrics.latencyMs,
    }
  }
  if (models.ok) {
    return {
      kind: 'other',
      skipReason: '非 vLLM 端点（/models 未声明 owned_by=vllm）',
      latencyMs: metrics.latencyMs,
    }
  }
  return {
    kind: 'other',
    skipReason: metrics.error ?? `指标端点 HTTP ${metrics.status}`,
    latencyMs: metrics.latencyMs,
  }
}

/**
 * Apply one probe outcome to the in-memory record, keeping the last good data
 * and history when a previously confirmed service fails.
 * @param {object} record - mutable record.
 * @param {object} result - probe outcome.
 * @param {{ historySize: number }} settings - plugin settings.
 * @param {number} at - timestamp.
 */
function applyProbeResult(record, result, settings, at) {
  record.kind = result.kind
  record.lastProbeAt = at
  record.latencyMs = result.latencyMs ?? null
  if (result.kind === 'vllm') {
    record.skipReason = ''
    if (result.data !== undefined) {
      const rates = computeRates(record.prev, result.data.counters, at)
      record.prev = { at, ...result.data.counters }
      const data = { ...result.data, ...rates }
      record.lastData = data
      record.status = 'online'
      record.lastSuccessAt = at
      record.lastError = ''
      record.history.push({
        t: at,
        running: data.running,
        waiting: data.waiting,
        kv: data.kvCachePct,
        gen: data.genTps,
        pre: data.promptTps,
        hit: data.prefixHitPct,
      })
      while (record.history.length > settings.historySize) record.history.shift()
    } else {
      record.status = result.status ?? 'error'
      record.lastError = result.error ?? '读取失败'
      record.prev = null
    }
    return
  }
  record.skipReason = result.skipReason ?? '未确认为 vLLM'
  record.status = 'unknown'
  record.lastError = ''
  record.prev = null
}

/** @param {number[]} values - candidate numbers. @returns {number|null} maximum finite value. */
function maxOrNull(values) {
  let max = null
  for (const value of values) {
    if (!Number.isFinite(value)) continue
    if (max === null || value > max) max = value
  }
  return max
}

/** @param {number[]} values - candidate numbers. @returns {number} sum of finite values. */
function sumFinite(values) {
  let total = 0
  for (const value of values) {
    if (Number.isFinite(value)) total += value
  }
  return total
}

/**
 * Build the JSON snapshot served to the Client.
 * @param {Map<string, object>} records - live per-provider records.
 * @param {object} settings - normalized settings.
 * @param {number} configured - number of configured candidates.
 * @param {boolean} loading - whether the first poll has not finished.
 * @returns {object} snapshot.
 */
function buildSnapshot(records, settings, configured, loading) {
  const providers = []
  const unconfirmed = []
  for (const record of records.values()) {
    const provider = record.provider
    const forced = settings.include.includes(provider.id)
    if (record.kind !== 'vllm' && !forced) {
      unconfirmed.push({
        id: provider.id,
        displayName: provider.displayName,
        host: provider.host,
        reason: record.skipReason === '' ? '未确认为 vLLM' : record.skipReason,
      })
      continue
    }
    const data = record.lastData
    const models = [...new Set([...provider.models, ...(data?.models ?? [])])]
    providers.push({
      id: provider.id,
      displayName: provider.displayName,
      endpoint: provider.endpoint,
      host: provider.host,
      models,
      status: record.status,
      error: record.lastError === '' ? undefined : record.lastError,
      running: data?.running ?? null,
      waiting: data?.waiting ?? null,
      kvCachePct: data?.kvCachePct ?? null,
      genTps: data?.genTps ?? null,
      promptTps: data?.promptTps ?? null,
      prefixHitPct: data?.prefixHitPct ?? null,
      awake: data?.awake ?? null,
      engines: data?.engines ?? null,
      latencyMs: record.latencyMs,
      updatedAt: record.lastSuccessAt > 0 ? record.lastSuccessAt : null,
      stale: data !== undefined && data !== null && record.status !== 'online',
      history: record.history.map(point => ({ ...point })),
      forced,
    })
  }
  const online = providers.filter(provider => provider.status === 'online')
  return {
    ok: true,
    version: 1,
    loading,
    generatedAt: Date.now(),
    refreshMs: settings.refreshMs,
    timeoutMs: settings.timeoutMs,
    historySize: settings.historySize,
    configured,
    providers,
    unconfirmed,
    totals: {
      providers: providers.length,
      online: online.length,
      running: round(sumFinite(online.map(provider => provider.running ?? Number.NaN)), 1),
      waiting: round(sumFinite(online.map(provider => provider.waiting ?? Number.NaN)), 1),
      maxKv: maxOrNull(online.map(provider => provider.kvCachePct ?? Number.NaN)),
      genTps: round(sumFinite(online.map(provider => provider.genTps ?? Number.NaN)), 1),
      promptTps: round(sumFinite(online.map(provider => provider.promptTps ?? Number.NaN)), 1),
    },
  }
}

/** @param {object} request - Fetch Request or IncomingMessage. @param {string} name - lowercase header. @returns {string|undefined} value. */
function headerOf(request, name) {
  if (request.headers !== undefined && typeof request.headers.get === 'function') {
    const value = request.headers.get(name)
    return value === null ? undefined : value
  }
  const raw = request.headers?.[name]
  if (Array.isArray(raw)) return raw[0]
  return typeof raw === 'string' ? raw : undefined
}

/**
 * Same-origin fence for the read route.
 * @param {object} request - request. @param {readonly string[]} methods - allowed methods.
 * @returns {{ status: number, error: string } | undefined} rejection.
 */
function rejectRequest(request, methods) {
  if (!methods.includes(request.method)) return { status: 405, error: `method not allowed: use ${methods.join(' or ')}` }
  const site = headerOf(request, 'sec-fetch-site')
  if (site === 'cross-site' || site === 'same-site') return { status: 403, error: 'cross-site requests are not allowed' }
  const origin = headerOf(request, 'origin')
  if (origin !== undefined) {
    const host = headerOf(request, 'host')
    try {
      if (host === undefined || new URL(origin).host !== host) return { status: 403, error: 'origin does not match host' }
    } catch {
      return { status: 403, error: 'malformed origin' }
    }
  }
  return undefined
}

/** @param {number} status - HTTP status. @param {unknown} body - JSON payload. @returns {Response} response. */
function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
    },
  })
}

/**
 * Activate the Host half.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Host plugin context.
 * @param {unknown} config - row config: refreshMs, timeoutMs, historySize, include, exclude.
 */
export function apply(ctx, config) {
  const settings = normalizeConfig(config)
  let records = new Map()
  let snapshot = buildSnapshot(records, settings, 0, true)
  let inflight

  const run = async () => {
    try {
      const candidates = discoverProviders(ctx, settings)
      const next = new Map()
      for (const candidate of candidates) {
        let record = records.get(candidate.id)
        if (record === undefined || record.baseURL !== candidate.baseURL) {
          record = {
            provider: candidate,
            baseURL: candidate.baseURL,
            kind: 'unknown',
            status: 'unknown',
            lastProbeAt: 0,
            lastSuccessAt: 0,
            latencyMs: null,
            lastError: '',
            skipReason: '',
            lastData: null,
            prev: null,
            history: [],
          }
        }
        record.provider = candidate
        next.set(candidate.id, record)
      }
      records = next
      await Promise.all([...records.values()].map(async (record) => {
        const forced = settings.include.includes(record.id)
        const now = Date.now()
        if (!forced && record.kind === 'other' && now - record.lastProbeAt < OTHER_PROBE_INTERVAL_MS) return
        if (!forced && record.kind === 'unknown' && now - record.lastProbeAt < UNKNOWN_PROBE_INTERVAL_MS) return
        if (!forced && record.kind === 'vllm' && record.lastData === null && record.status === 'no-metrics'
          && now - record.lastProbeAt < NO_METRICS_PROBE_INTERVAL_MS) return
        try {
          const result = await probeProvider(ctx, record.provider, record, settings, forced)
          applyProbeResult(record, result, settings, Date.now())
        } catch (error) {
          record.lastProbeAt = Date.now()
          record.status = 'error'
          record.lastError = errorText(error)
          record.prev = null
        }
      }))
      snapshot = buildSnapshot(records, settings, candidates.length, false)
    } catch (error) {
      snapshot = {
        ...snapshot,
        ok: false,
        loading: false,
        generatedAt: Date.now(),
        error: errorText(error),
      }
    }
    return snapshot
  }

  /**
   * Return the cached snapshot, or start a poll when forced.
   * @param {boolean} force - bypass the cache (timer or manual refresh).
   * @returns {Promise<object>} snapshot.
   */
  const refresh = async (force) => {
    if (!force) return snapshot
    if (inflight !== undefined) return inflight
    inflight = run()
    try {
      return await inflight
    } finally {
      inflight = undefined
    }
  }

  const stateResource = async (request) => {
    const rejection = rejectRequest(request, ['GET', 'HEAD'])
    if (rejection !== undefined) return jsonResponse(rejection.status, { ok: false, error: rejection.error })
    const url = new URL(request.url, 'http://localhost')
    const payload = await refresh(url.searchParams.get('force') === '1')
    return jsonResponse(200, payload)
  }

  ctx.effect(() => {
    let stopped = false
    let timer
    const tick = async () => {
      if (stopped) return
      try {
        await refresh(true)
      } catch {
        // run() contains its own failures; keep polling.
      }
      if (!stopped) timer = setTimeout(tick, settings.refreshMs)
    }
    timer = setTimeout(tick, 0)
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, 'vllm-load: metrics poller')

  ctx.inject(['webServer'], (webCtx) => {
    webCtx.effect(() => webCtx.webServer.register({
      kind: 'exact',
      path: STATE_PATH,
      resource: stateResource,
    }), 'vllm-load: state route')
  })
}
