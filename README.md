# dsh-vllm-load

在左侧栏增加一个「模型负载」全局面板，实时展示**已配置 vLLM provider** 的负载：运行中 / 排队请求、排队耗时、KV 缓存占用、生成与输入吞吐、前缀缓存命中率。

面板只读，不改任何 provider 配置；API Key 只在 Host 侧解析，不会进入浏览器。

## 功能

- **全局入口**：左侧栏「模型负载」一行 + 主面板内容；离开会话也能看到。
- **左侧栏小面板**：侧栏底部（与 OSS 用量 / 端砚墨点同一区域）显示最多 4 个 vLLM 模型服务的请求圆环（缺少请求数据的服务保留灰色占位，不再被过滤），**一行 4 个、每个占 25% 宽度**；圆环放大到 60px，底下名称用 7px 小字、最多两行居中并省略超出部分。悬停圆环显示处理中、排队和排队耗时（不含名称）。标题行沿用状态点 + 标题 + 更新时间（到分钟）+ 设置按钮的样式：设置按钮打开「插件 → 模型负载 → 设置」，整行圆环是一个按钮，点击进入主面板。**ModelDeploy 登录态失效时**（Host 报告 `auth`），小面板主体不再显示圆环，改为提示「ModelDeploy 登录态已失效」和一个全宽按钮，点击直接打开「插件 → 模型负载 → 设置」去更新登录 Cookie。侧栏收起时隐藏。
- **自动发现**：Host 读取当前 profile 中 `@deepseek-ai/dsh-llm-pi-ai` 的 `providers`，对每个带 `baseURL` 的 route 探测：
  1. `GET {baseURL 去掉 /v1}/metrics`：出现 `vllm:*` 指标即认定为 vLLM；
  2. 否则 `GET {baseURL}/models`：任一模型 `owned_by: "vllm"` 也认定为 vLLM。
- **实时刷新**：默认每 3 秒轮询一次，所有 provider 并行拉取；单次请求超时 4 秒。Host 侧缓存快照，浏览器每 2 秒读取，手动点击「刷新」会立即触发一轮。
- **负载指标**：
  - 运行中 / 排队请求：`vllm:num_requests_running`、`vllm:num_requests_waiting`（多 engine 求和）；
  - 排队耗时：`vllm:request_queue_time_seconds_sum / _count` 的平均值；
  - KV 缓存：`vllm:kv_cache_usage_perc`（多 engine 取最高）；
  - 生成 / 输入吞吐：相邻两次采样的 `vllm:generation_tokens_total`、`vllm:prompt_tokens_total` 增量除以间隔；
  - 前缀缓存命中率：`vllm:prefix_cache_hits_total` / `vllm:prefix_cache_queries_total` 的增量比；
  - 每个 provider 保留最近一段采样，卡片内画 KV 缓存与生成速度的小趋势线；
  - 卡片右上角有一个请求环形图：绿色为处理中请求、黄色为排队请求，中心显示两者合计。
- **掉线保留**：已确认过的 vLLM 服务暂时不可达时，卡片保留上次数字并标记离线 / 鉴权失败 / 读取失败；服务恢复后重新变绿。
- **ModelDeploy 网关数据源**：只暴露 `/v1/models`、没有 `/metrics` 的智能体中心网关，如果出现在 ModelDeploy 面板（默认 `http://s-20261119201317-nldqd.ailab-agentshared.pjh-service.org.cn/`）里，Host 会读取其 `/data`，按网关公网 host 与 provider 的 `baseURL` 自动匹配：
  - 运行中 / 排队：`gateway.running_requests` / `gateway.queued_requests`；
  - 排队耗时：`gateway.queue_stats.mean_ms`（PD 部署为当前有排队阶段的最大均值），缺失时回退到运行副本 `queue_ms` 的平均值；
  - KV 缓存：运行副本 `kv_cache_usage` 的最高值；
  - 生成吞吐：副本 `gen_tps` 之和；
  - 输入吞吐：`pd_stages` 的 `input_tps` 之和（单体部署没有该字段时显示 `—`）；
  - 前缀命中：PD 阶段累计 `cache_hits / cache_queries`，没有阶段数据时取运行副本 `cache_hit_rate` 的平均值；
  - 卡片会标注 `ModelDeploy` 来源、副本数和匹配到的服务名。
  匹配到 ModelDeploy 服务的 provider 不再请求 `/metrics`；其他 provider 仍按 `/metrics` + `/models` 自动发现。
