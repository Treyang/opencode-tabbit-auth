# Tabbit 外部工具 / 模型反代 可行性总表

> 侦察目标：**穷尽「让 Tabbit 的 AI 用上外部自定义工具」的所有技术路径**，并回答由此衍生的真实需求「**把 Tabbit 的模型反代出来给外部 agent（DSH / Claude Code / Codex）用**」。
> 证据分级：`实测`（真跑过）/ `静态`（读 chunk 源码或二进制 strings）/ `推测`（基于证据的推断，未验证）。
> 采集时间：2026-11-01。Tabbit v1.19.25.0，Chromium 155 内核。
> 素材：`/tmp/tb/`（86 个 web chunk）、`/tmp/tb2/`（20 个 browser-use 相关 chunk）、`/tmp/fw_strings.txt`（`Tabbit Framework` 二进制 strings 转储，374262 行）、本仓库 `docs/recon-tabbit.md`。

---

## 0. 结论先行

### 0.1 两个问题分开答

**问题 A：能不能让 Tabbit 的 AI 用上「外部自定义工具」？**

> **能，但只有一条是官方正规路径：远程 MCP。**
> 它跑在 Tabbit 云端，工具执行权在 Tabbit 手里，你（外部客户端）拿不到执行权——**这恰好不满足「反代模型给 agent 用」的需求**，但对「给 Tabbit 加能力」是成立的。

**问题 B：能不能把 Tabbit 的模型反代出来，给 DSH / Claude Code / Codex 这类客户端当模型源（含工具调用）？**

> **纯走 `web.tabbit.ai` 聊天协议：只能当「纯对话模型」，工具调用无解**（请求侧没有 `tools` 通道，三条独立证据，见 §7）。
> **但发现了一条官方自带的旁路（本次侦察最大的收获）**：Tabbit 为了让自带的 Codex 跑起来，**在本机开了一个 OpenAI Responses API 的 loopback 网关**（`http://127.0.0.1:<port>/v1`，SSE 流式，bearer 鉴权，天然吃 `tools`），后端转 Tabbit 云端 `/api/v1/local-agent-runtime/responses`，**用的就是 Tabbit 订阅的模型**。
> → 反代的最优解不是重写聊天协议，而是**借道这个 loopback**（见 §4，P0 路径）。

### 0.2 路径总表（按可行性排序）

| # | 路径 | 能否满足「外部自定义工具」 | 能否满足「Tabbit 模型 + 外部工具」 | 证据等级 | 工作量 |
|---|---|---|---|---|---|
| **P0** | **Local Agent loopback Responses 网关**（`127.0.0.1:<port>/v1`） | ✅ 能（它本身就是给工具型 agent 用的） | ✅ **能，且是唯一原生支持 `tools` 的通道** | 静态（二进制 strings，强）；端口/令牌获取未实测 | 小–中（拿 port+token 即可，无需逆向协议） |
| **P1** | **Tabbit 原生远程 MCP**（`/mcp-settings`，`/proxy/mcp`） | ✅ 能（用户自配 Streamable HTTP MCP） | ❌ 不能（工具在云侧执行，客户端无执行权） | 实测（接口 200 + 推荐列表） | 极小（配置即可） |
| **P2** | **本地 Agent（Codex/Claude/Cursor/WorkBuddy provider）+ 本地 skill/WebMCP** | ⚠️ 部分（Tabbit 能驱动机器上的 CLI 与浏览器，但**刻意禁用 MCP**） | ❌ 方向相反（是 Tabbit 用你的 CLI，不是你的 CLI 用 Tabbit 模型） | 静态（`agent-provider-*.mjs` + 二进制配置模板） | 中 |
| **P3** | **浏览器侧工具集（browser-use，27 个）** | ❌ 不能加新工具（前端硬编码，无注册接口） | ❌ 无关 | 实测（`/browser-use/test-tools` 活页面）+ 静态 | — |
| **P4** | **Prompt 模拟工具调用**（反代 + 文本解析） | ⚠️ 能凑合（客户端自己执行工具） | ✅ 能（唯一不依赖 loopback 的降级方案） | 静态（协议无 tools 字段）+ 推测（模型配合度） | 中（可靠性和体验差） |
| **P5** | **请求体直接塞 `tools`/`functions`** | ❌ 不可能 | ❌ 不可能 | 静态（字段全集穷举，三条证据） | — |

---

## 1. 架构总览（三个执行域）

