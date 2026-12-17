# dsh-vllm-load

在左侧栏增加一个「模型负载」全局面板，实时展示**已配置 vLLM provider** 的负载：运行中 / 排队请求、KV 缓存占用、生成与输入吞吐、前缀缓存命中率。

面板只读，不改任何 provider 配置；API Key 只在 Host 侧解析，不会进入浏览器。

## 功能

- **全局入口**：左侧栏「模型负载」一行 + 主面板内容；离开会话也能看到。
- **自动发现**：Host 读取当前 profile 中 `@deepseek-ai/dsh-llm-pi-ai` 的 `providers`，对每个带 `baseURL` 的 route 探测：
  1. `GET {baseURL 去掉 /v1}/metrics`：出现 `vllm:*` 指标即认定为 vLLM；
  2. 否则 `GET {baseURL}/models`：任一模型 `owned_by: "vllm"` 也认定为 vLLM。
- **实时刷新**：默认每 3 秒轮询一次，所有 provider 并行拉取；单次请求超时 4 秒。Host 侧缓存快照，浏览器每 2 秒读取，手动点击「刷新」会立即触发一轮。
- **负载指标**：
  - 运行中 / 排队请求：`vllm:num_requests_running`、`vllm:num_requests_waiting`（多 engine 求和）；
  - KV 缓存：`vllm:kv_cache_usage_perc`（多 engine 取最高）；
  - 生成 / 输入吞吐：相邻两次采样的 `vllm:generation_tokens_total`、`vllm:prompt_tokens_total` 增量除以间隔；
  - 前缀缓存命中率：`vllm:prefix_cache_hits_total` / `vllm:prefix_cache_queries_total` 的增量比；
  - 每个 provider 保留最近一段采样，卡片内画 KV 缓存与生成速度的小趋势线。
- **掉线保留**：已确认过的 vLLM 服务暂时不可达时，卡片保留上次数字并标记离线 / 鉴权失败 / 读取失败；服务恢复后重新变绿。
- **无指标后端**：`/models` 已声明 `owned_by=vllm`、但网关没有暴露 `/metrics` 的后端（例如只代理 `/v1/*` 的智能体中心端点）仍会以灰色「无指标」卡片列出，不计入在线数和合计；卡片说明指标端点状态，不影响推理。
- **识别透明**：非 vLLM 或无法确认的已配置 provider 折叠在面板底部「其他已配置 provider」里，并显示未被纳入的原因（非 vLLM、需要凭据、无法连接等）。
- **鉴权**：provider 配置了 `apiKeyEnv` 时，Host 通过 DSH 凭据服务解析（回退到进程环境变量），只用于请求 `/metrics` 和 `/models`；面板快照里不包含密钥。

## 安装

```sh
dsh plugin --profile web install github:dengnianchen/dsh-vllm-load#v0.1.0-alpha.2
```

或在 Web GUI 的 **Plugins** 页添加。**首次安装**（新包名）需要重启宿主；之后同包名升级通常热生效。

## 配置

包内 patch 故意不带 `config`，不配也能直接跑。需要调整时在 profile 的 `cordis.patch.yml` 加一行同名 override：

```yaml
- id: vllm-load
  name: '@dyapple/dsh-vllm-load'
  config:
    refreshMs: 3000       # 1000–60000，默认 3000
    timeoutMs: 4000       # 1000–30000，默认 4000
    historySize: 120      # 10–600，默认 120
    include: []           # 强制纳入看板的 route id（自动探测失败时用）
    exclude: []           # 永久排除的 route id
```

- `include`：不依赖自动探测，直接按 vLLM 轮询 `/metrics`。适合服务启动较慢、或 `/metrics` 只挂在非默认路径的部署；若指标仍不可用，卡片会显示原因。注意：强制纳入后指标失败会按红色故障卡片展示，而不是灰色「无指标」。
- `exclude`：连「其他已配置 provider」列表里也不显示。
- 面板里的 provider 名称取自 `providers.<id>.displayName`，没有则用 route id；模型名合并配置里的 `models` 与指标标签 `model_name`。

## 数据来源与限制

- **只识别 `llm-pi-ai` 的 provider**：当前读取 `@deepseek-ai/dsh-llm-pi-ai` 的 `providers` 字典；`deepseek-official` 这类单独适配器不在看板内。没有 `baseURL` 的目录 route（依赖 pi-ai 内置端点）不会被探测。
- **指标依赖 `/metrics`**：没有暴露 Prometheus 指标的 vLLM 版本只能看到灰色「无指标」卡片，无法显示负载数字。只识别最常见的 vLLM 指标名；老版本若指标名不同，需要在 `index.js` 的 `parseVllmMetrics` 中补映射。
- **吞吐是两次采样的瞬时值**：第一轮采样后才有数字；服务重启导致计数器归零时，该轮吞吐显示 `—`，下一轮恢复。多 engine 时吞吐为总和，KV 缓存为最高 engine 的占用。
- **Host 路由**：`GET /api/vllm-load/state[?force=1]`，只允许同源读取；`force=1` 立即触发一轮探测。该路由不写配置，也不暴露凭据。
- **无配置页**：当前只通过 `cordis.patch.yml` 调参，没有 Settings 页面。面板关闭或宿主卸载时轮询定时器一并清理。

## 开发

```sh
npm test    # tests/host.test.mjs：指标解析、速率计算、配置钳制
npm run check
```

改完先装进沙箱（独立 `DSH_HOME`、端口 3098）联调，**不要为了验证重启主 DSH**；发版后才用上面的 tag 规格装进主 DSH。

```sh
SB=/home/dengnianchen/projects/test/dsh-sandbox
DSH_HOME="$SB" dsh plugin --profile web install /home/dengnianchen/projects/dsh-plugins-dev/dsh-vllm-load
```

沙箱里需要至少一个可访问的 vLLM provider（`llm-pi-ai` 的 `providers` 中带 `baseURL`、其 `/metrics` 暴露 `vllm:*`），面板才能显示卡片。

## 版本

- `0.1.0-alpha.2` — 区分「指标不可用」与「服务故障」：`/models` 声明为 vLLM 但网关未暴露 `/metrics` 的后端显示灰色「无指标」卡片，不再误报为鉴权失败；只有曾经拿到过指标的服务掉线时才显示红色故障卡片。
- `0.1.0-alpha.1` — 首个版本：左侧栏「模型负载」全局面板；自动发现 llm-pi-ai 中配置的 vLLM provider；展示运行 / 排队请求、KV 缓存、生成 / 输入吞吐、前缀缓存命中率与趋势；支持 include / exclude、掉线保留与底部未纳入说明。
