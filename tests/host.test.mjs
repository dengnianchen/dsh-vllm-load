import assert from 'node:assert/strict'
import http from 'node:http'
import {
  computeRates,
  fetchModelDeploy,
  indexModelDeployServices,
  metricsUrlOf,
  modelDeployDataOf,
  modelsUrlOf,
  normalizeConfig,
  parseVllmMetrics,
} from '../index.js'

const METRICS = `
# HELP vllm:num_requests_running Number of requests in model execution batches.
# TYPE vllm:num_requests_running gauge
vllm:num_requests_running{engine="0",model_name="DeepSeek-Test"} 3.0
vllm:num_requests_running{engine="1",model_name="DeepSeek-Test"} 1.0
vllm:num_requests_waiting{engine="0",model_name="DeepSeek-Test"} 2.0
vllm:num_requests_waiting{engine="1",model_name="DeepSeek-Test"} 0.0
vllm:kv_cache_usage_perc{engine="0",model_name="DeepSeek-Test"} 0.4
vllm:kv_cache_usage_perc{engine="1",model_name="DeepSeek-Test"} 0.9
vllm:engine_sleep_state{engine="0",model_name="DeepSeek-Test",sleep_state="awake"} 1.0
vllm:engine_sleep_state{engine="1",model_name="DeepSeek-Test",sleep_state="awake"} 0.0
vllm:generation_tokens_total{engine="0",model_name="DeepSeek-Test"} 100
vllm:generation_tokens_total{engine="1",model_name="DeepSeek-Test"} 50
vllm:prompt_tokens_total{engine="0",model_name="DeepSeek-Test"} 1000
vllm:prefix_cache_queries_total{engine="0",model_name="DeepSeek-Test"} 1000
vllm:prefix_cache_hits_total{engine="0",model_name="DeepSeek-Test"} 250
vllm:request_queue_time_seconds_sum{engine="0",model_name="DeepSeek-Test"} 4
vllm:request_queue_time_seconds_count{engine="0",model_name="DeepSeek-Test"} 2
vllm:request_queue_time_seconds_sum{engine="1",model_name="DeepSeek-Test"} 1
vllm:request_queue_time_seconds_count{engine="1",model_name="DeepSeek-Test"} 2
`

const parsed = parseVllmMetrics(METRICS)
assert.equal(parsed.ok, true)
assert.equal(parsed.running, 4)
assert.equal(parsed.waiting, 2)
assert.equal(parsed.kvCachePct, 90)
assert.equal(parsed.queueMs, 1250)
assert.equal(parsed.awake, true)
assert.equal(parsed.engines, 2)
assert.deepEqual(parsed.models, ['DeepSeek-Test'])
assert.deepEqual(parsed.counters, { gen: 150, prompt: 1000, queries: 1000, hits: 250 })

assert.deepEqual(parseVllmMetrics('python_gc_objects_collected_total 1\nvllm:cache_config_info 1'), { ok: false })
assert.deepEqual(parseVllmMetrics(''), { ok: false })

assert.equal(metricsUrlOf('http://host:8000/v1'), 'http://host:8000/metrics')
assert.equal(metricsUrlOf('http://host:8000/v1/'), 'http://host:8000/metrics')
assert.equal(metricsUrlOf('https://host/prefix/v1'), 'https://host/prefix/metrics')
assert.equal(metricsUrlOf('http://host:8000'), 'http://host:8000/metrics')
assert.equal(modelsUrlOf('http://host:8000/v1/'), 'http://host:8000/v1/models')

const rates = computeRates(
  { at: 1000, gen: 100, prompt: 1000, queries: 1000, hits: 200 },
  { gen: 160, prompt: 2500, queries: 2000, hits: 500 },
  4000,
)
assert.equal(rates.genTps, 20)
assert.equal(rates.promptTps, 500)
assert.equal(rates.prefixHitPct, 30)

const reset = computeRates(
  { at: 1000, gen: 100, prompt: 1000, queries: 1000, hits: 200 },
  { gen: 10, prompt: 20, queries: 2000, hits: 500 },
  4000,
)
assert.equal(reset.genTps, null)
assert.equal(reset.promptTps, null)
assert.equal(reset.prefixHitPct, 30)

assert.deepEqual(computeRates(null, { gen: 1, prompt: 1, queries: 1, hits: 0 }, 1000), {
  genTps: null,
  promptTps: null,
  prefixHitPct: null,
})

assert.deepEqual(normalizeConfig(undefined), {
  refreshMs: 3000,
  timeoutMs: 4000,
  historySize: 120,
  include: [],
  exclude: [],
  modelDeployUrl: 'http://s-20261119201317-nldqd.ailab-agentshared.pjh-service.org.cn',
  modelDeployCookieRef: 'MODELDEPLOY_COOKIE',
})
assert.deepEqual(normalizeConfig({
  refreshMs: 10,
  timeoutMs: 999999,
  historySize: 5,
  include: 'a, b, a',
  exclude: ['c', 'c', ''],
  modelDeployUrl: 'http://127.0.0.1:19000/',
  modelDeployCookieRef: 'MY_COOKIE',
}), {
  refreshMs: 1000,
  timeoutMs: 30000,
  historySize: 10,
  include: ['a', 'b'],
  exclude: ['c'],
  modelDeployUrl: 'http://127.0.0.1:19000',
  modelDeployCookieRef: 'MY_COOKIE',
})
assert.equal(normalizeConfig({ modelDeployUrl: '' }).modelDeployUrl, '')