```mermaid
flowchart LR
  subgraph Web["web.tabbit.ai（内嵌 Web 应用）"]
    UI[面板 UI / 输入框] -->|POST /runs input_payload| API[Tabbit 云]
    UI -->|/proxy/mcp/*| MCPS[云侧 MCP 代理]
  end
  subgraph Cloud["Tabbit 云端"]
    API --> MODEL[订阅模型]
    MODEL -->|tool_started| API
    MCPS --> EXT[外部远程 MCP Server]
    LA["/api/v1/local-agent-runtime/responses"]
  end
  subgraph Local["本机（Chromium 进程）"]
    GW["Local Agent Gateway<br/>127.0.0.1:port/v1（Responses API）"]
    CODEX[自带 codex-app-server] -->|model_provider=tabbit-local| GW
    GW -->|HTTPS + 令牌| LA
    UI -->|tool_started 里属于浏览器工具的那批| BR[浏览器工具执行器<br/>AI Panel 17 + CDP 10]
  end
```

一句话：**工具执行分三域**——云端（`e2b_bash`/`image_generate`/`memory_*`/MCP）、浏览器（click/fill/navigate…27 个）、本机（Local Agent 驱动的 Codex/CLI）。**外部客户端能插手的只有「云端 MCP 配置」和「本机 loopback」两处。**

---

## 2. P0：Local Agent loopback Responses 网关（★ 反代最优路径）

### 2.1 原理

Tabbit 的「Local Agent」功能 = Tabbit 面板驱动本机安装的 Codex / Claude Code / Cursor / WorkBuddy。Codex 是完整工具型 agent，它需要 OpenAI **Responses API**（`wire_api="responses"`）。Tabbit 的做法是：**浏览器进程内起一个 HTTP 服务，伪装成 OpenAI provider**，把 Codex 的请求转给 Tabbit 云，再把云端的 SSE 流原样回给 Codex。

```
Codex ──POST /v1/responses（带 tools 数组）──▶ 127.0.0.1:<port>
      ◀──SSE: response.output_item.added (function_call) ──┘
                                              │
                                              ▼ HTTPS + Tabbit 令牌
                              web.tabbit.ai/api/v1/local-agent-runtime/responses
```

### 2.2 证据（全部 `静态`，来源 `Tabbit Framework` 二进制 strings）

| 证据 | 原文 |
|---|---|
| 实现文件 | `../../tab/browser/codex_local_agent/codex_local_agent_gateway.cc` |
| 启动函数 | `StartLoopbackServer`、`OnLoopbackServerStarted`、`LoadCacheAndStartServer`、`Cannot start Local Agent loopback` |
| 监听地址 | **`http://127.0.0.1:%d/v1`**（另有 `127.0.0.1:%d`） |
| 流式响应 | `HTTP/1.1 200 OK`、`Content-Type: text/event-stream`、`Cache-Control: no-store`、`Transfer-Encoding: chunked`、`Connection: close` |
| 鉴权失败 | `local_agent_access_denied` / “Local Agent loopback authorization failed” |
| 路由失败 | `route_not_found` / “Local Agent loopback route was not found” |
| 工具相关错误 | **`unsupported_tool`**、**`model_tools_unavailable`**、`inference_not_ready` |
| 请求约束 | `X-Client-Request-Id must be a lowercase UUID`；`A loopback connection cannot carry overlapping requests` |
| 模型目录门禁 | `No verified Local Agent catalog is available`、`catalog_unavailable`、`PersistCatalog`、`catalog-cache.json`、`X-Tabbit-Applied-Catalog-Revision`、`If-None-Match` |
| 云端后端 | `/api/v1/local-agent-runtime/responses`、`/models`、`/images`、`/challenges`、`/exchange`、`/requests/`、`/audit/`、`/audit/events?cursor=` |
| 令牌机制 | `TABBIT_LOCAL_AGENT_LOOPBACK_TOKEN`、`ScheduleTokenRefresh`、`Local Agent token refresh completed`、`codex_local_agent_installation_key.cc`（`ecdsa_sha256`/`native_unexportable`/`device-key-bound-v1`/`installation-pop-v1`）、`challengeId`/`audience`/`exchangeVersion`/`applicationProof`/`publicKeySpki` |
| 给 Codex 的 provider 配置（模板） | `model_provider = "tabbit-local"`；`model_providers.tabbit-local={name="Tabbit Local",base_url=<127.0.0.1:port/v1>,wire_api="responses",requires_openai_auth=false,supports_websockets=false,auth={command=<...>,args=<...>,timeout_ms=5000,refresh_interval_ms=0,cwd=<...>}}`；`model_providers.tabbit-local.base_url`；`model_providers.tabbit-local.auth.command` |
| 令牌获取方式（高置信推断） | 相邻字符串 `auth.command` → `/usr/bin/printenv` → `supports_websockets`，即 `command="/usr/bin/printenv", args=["TABBIT_LOCAL_AGENT_LOOPBACK_TOKEN"]`（`shell_environment_policy.exclude=["TABBIT_LOCAL_AGENT_LOOPBACK_TOKEN"]` 佐证该变量是 Codex 专用秘密） |
| 注入给 Codex 的 MCP | `mcp_servers.tabbit_workspace={url=<...>/mcp/workspace-dependencies,bearer_token_env_var="TABBIT_LOCAL_AGENT_LOOPBACK_TOKEN",enabled=true,required=false,omit_tools_from=["deferred"]}` |