- **无指标后端**：`/models` 已声明 `owned_by=vllm`、但网关没有暴露 `/metrics` 的后端（例如只代理 `/v1/*` 的智能体中心端点）仍会以灰色「无指标」卡片列出，不计入在线数和合计；卡片说明指标端点状态，不影响推理。
- **识别透明**：非 vLLM 或无法确认的已配置 provider 折叠在面板底部「其他已配置 provider」里，并显示未被纳入的原因（非 vLLM、需要凭据、无法连接等）。
- **鉴权**：provider 配置了 `apiKeyEnv` 时，Host 通过 DSH 凭据服务解析（回退到进程环境变量），只用于请求 `/metrics` 和 `/models`；ModelDeploy 登录态用 `modelDeployCookieRef` 指向的凭据解析，只在 Host 侧放进 `Cookie` 请求头。面板快照和浏览器都不包含密钥或 Cookie。
- **设置页**：**插件 → 模型负载 → 设置** 可直接修改 ModelDeploy 面板地址，并输入、替换或清除登录 Cookie。Cookie 通过 DSH 凭据服务保存到本机凭据库，输入框只写不回显；也可以继续用 `cordis.patch.yml` 配置 `modelDeployUrl` / `modelDeployCookieRef`。

> DSH 0.4 起设置页迁移到插件面板：打开「插件 → 模型负载 → 设置」。要求 DSH `>=0.4.0-rc.1 <0.5.0-0`。

## 安装

```sh
dsh plugin --profile web install github:dengnianchen/dsh-vllm-load#v0.1.0-beta.5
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
    modelDeployUrl: http://s-20261119201317-nldqd.ailab-agentshared.pjh-service.org.cn
                          # 默认值；设为 '' 可关闭 ModelDeploy 数据源
    modelDeployCookieRef: MODELDEPLOY_COOKIE
                          # ModelDeploy 登录 Cookie 的凭据引用（默认 MODELDEPLOY_COOKIE）
```

- `include`：不依赖自动探测，直接按 vLLM 轮询 `/metrics`。适合服务启动较慢、或 `/metrics` 只挂在非默认路径的部署；若指标仍不可用，卡片会显示原因。注意：强制纳入后指标失败会按红色故障卡片展示，而不是灰色「无指标」。
- `exclude`：连「其他已配置 provider」列表里也不显示。
- `modelDeployUrl` / `modelDeployCookieRef`：`modelDeployUrl` 默认指向当前团队使用的 ModelDeploy 面板，设为空字符串即关闭；`modelDeployCookieRef` 默认 `MODELDEPLOY_COOKIE`，由 DSH 凭据服务解析，找不到时回退到宿主进程环境变量。
- 面板里的 provider 名称取自 `providers.<id>.displayName`，没有则用 route id；模型名合并配置里的 `models` 与指标标签 `model_name`。

## ModelDeploy 数据源配置

推荐在 **插件 → 模型负载 → 设置** 里配置：

1. 在浏览器登录 ModelDeploy 面板。
2. 打开开发者工具 → **Network**，刷新页面，选中任意请求；在 **Request Headers** 里找到 `Cookie`，复制整行值（形如 `name=value; other=value`，不是单个字段名）。
3. 打开 DSH **插件 → 模型负载 → 设置**，在「登录 Cookie」输入框粘贴整行值并保存。地址默认已经填好，无需修改。
4. 等下一轮刷新（默认 3 秒）或点看板右上角「刷新」。匹配到的智能体中心卡片会出现 `ModelDeploy` 标注和负载数字。

Cookie 只写入本机 DSH 凭据库（默认引用 `MODELDEPLOY_COOKIE`），设置页不会显示已保存的值。也可以不用设置页：在 DSH 凭据存储里创建同名引用，或让 `dsh-web` 宿主进程的环境变量 `MODELDEPLOY_COOKIE` 带上该值。**不要把 Cookie 写进 `cordis.patch.yml`、README 或对话中**。

