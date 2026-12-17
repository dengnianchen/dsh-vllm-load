import assert from 'node:assert/strict'
import {
  computeRates,
  metricsUrlOf,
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
`

const parsed = parseVllmMetrics(METRICS)
assert.equal(parsed.ok, true)
assert.equal(parsed.running, 4)
assert.equal(parsed.waiting, 2)
assert.equal(parsed.kvCachePct, 90)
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
})
assert.deepEqual(normalizeConfig({
  refreshMs: 10,
  timeoutMs: 999999,
  historySize: 5,
  include: 'a, b, a',
  exclude: ['c', 'c', ''],
}), {
  refreshMs: 1000,
  timeoutMs: 30000,
  historySize: 10,
  include: ['a', 'b'],
  exclude: ['c'],
})

console.log('host tests: ok')