**推论（`推测`，但依据很强）**：Codex 在这条通路上用 Tabbit 订阅模型跑完整工具链 → **云端确实接受 `tools` 定义并回 `function_call`**。`unsupported_tool` / `model_tools_unavailable` 两个错误码说明「按模型校验工具能力」，与模型清单里 `supportsTools` 字段（二进制里也有 `supportsTools`、`modelListSource`、`modelsFetchedAt`、`maxTokens` 等）互相印证。

### 2.3 实现步骤（待实测验证）

1. 在 Tabbit 里启用 Local Agent（触发网关启动）。
2. 找端口：`lsof -iTCP -sTCP:LISTEN -P -n | grep -i -E 'Tabbit|codex'`。
3. 拿令牌：`ps eww -p $(pgrep -f codex-app-server | head -1) | tr ' ' '\n' | grep TABBIT_LOCAL_AGENT_LOOPBACK_TOKEN`（同用户进程 env 可读；若被 SIP/权限拒绝，此路径降级为「不可自动化」）。
   - 备选：让网关自己吐（`auth.command` 机制）；或走 `challenges → exchange` 用 Keychain 里的 installation key 签名换 token（密钥标 `native_unexportable`，难度高）。
4. 探测：`curl -N http://127.0.0.1:<port>/v1/models -H "Authorization: Bearer $TOK"`。
5. 带工具调用：`POST /v1/responses`，body 用标准 Responses 格式（`input` + `tools:[{type:"function",name,description,parameters}]`），看是否回 `function_call` 的 SSE 事件。
6. 若能通，反代插件只需做：**端口/令牌发现 + 生命周期管理（网关随 Tabbit 存活）+ 多客户端排队（见 2.4 风险）**，不需要实现任何协议翻译。

### 2.4 风险与限制

| 风险 | 说明 |
|---|---|
| 端口随机 | 模板是 `127.0.0.1:%d`，每次启动可能变化 → 需运行时探测 |
| 令牌有生命周期 | `ScheduleTokenRefresh` + `Local Agent token expired` → 需定期重取（或复刻 refresh） |
| 只允许 `route_not_found` 以外的少数路由 | 只见到 `/v1` 基址；`chat/completions` 在整个二进制里 **0 命中** → 大概率只有 Responses API，没有 Chat Completions |
| 并发 | 「A loopback connection cannot carry overlapping requests」→ 单连接不能并发，多客户端要自己排队/多连接 |
| 模型门禁 | 必须先拿到 `verified catalog`（`catalog-cache.json`），否则 `catalog_unavailable` |
| 非公开接口 | 属内部实现，Tabbit 升级可能改协议/端口/令牌策略；不能算稳定 API |
| 是否只认自家 Codex | 未知（`local_agent_access_denied` 只提到 bearer 校验）。**这是最需要实测的一步** |

### 2.5 工作量估算

- 只读探测打通（拿到 port + token + `/v1/responses` 可用）：**0.5–1 天**
- 做成稳定反代组件（发现 + 刷新 + 排队 + 多客户端 + 降级）：**3–5 天**
- 若必须复刻 installation key 签名（拿不到 env）：**+1–2 周，且可能因 `native_unexportable` 失败**

---

## 3. P1：Tabbit 原生远程 MCP（官方正规路径）

### 3.1 原理

Tabbit 内置 MCP 支持：用户在 `/mcp-settings` 里填一个 **远程 Streamable HTTP MCP server**（+ headers / OAuth），Tabbit **云端**去连它、拉工具列表、在 agent 模式里调用。前端只是配置界面与状态展示，**不参与 MCP 连接**。

### 3.2 客户端实现（`静态`，`/tmp/tb/page-4051ca6003befb4f.js` + `/tmp/tb/96630-b15daae5bd6aa7ec.js`）