登录态过期（ModelDeploy 页面提示约 7 天）后，面板会出现红色 `ModelDeploy 数据源读取失败：登录态无效 (HTTP 401)` 提示；回到设置页重新保存新的 Cookie 即可。如果引用还没配置，会显示黄色 `ModelDeploy 数据源未启用` 提示，此时其他 provider 仍会按 `/metrics` 正常工作。

验证匹配使用的是 provider `baseURL` 的 host 与 ModelDeploy 服务的 `gateway.public_host` / `gateway.url` host；当前三个智能体中心端点（`s-20261214225723-gl4f9`、`s-20261206193123-mcdp2`、`s-20261207102340-lzwkr`）都能自动匹配。

## 数据来源与限制

- **只识别 `llm-pi-ai` 的 provider**：当前读取 `@deepseek-ai/dsh-llm-pi-ai` 的 `providers` 字典；`deepseek-official` 这类单独适配器不在看板内。没有 `baseURL` 的目录 route（依赖 pi-ai 内置端点）不会被探测。
- **ModelDeploy 依赖登录态**：它没有公开的只读 API，`/data` 需要浏览器登录 Cookie；因此必须配置 `modelDeployCookieRef`。Cookie 过期、账号退出或服务端重启后需要更新。插件不会自动读取浏览器 Cookie，也不会把 Cookie 发到浏览器。没有 `gateway.public_host` / `gateway.url` 的服务（例如 `-CC` 变体）不会与 provider 自动匹配。
- **指标依赖 `/metrics`**：没有暴露 Prometheus 指标的 vLLM 版本只能看到灰色「无指标」卡片，无法显示负载数字。只识别最常见的 vLLM 指标名；老版本若指标名不同，需要在 `index.js` 的 `parseVllmMetrics` 中补映射。
- **吞吐是两次采样的瞬时值**：第一轮采样后才有数字；服务重启导致计数器归零时，该轮吞吐显示 `—`，下一轮恢复。多 engine 时吞吐为总和，KV 缓存为最高 engine 的占用。
- **Host 路由**：`GET /api/vllm-load/state[?force=1]` 只允许同源读取；`GET /api/vllm-load/settings` 读取设置与凭据状态；`POST /api/vllm-load/settings` 保存面板地址 / 凭据引用并写入或清除 Cookie。这些路由都不写凭据明文到快照，也不把 Cookie 返回给浏览器。
- **设置页与配置层**：设置页修改地址 / 引用时会通过配置编辑器写入 profile override；仅更换 Cookie 时不会重启插件。面板关闭或宿主卸载时轮询定时器一并清理。

## 开发

```sh
npm test    # tests/host.test.mjs：指标解析、速率计算、配置钳制、ModelDeploy 映射与 Cookie 请求
npm run check
```

改完先装进沙箱（独立 `DSH_HOME`、端口 3098）联调，**不要为了验证重启主 DSH**；发版后才用上面的 tag 规格装进主 DSH。

```sh
SB=/home/dengnianchen/projects/test/dsh-sandbox
DSH_HOME="$SB" dsh plugin --profile web install /home/dengnianchen/projects/dsh-plugins-dev/dsh-vllm-load
```

沙箱里需要至少一个可访问的 vLLM provider（`llm-pi-ai` 的 `providers` 中带 `baseURL`、其 `/metrics` 暴露 `vllm:*`），面板才能显示卡片。

## 版本

- `0.1.0-beta.5` — 设置页迁移到插件面板「模型负载 → 设置」页签（`plugins.bundle.settings`，移除 `settings.section` 与图标）；侧栏设置按钮改用 pluginNavigation 跳转插件面板；要求 DSH `>=0.4.0-rc.1`。