const pdService = {
  name: 'DeepSeek-V4.1-Flash-1214',
  served_model_name: 'DeepSeek-V4.1-Flash-1214',
  deploy_mode: 'pd',
  replica_count: 13,
  gateway: {
    status: 'running',
    public_host: 's-20261214225723-gl4f9.ailab-agentshared.pjh-service.org.cn',
    url: 'http://s-20261214225723-gl4f9.ailab-agentshared.pjh-service.org.cn',
    running_requests: 135,
    queued_requests: 86,
    queue_stats: { running: 135, queued: 86, mean_ms: 682 },
  },
  replicas: [
    { status: 'RUNNING', reqs_running: 30, gen_tps: 100.5, kv_cache_usage: 0.2, cache_hit_rate: 0.7 },
    { status: 'RUNNING', reqs_running: 20, gen_tps: 50.5, kv_cache_usage: 0.4, cache_hit_rate: 0.5 },
  ],
  pd_stages: {
    prefill: { cache_hits: 900, cache_queries: 1000, input_tps: 1234.5 },
    decode: { cache_hits: 500, cache_queries: 1000, gen_tps: 999.9 },
  },
}
const pd = modelDeployDataOf(pdService)
assert.equal(pd.status, 'online')
assert.equal(pd.data.running, 135)
assert.equal(pd.data.waiting, 86)
assert.equal(pd.data.kvCachePct, 40)
assert.equal(pd.data.queueMs, 682)
assert.equal(pd.data.genTps, 151)
assert.equal(pd.data.promptTps, 1234.5)
assert.equal(pd.data.prefixHitPct, 70)
assert.deepEqual(pd.data.models, ['DeepSeek-V4.1-Flash-1214'])
assert.equal(pd.data.replicas, 13)
assert.equal(pd.data.source, 'modeldeploy')

const singleService = {
  name: 'DeepSeek-V4.1-Flash-1017-1',
  served_model_name: 'DeepSeek-V4.1-Flash-1017',
  deploy_mode: 'single',
  replica_count: 1,
  gateway: {
    status: 'running',
    public_host: 's-20261207102340-lzwkr.ailab-agentshared.pjh-service.org.cn',
    url: 'http://s-20261207102340-lzwkr.ailab-agentshared.pjh-service.org.cn',
    running_requests: 48,
    queued_requests: 0,
  },
  replicas: [
    { status: 'RUNNING', reqs_running: 48, gen_tps: 4414.7, kv_cache_usage: 0.3816, cache_hit_rate: 0.837, queue_ms: 120 },
  ],
  pd_stages: {},
}
const single = modelDeployDataOf(singleService)
assert.equal(single.status, 'online')
assert.equal(single.data.running, 48)
assert.equal(single.data.waiting, 0)
assert.equal(single.data.kvCachePct, 38.2)
assert.equal(single.data.queueMs, 120)
assert.equal(single.data.genTps, 4414.7)
assert.equal(single.data.promptTps, null)
assert.equal(single.data.prefixHitPct, 83.7)
assert.deepEqual(single.data.models, ['DeepSeek-V4.1-Flash-1017'])

const pending = modelDeployDataOf({
  name: 'Pending-Service',
  gateway: { status: 'pending' },
  replicas: [],
})
assert.equal(pending.status, 'pending')

const index = indexModelDeployServices([pdService, singleService])
assert.equal(index.get('s-20261214225723-gl4f9.ailab-agentshared.pjh-service.org.cn'), pdService)
assert.equal(index.get('s-20261207102340-lzwkr.ailab-agentshared.pjh-service.org.cn'), singleService)

const server = http.createServer((request, response) => {
  if (request.url.startsWith('/data') && request.headers.cookie === 'session=test') {
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ services: [singleService] }))
    return
  }
  response.writeHead(401, { 'content-type': 'application/json' })
  response.end(JSON.stringify({ ok: false, error: 'login required' }))
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const address = server.address()
const fakeCtx = { get: () => undefined }
const deploySettings = normalizeConfig({
  modelDeployUrl: `http://127.0.0.1:${address.port}`,
  modelDeployCookieRef: 'MODELDEPLOY_COOKIE',
  timeoutMs: 2000,
})

process.env.MODELDEPLOY_COOKIE = 'session=test'
const deployHit = await fetchModelDeploy(fakeCtx, deploySettings)
assert.equal(deployHit.ok, true)
assert.equal(deployHit.services.length, 1)

process.env.MODELDEPLOY_COOKIE = 'session=wrong'
const deployAuth = await fetchModelDeploy(fakeCtx, deploySettings)
assert.equal(deployAuth.ok, false)
assert.equal(deployAuth.auth, true)
assert.match(deployAuth.error, /401/)

delete process.env.MODELDEPLOY_COOKIE
const deployMissing = await fetchModelDeploy(fakeCtx, deploySettings)
assert.equal(deployMissing.ok, false)
assert.equal(deployMissing.configured, false)
assert.match(deployMissing.error, /MODELDEPLOY_COOKIE/)

const deployDisabled = await fetchModelDeploy(fakeCtx, normalizeConfig({ modelDeployUrl: '' }))
assert.equal(deployDisabled.enabled, false)
assert.equal(deployDisabled.ok, true)

server.close()

console.log('host tests: ok')