base = `/proxy/mcp`（服务端命名空间）：

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/proxy/mcp/servers/save` | body `{name, server_url, headers?, id?}`（编辑带 id） |
| GET | `/proxy/mcp/servers?probe=true\|false` | 列表，`probe=true` 会实际探测连通性 |
| PUT | `/proxy/mcp/servers/{id}/enable` | body `{enabled:bool}` |
| DELETE | `/proxy/mcp/servers/{id}` | 删除 |
| POST | `/proxy/mcp/servers/{id}/oauth/start` | → `{authorization_url, oauth_state_id}` |
| GET | `/proxy/mcp/oauth/states/{id}` | 轮询 `polling/succeeded/failed/error/timeout` |
| GET | `/proxy/mcp/recommendations` | 官方推荐列表 |

- 返回约定：`{success:true,data:{...}}` / `{success:false,error,status}`（401 = 未登录）。
- server 对象：`id / name / server_url / headers / enabled / connection_status / created_at`；`connection_status ∈ connected | needs_auth_support_oauth | needs_auth | disabled | error | unknown`。
- 表单校验：`server_url` 必须 `https://` 且 `new URL()` 可解析；headers `[{key,value}]`，key 必填且唯一。
- 文案 `mcp.dialog.streamableHttpOnly` → **只支持 Streamable HTTP（远程），不支持 stdio**。
- 批量导入支持 `{"mcpServers":{"<name>":{"url","headers"}}}`（Cursor 风格）。
- 跨标签同步：`BroadcastChannel("tab-web:mcp")`，topic `mcp:servers-changed`。

### 3.3 实测（2026-11-01）

- `GET /proxy/mcp/servers?probe=false` → **200 `{"servers":[]}`**（接口存在、Cookie 已认证、当前账号未配 server）。
- `GET /proxy/mcp/recommendations` → 200，`{zh:[...],en:[...]}` 各 9 条官方推荐：GitHub MCP `https://api.githubcopilot.com/mcp/`、Context7 `https://mcp.context7.com/mcp`、Supabase `https://mcp.supabase.com/mcp`、Notion `https://mcp.notion.com/mcp`、Stripe `https://mcp.stripe.com`、Linear `https://mcp.linear.app/mcp`、Cloudflare `https://mcp.cloudflare.com/mcp`、Gmail `https://gmailmcp.googleapis.com/mcp/v1`、Google Calendar `https://calendarmcp.googleapis.com/mcp/v1`；`extra_json` 三种形态：`{headers:{Authorization:"Bearer ..."}}`、`{oauth:{clientId,clientSecret}}`、`{servers:{github:{...}}}`。

### 3.4 「MCP 工具会不会真被模型调用」——证据与缺口

- `静态`：聊天流代码里**没有任何 MCP 专用渲染分支**（全库 `grep -i mcp` 只命中 4 个文件：设置页、输入框 chip、路由表、API client）。
- `静态`：输入框的 MCP chip（`/tmp/tb/47742-…`，`data-testid="mcp-picker-trigger"`）**只做全局 enabled 开关**，没有「按会话/按消息选 MCP」。
- 因为工具调用走的是通用 `tool_started` / `tool_finished` 事件 + `tool_call_name` 字符串，MCP 工具大概率**复用通用工具渲染** → 从 UI 看不出来是 MCP。
- **缺口（需写操作实测）**：加一个公共 MCP（如 Context7）→ 发一条 agent 模式消息 → 看 `tool_started` 里是否出现 MCP 工具名。我已向 Lead 提交该探测方案（有副作用：写一条可删配置 + 消耗一次 run），**尚未执行**。

### 3.5 对「反代」的意义：无

MCP 工具在**云端执行**，客户端拿不到 `tools` 定义、也拿不到执行权。哪怕完全打通，也只能让「Tabbit 自己」多几个工具，不能让 Claude Code / Codex 的工具在 Tabbit 上跑。

### 3.6 实现步骤（给「给 Tabbit 加能力」场景）

1. 自建一个 Streamable HTTP MCP server（必须公网 HTTPS）。
2. `POST /proxy/mcp/servers/save`（或用 UI）写入 `{name, server_url, headers}`。
3. `GET /proxy/mcp/servers?probe=true` 确认 `connection_status: connected`。
4. 在 agent 模式对话里让它调该工具（待实测确认触发条件）。
5. 不用时 `DELETE /proxy/mcp/servers/{id}`。

工作量：**极小**（配置级，无需逆向）。

---

## 4. P2：本地 Agent（Codex / Claude / Cursor / WorkBuddy）+ 本地 skill / WebMCP

### 4.1 原理

Tabbit 的 Local Agent 会拉起用户机器上已经装好的 CLI，并把对话、任务上下文喂给它，让它在本机执行（读写文件、跑命令）。这**确实等于「Tabbit 用上了外部工具」**，但方向与需求 B 相反：是 Tabbit 借用你的 CLI，不是你的 CLI 借用 Tabbit 模型。