- `0.1.0-beta.3` — 左侧栏小面板去掉刷新按钮，仅保留设置按钮；更新时间改为只显示到分钟（去掉秒）。
- `0.1.0-beta.2` — 左侧栏圆环悬停文本去掉服务名称，新增排队耗时。
- `0.1.0-beta.1` — 首个 Beta 版：汇总 alpha 阶段功能——左侧栏请求圆环小面板（单行 4 个、名称最多两行、设置入口、整行点击进入主面板）、主面板卡片请求环形图、排队耗时指标（ModelDeploy 与直连 vLLM）、ModelDeploy Cookie 设置页；以及自动发现、掉线保留、无指标卡片等。本版代码与 `0.1.0-alpha.14` 一致，仅版本号与描述更新。
- `0.1.0-alpha.14` — 主面板卡片新增「排队耗时」指标：ModelDeploy 来源取 `queue_stats.mean_ms`（缺失时用副本 `queue_ms` 平均），直连 vLLM 取 `request_queue_time_seconds` 直方图均值；卡片指标区改为 4 列布局以容纳 7 项指标。
- `0.1.0-alpha.13` — 侧栏圆环下的服务名称最多显示两行（超出省略）；圆环改为展示最多 4 个已配置 vLLM 服务，即使其中一个暂时没有请求数据也保留灰色圆环，不会再少显示。
- `0.1.0-alpha.12` — 侧栏圆环下的服务名称字号改为 7px，并显式居中。
- `0.1.0-alpha.11` — 侧栏圆环下的服务名称字号由 10px 再缩小一半到 5px。
- `0.1.0-alpha.10` — 侧栏小面板标题行最右按钮改为「模型负载设置」，直接打开设置分区；请求圆环整行合并为一个按钮，点击任意位置进入主面板。
- `0.1.0-alpha.9` — 左侧栏请求圆环改为单行 4 列（每个 25% 宽度），圆环放大到 60px，名称文字缩小并在超出时省略。
- `0.1.0-alpha.8` — 左侧栏底部新增模型负载小面板：显示最多 4 个在线服务的请求圆环（2×2 排列），标题行采用 OSS 用量 / 端砚墨点的状态点 + 更新时间 + 工具按钮样式；点击圆环或打开按钮可跳转全局面板。
- `0.1.0-alpha.7` — 每张 provider 卡片右上角新增请求环形图：绿色表示处理中、黄色表示排队中，中心显示总请求数；`0` 或未知数据时保留环形轨道占位。
- `0.1.0-alpha.6` — 放大并居中速度表图标：改用接近整圆的仪表弧、指针与刻度，铺满 24×24 画布，不再只占下半部分。
- `0.1.0-alpha.5` — 左侧栏入口与「插件 → 模型负载 → 设置」图标统一改为速度表图标，与插件图标风格一致。
- `0.1.0-alpha.4` — 新增 **插件 → 模型负载 → 设置** 页面：可直接填写 / 替换 / 清除 ModelDeploy 登录 Cookie，并修改面板地址；Cookie 写入本机 DSH 凭据库（默认 `MODELDEPLOY_COOKIE`），只写不回显。新增 `GET/POST /api/vllm-load/settings` 路由；仅更换 Cookie 时不重启插件。
- `0.1.0-alpha.3` — 新增可选的 ModelDeploy 数据源：通过 `modelDeployCookieRef` 指定的凭据读取 `/data`，按网关 host 自动匹配智能体中心等网关型 vLLM provider，映射运行 / 排队、KV 缓存、生成 / 输入吞吐与前缀命中率；未配置凭据或登录态失效时在面板顶部提示。新增 `modelDeployUrl`、`modelDeployCookieRef` 配置项。
- `0.1.0-alpha.2` — 区分「指标不可用」与「服务故障」：`/models` 声明为 vLLM 但网关未暴露 `/metrics` 的后端显示灰色「无指标」卡片，不再误报为鉴权失败；只有曾经拿到过指标的服务掉线时才显示红色故障卡片。
- `0.1.0-alpha.1` — 首个版本：左侧栏「模型负载」全局面板；自动发现 llm-pi-ai 中配置的 vLLM provider；展示运行 / 排队请求、KV 缓存、生成 / 输入吞吐、前缀缓存命中率与趋势；支持 include / exclude、掉线保留与底部未纳入说明。