### 4.2 静态证据（`TabbitDance/runtime/src/*.mjs`）

- `agent-provider-codex.mjs`：`spawnAgentProcess(await codexPath(), ['app-server','--listen','stdio://'])`；`VISIBLE_CONFIG = { mcp_servers:{}, 'features.apps':false, 'features.hooks':false, 'features.plugins':false, 'features.browser_use':false, 'features.computer_use':false }`；`isolatedVisibleConfig()` 把用户自己的每个 MCP server 显式写成 `{enabled:false}`（>500 个报「Codex 工具配置过多」）；`assertVisibleThread` 只接受 `source === 'cli'|'vscode'`。
- `agent-contract.mjs:193-208` `buildTaskPrompt`：两种 access 的提示词都含「**不要调用 MCP** 或发送外部消息」。
- `agent-provider-workbuddy.mjs:199-201`：`--tools ''`、`--strict-mcp-config`、`--mcp-config '{"mcpServers":{}}'`、`--setting-sources ''`。
- 本地 skills：`~/Library/Application Support/Tabbit/LocalAgent/skills/tabbit/`（SKILL.md + references/{recovery,advanced-operations}.md + agents/openai.yaml + playbooks/{amazon,goofish,bilibili,google,x-com,youtube,github,xiaohongshu,xiaoyuzhou}/，每个含 `webmcp.js`/`manifest.json`/`webmcp.md`）→ **本地 skill 带 WebMCP 脚本**，能让 agent 在页面里跑脚本化操作。

> ⚠️ 注意一处**互相矛盾**的现象（如实记录）：上面这些 JS 代码在**禁用** MCP，但二进制里的 Codex 配置模板**注入了一个 MCP**：`mcp_servers.tabbit_workspace={url=<tabbit>/mcp/workspace-dependencies, bearer_token_env_var="TABBIT_LOCAL_AGENT_LOOPBACK_TOKEN"}`。
> 推断（`推测`）：存在**两条并存的本地 Agent 实现路径**——新版原生（浏览器进程内 `codex_local_agent/*`，走 config.toml + loopback）与旧版 JS 运行时（`TabbitDance/runtime`，走 app-server stdio 且禁 MCP）。二者按版本/开关择一生效。这条矛盾值得后续单独验证。

### 4.3 对两个问题的意义

- 对 A：能让 Tabbit **驱动本机 CLI / 浏览器**，但不是「自定义工具定义」——你没法给 Tabbit 注册一个新工具名。
- 对 B：**不是通道**（除非把它当成「Tabbit 用我的 prompt 跑我的 CLI」的怪招，那是另一个产品思路）。

---

## 5. P3：浏览器侧工具集（browser-use，27 个工具）

### 5.1 事实

- `实测`：`/browser-use/test-tools` 是一个**活的调试页**（标题「测试 Tools」）：顶部 27 个 tab（AI Panel 17 / CDP 10）+ `Target ID: <hex>`，每个工具一个「执行」按钮：
  - **AI PANEL（17）**：click / move_mouse / drag_and_release / fill / fill_form / press_key / type_text / navigate_page / evaluate_script / get_pdf_data / scroll / scroll_to / select_option / wait / run_script / paste_artifact_to_focused_target / list_downloads
  - **CDP（10）**：take_snapshot / take_screenshot / upload_file / handle_dialog / wait_for / get_interactive_elements / new_page / close_page / select_page / list_pages
- `静态`：注册表在 `/tmp/tb/20022-…`（`es` 对象），每个工具有 `{name, description, parameters(zod), execute}`；`ed` 是 `programEnabled` 集合（19 个）；`eu()`=`Object.keys(es)`；`ep()` 只产出 UI 用的 `{name,icon,label}`。
- `静态`：`run_script.execute` 抛 `run_script must be dispatched by handleToolCallsMessage`（真正的派发入口不在这批 chunk 里）。
- `静态`：桥接层有通用消息总线（`tab_chat_ext_message_ack`、`BroadcastManager`、`postMessage`），但**没有任何「注册工具 / 上报工具定义」的握手**（`available_tools|tool_definitions|registerTool|list_tools|get_tools|"tools"` 在 /tmp/tb2 全无命中）。

### 5.2 结论

**浏览器工具是「客户端执行」的（这一点已证实），但工具清单是前端硬编码，没有扩展接口。** 所以：
- 不能给 Tabbit 加新的浏览器工具；
- 但这些工具的存在说明「客户端执行工具」这条机制在架构里是成立的——只是没对外开放注册。

---

## 6. P4：Prompt 模拟工具调用（反代降级方案）

### 6.1 原理

反代把 OpenAI `tools` 数组**序列化成文本指令**拼进 `content`（因为协议没有 system 角色，只能拼首条 user 消息），要求模型按约定格式（如 ```json {...}```）输出工具调用；反代解析文本 → 转成 OpenAI `tool_calls` 返回给客户端。

### 6.2 可行性依据（`静态`）

- `静态`：客户端**没有任何**从助手文本里抠工具调用的代码（`parseToolCall|extractTool|toolCallPattern|```json` 全无命中）；markdown 渲染是打包的 `react-markdown`/`remark`/`rehype-katex`（`tb/26598`、`tb/46265`、`tb/80618`）。
- `静态`：状态机 `streaming` 只累积文本；本地 agent 的 reducer 也是纯字符串拼接（`agent_message_delta` → `textByItemId[p] + t.delta`）→ **服务端不会改写/剥离你的文本**（至少客户端不剥）。
- `静态`：`isCensored` 只用于本地 agent 的审计驳回（`auditStatus==="rejected"` → 清空 messages、`metadatas.local_agent_audit_rejected`），不是对助手正文的通用过滤。
- → 文本可以原样拿到，解析可行。

### 6.3 风险

| 风险 | 说明 |
|---|---|
| 模型配合度未知 | 未实测「强制 JSON 输出」在多轮工具循环里的稳定性 |
| 无 system 角色 | 指令只能拼进 user 内容 → 注入风险 + 语义损失 |
| 多轮工具循环靠重放 | 历史在服务端 room 里，工具结果需作为新消息再发 → 会话膨胀、上下文污染 |
| 无 `finish_reason` | 只能给 `stop`，工具循环靠解析判定 |
| 体验差 | 与原生 function calling 相比可靠性低一级 |

工作量：**3–5 天**（含提示词工程与解析鲁棒性）。

---

## 7. P5（已排除）：请求体塞 `tools` / `functions`

三条独立静态证据（详见 `recon-tabbit.md` §8、§9）：

1. `input_payload` 是**穷举式对象字面量**，字段全集：`task_name`/`content`/`parent_message_id`/`selected_model`/`references`/`metadatas`/`page_info_list`/`is_mobile`/`agent_mode`/`entity`/`message_id`/`slash_skill_refs`/`slash_skill_ids`/`slash_skill_templates`/`skill_id`/`retry_parallel_message_id`/`parallel_group_id`/`trace_id`/`request_id`/`schedule_execution_id`/`moa` —— **无 `tools`/`functions`/`tool_choice`/`function_call`**，也**没有 `messages` 数组**。
2. `content` 是纯字符串；`MessageType = user/assistant/tool/login/offline`，**没有 system 角色**。
3. 工具事件（`tool_started`/`tool_finished`）+ 客户端回填命令 `agent_tool_result`（payload 校验**强制 `tool_call_name === "e2b_bash"`**）说明工具是服务端固定集。

**排除理由**：不是实现难度问题，是协议层不存在该字段。

---

## 8. 五个专项问题（逐条给结论）

### 8.1 MCP 归谁连？—— 云端，100%（`静态` 定论）

- 全库只出现一个 MCP 域名前缀：`/proxy/mcp`（服务端命名空间）。
- 无 MCP SDK/客户端实现：`modelcontextprotocol|StreamableHTTP|streamableHttp|mcp-sdk` **0 命中**；`https?://…mcp…` **0 命中**。
- → 浏览器侧不直连任何 MCP server，MCP 连接与工具调用全在 Tabbit 服务端。

### 8.2 输出后处理？—— 几乎为零（`静态`）

- 无 markdown 剥离、无 JSON 块处理、无工具调用抽取（见 §6.2 证据）。
- 文本累积是纯拼接；思考走独立字段（云端 `reasoning_content`；本地 agent 走 `item/reasoning/summaryTextDelta` → `summary`）。
- 唯一的「过滤」是本地 agent 审计驳回时的整条消息清空（`isCensored`）。

### 8.3 `agent_mode=true` 时工具怎么下发？—— 服务端固定集，客户端零参与（`静态`）

- `agent_mode` 只是布尔开关（`(0,a.V7)(mod) && !retryParallelMessageId && !parallelGroupId`），不携带任何工具清单。
- 客户端**没有**任何上报/协商工具定义的通道（§5.1 最后一行的 grep）。
- 与工具相关的客户端命令只有：`agent_tool_result`（e2b 输出回填）、`agent_e2b_mount_ack`、`follow_up_query`、`pause`、`confirm_plan`、`edit_plan`、`plan_query`。
- `agent_plan_*` 是「计划确认」UI 语义（`confirm_plan`/`edit_plan`/`plan_query` 三个上行命令可反推），`agent_plan_query_state_changed` = 计划确认状态变化。

### 8.4 除 MCP 外还有没有「传工具定义」的通道？—— 逐个过，全部否（`静态`）

| 通道 | 实态 | 能否塞工具定义 |
|---|---|---|
| `references`（11 种 type） | image / dom / chat-selected-text / web-selected-text / webpage-history-summary / document / webpage / bookmark / current-webpage / past-chat / folder-mount | ❌ 全是「引用数据」 |
| `metadatas` | `html_content` / `selected_text` / `generation_skills` / `image_generation_options` | ❌（`generation_skills` 在已下载 chunk 里无消费点，语义未知但显然不是工具） |
| `entity` | `{key: hash(url), extras:{type:"tab", url}}` | ❌ 页面身份 |
| `slash_skill_refs` | `[{resource_type, resource_id, version_id}]` ≤30，按 key 去重 | ⚠️ **唯一「按 ID 引用服务端资源」的通道**：理论上引用一个自定义 skill（见下）能扩上下文，但 skill 不是工具 |
| `skill_id` / `slash_skill_ids` / `slash_skill_templates` | 同上语义 | 同上 |
| `moa` / `trace_id` / `request_id` / `schedule_execution_id` | 埋点/定时任务 | ❌ |

**skill 机制补充（`静态`+`实测`）**：
- 类型枚举 `PROMPT=1 / SCRIPT=2 / NEWPROMPT=3 / RUNTIME=4`；display_type 映射 `script→SCRIPT`、`runtime_skill→RUNTIME`、`prompt→NEWPROMPT`；ownership ∈ `owned/installed/official`。
- 存在自建入口 `/skills/new`，列表 `GET /api/v1/skill-management/skills?scope=custom|installed|official`（实测：`scope` 是枚举，传别的 422），`slash-list` 需 `page_url` 参数（实测 422→200）。
- 已有 `/skills/{resourceType}/{resourceId}`、`/versions`、`/install`、`/copies`、`/publication/*`、`PATCH /api/v0/skills/{id}/enabled`。
- **缺口**：skill 的内容 schema（尤其 `script` / `runtime_skill` 里到底能放什么、能否带脚本/网络调用）没拿到——技能编辑器 page chunk 不在已下载集合里，且 CDN 上没有 sourcemap（`.js.map` 404）。

### 8.5 `supports_tools` 的真实含义？—— 模型能力位，与「能否传自定义 tools」无关（`静态` 定论）

- 它由服务端在 `GET /proxy/v1/model_config/models` 下发（recon §5.2 实测字段表）。
- 唯一消费点（`/tmp/tb/page-ae929272023e89d6.js` 模块 46746）：`m(e) = supports_images && !supports_tools`，`h(scene, models) = scene === "generate_image" ? models.filter(m) : models`；场景枚举 `[CHAT, AGENT]`。
- → 语义 = 「该模型能不能调（Tabbit 内置的）工具」；UI 只在图片生成场景用它筛模型。
- 旁证：BYOK 模型的归一化处**硬编码** `supports_tools: true`。二进制里同一概念叫 `supportsTools`，并配 `model_tools_unavailable` / `unsupported_tool` 错误码 → **该字段在 Local Agent 那条通路上是「按模型门禁工具能力」的开关**（这正好支持 §2 的推论）。

---

## 9. 已排除路径（避免以后重复踩）

| 路径 | 排除理由 | 等级 |
|---|---|---|
| 请求体塞 `tools`/`functions`/`tool_choice` | 字段全集穷举无此项，无 `messages` 数组 | 静态 |
| OpenAI `role: "system"` | 协议角色枚举里没有 system | 静态 |
| 客户端加载/执行 MCP 工具 | 无 MCP SDK、无直连、只有 `/proxy/mcp` | 静态 |
| 让 MCP 工具给外部客户端执行 | MCP 连接/执行都在云侧，客户端无执行权，也不下发工具定义 | 静态 |
| 通过 `agent_tool_result` 回灌任意工具结果 | payload 校验强制 `tool_call_name === "e2b_bash"`，且是终端预览行回填 | 静态 |
| 扩展浏览器工具集 | 前端硬编码注册表，无注册/上报接口 | 静态 + 实测 |
| 用本地 Agent 的 JS 运行时（`TabbitDance/runtime`）当模型网关 | 该运行时不含聊天协议（无 `input_payload`/`v3/chat/rooms`/`web.tabbit.ai` 字符串），只做浏览器任务调度 | 静态 |
| 用 `TabbitLocalModels/adapter.mjs` 当 Tabbit 模型网关 | 它只服务 BYOK/第三方 provider（内含 pi-ai 模型表 + provider 列表），`tabbit-local/TABBIT_LOCAL/loopback` **0 命中** | 静态 |
| 复用 MCP 推荐列表里的 OAuth 直连 | 那是 Tabbit 云的 OAuth 流程，客户端只负责打开 authorization_url | 静态 |
| 抓 CDN 上的 sourcemap 还原源码 | `.js.map` 与直接 chunk URL 均 404（chunk 只能按 build manifest 精确路径拿） | 实测 |

---

## 10. 剩余未知（按价值排序）

1. **loopback 网关能否被第三方客户端使用**（最值钱）：端口发现、令牌获取、是否只认自家 Codex、是否支持多连接、`/v1` 下具体有哪些路由。
2. **`/api/v1/local-agent-runtime/responses` 能否直接调用**：需要什么身份（Cookie？installation key 签名？`X-Tabbit-*` 头？）——若能，反代可完全绕开本机网关。
3. **MCP 工具是否真被模型调用**：需写操作实测（加 Context7 → agent 模式发消息 → 看 `tool_started`）。
4. **skill 内容 schema**：`script` / `runtime_skill` 能否携带脚本/网络调用；能否自定义并生效。
5. **`generation_skills` 的语义**（`metadatas` 里唯一没找到消费点的键）。
6. **两条本地 Agent 实现路径的取舍**（原生 `codex_local_agent` vs JS `TabbitDance/runtime`），以及为什么一个禁 MCP、一个注入 `tabbit_workspace` MCP。
7. **`tabLocalAgent.*` 扩展 API**（`chrome/browser/extensions/api/tab_local_agent/`，事件 `onTaskEvent`/`onRuntimeStateChanged`/`onServerRequest`/`onServerRequestResolved`/`onThreadSettingsUpdated`）：能否被开发者的扩展调用 → 可能是另一条「驱动本地 agent」的通道。
8. **精确 token 用量**：有 `tokenUsage`/`local_agent_token_usage` 标识符，结构未实测。

---

## 11. 给「反代插件」的明确判断

> **目标**：让 Claude Code / Codex 这类客户端的**工具**能在 Tabbit 的**模型**上跑。

**最可行路线（明确推荐）：借道 Local Agent loopback 的 Responses API，而不是重写 `web.tabbit.ai` 聊天协议。**

```mermaid
flowchart LR
  CC[Claude Code / Codex / DSH] -->|Responses API + tools| RP[反代插件]
  RP -->|localhost 反向代理| GW[Tabbit Local Agent Gateway<br/>127.0.0.1:port/v1]
  GW -->|HTTPS + Tabbit 令牌| CLOUD[web.tabbit.ai<br/>/api/v1/local-agent-runtime/responses]
  CLOUD --> M[Tabbit 订阅模型<br/>原生 function calling]
```

**为什么是它**：
1. 唯一**原生吃 `tools`** 的通道（二进制里有 `unsupported_tool`/`model_tools_unavailable`/`supportsTools`，且 Codex 的完整工具链就跑在上面）。
2. 协议是 OpenAI **Responses API**（`wire_api="responses"`、`/v1` 基址、SSE chunked）→ 反代几乎零翻译成本。
3. 鉴权只有一个 bearer（`TABBIT_LOCAL_AGENT_LOOPBACK_TOKEN`），不需要复刻 HMAC 签名、不需要 Server Action 建房。

**怎么做（分三步落地）**：
1. **发现层**：启动时探测 `lsof` 拿端口；`ps eww` 读 Codex 子进程 env 拿 token；失败则降级（见第 3 步）。
2. **代理层**：把客户端请求原样转发到 `127.0.0.1:<port>/v1/responses`，SSE 直通；多客户端用连接池 + 串行队列规避「单连接不可重叠」。
3. **降级层**（loopback 不可用时的兜底）：走 `web.tabbit.ai` 聊天协议（recon §11.2 已完整还原），工具调用用 §6 的 prompt 模拟方案，**明确声明「非原生 function calling」**。

**明确的天花板（要写进 README）**：
- loopback 是**内部实现**，非公开 API，版本升级可能失效；
- 若 token 无法自动获取（Keychain `native_unexportable` + SIP 限制），则只能人工粘贴 token，不能做全自动；
- 聊天协议路线**永远**拿不到原生工具调用 → 只能当纯对话模型 + 文本模拟。

**建议的最小验证顺序**（1 天内可判定生死）：
`启用 Local Agent → lsof 拿端口 → ps eww 拿 token → curl /v1/models → curl /v1/responses（带一个 tool）`。四步全过 → 这条路成立，反代工作量从「两周」降到「三天」。
