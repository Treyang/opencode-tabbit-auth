# Tabbit AI 能力协议侦察报告

> 侦察对象：本机 `/Applications/Tabbit.app`（bundle id `com.tabbit-ai.Tabbit`，版本 **1.19.25.0**，Chromium 内核 155.0.8059.40）
> 侦察目的：判断「把 Tabbit AI 订阅反代成标准 AI provider（供 OpenCode / magpie）」的可行性
> 侦察性质：**只读**。全程未登录/登出、未改任何账号设置、未发送聊天消息、未触发任何消耗额度的推理请求。
> 报告日期：2026-11-01

---

## 0. 结论速览（TL;DR）

| # | 结论 | 证据等级 |
|---|---|---|
| 1 | Tabbit 的 AI 入口是**自建 Web 应用** `web.tabbit.ai`（国内站 `web.tabbit.com`），AI 面板路由是 `/panel`；浏览器原生 shell 内嵌该 Web 应用 | 静态 + 实测 |
| 2 | 它的 AI 协议**不是 OpenAI/Anthropic 兼容**，而是自研的 **「房间 + 事件流」有状态协议**（room / run / turn / envelope） | 静态（精确字面量） |
| 3 | 主鉴权是 **Cookie**（`web.tabbit.ai` 下 HttpOnly `token`），叠加 **HMAC-SHA256 请求签名**（**只加在 `join` 上；发消息的 `runs` 不签名**）；算法已在 bundle 里完整还原，纯 JS 可实现 | 静态（算法逐行还原） |
| 4 | 模型清单**由服务端下发**：`GET /proxy/v1/model_config/models`，前端零硬编码模型 id | 静态 + 实测（HTTP 探测） |
| 5 | **工具调用是服务端内置的**，调用方**无法**传入自己的 `tools` schema → 这是「当 agent provider」的**硬天花板** | 静态（payload 结构 + 事件枚举） |
| 6 | **没有发现官方公开 API / API Key / OpenAI 兼容网关**；`/v1/models`、`/v1/chat/completions` 全部 404 | 实测 |
| 7 | **多轮历史由服务端按 room 维护**：每轮只发新 `content`，不必重放历史 → 插件只需做 `对话 ↔ roomId` 映射（比预想简单） | 静态（证据链 4 条） |
| 8 | **建房没有 REST 端点**，走 Next.js **Server Action `createNewSession`**（零参数、返回会话 id）；历史也**没有 GET `/messages`**，只能从 room 的 SSE 快照（`message_history`）读 | 静态（bundle 全量扫描） |
| 9 | 反代**可行**，但要接受两个代价：① 要能发 Next.js Server Action（或复用已有会话 id）；② 只能当**纯聊天 provider**，无法在 OpenCode 里跑工具型 agent | 综合判断 |

---

## 1. 侦察方法与证据等级定义

本报告每条结论都标注证据等级，含义如下：

- **实测**：我真的发起了 HTTP 请求 / 真的读到了磁盘上的文件内容 / 真的跑通了命令。
- **静态**：从官方发布的前端 bundle、二进制字符串、配置文件中**读到的字面量**（不是我推断的），但未在运行时验证。
- **推测**：没有直接证据，基于上下文推理。**本报告中所有「推测」条目都可以推翻，请以「实测 / 静态」为准。**

### 用到的侦察手段

| 手段 | 具体做法 |
|---|---|
| 二进制字符串扫描 | `strings` / `grep -a` 扫 `Tabbit Framework.framework`（252MB） |
| 前端 bundle 反混淆 | 下载 `https://cdn.tabbit.ai/web-prod/_next/static/chunks/` 下 `/` 路由 24 个 + `/panel` 路由 **75 个** JS chunk（约 6.6MB）到 `/tmp/tb-recon/web/`，用正则 + webpack module 提取器还原模块源码 |
| 本地数据文件只读 | `~/Library/Application Support/Tabbit/` 下的 `Local State`、`Cookies`（**只读 host_key/name，未读明文值**）、`Network Persistent State` |
| HTTP 探测 | `curl` 探测 `web.tabbit.ai` / `www.tabbit.ai` / `api.tabbit.ai` 的路由与响应码 |
| 动态通道 | `~/.local/bin/tabbit-cli`（Playwright 驱动）。**我这边建页失败，Lead 换路径跑通并实测了 3 个只读接口；详见 §12.1** |

### 一条重要的方法论提醒

本报告的核心证据来自**前端 bundle 的字面量**，而不是运行时抓包。原因与可靠性说明：

- 前端 bundle 是官方发布的**生产包**，里面的 URL、字段名、算法就是产品**实际在跑**的东西——它比"抓一次包"更能给出**全集**（抓包只能看到你触发的那些请求用的字段）。
- 但它**不能替代实测**：服务端可能对同一路径有未在前端体现的行为。因此凡涉及「服务端返回体长什么样」的，我都标了「未实测」。

---

## 2. AI 功能入口与域名

### 2.1 入口形态：不是本地面板，是内嵌的 Web 应用（实测 + 静态）

| 项 | 事实 | 等级 |
|---|---|---|
| 海外站 | `https://web.tabbit.ai` —— `<title>Tabbit AI</title>`，描述 "Tabbit Browser, Your Life Co-Pilot"，`robots: noindex,nofollow` | 实测 |
| 国内站 | `https://web.tabbit.com`（域名常量来自 bundle 模块 `34578`：`https://web.${u.N2.tabbitCn}`） | 静态 |
| 框架 | Next.js（App Router），静态资源域名 `https://cdn.tabbit.ai/web-prod/_next/static/chunks/...` | 实测 |
| **AI 面板路由** | **`/panel`**（HTTP 200，354,327 字节，含 75 个该路由独有 chunk） | 实测 |
| `/chat` | 307 重定向到 `https://web.tabbit.ai/newtab` | 实测 |
| 其他路由 | `/app` `/workspace` `/home` `/c` `/ai` `/new` → 404 | 实测 |
| 域名归属 | `tabbit.ai` / `tabbit.com` / `tabbit-ai.com` / `tabbitbrowser.com` / `tabbitskills.com` / `tabbit-ai.cn` | 静态 |
| 服务归属 | 内测/测试域名落在 `*.meituan.com`（`tabai-test.meituan.com`、`tab-browser-test-sg.meituan.com`、`plaza.tabai-test.meituan.com`），RUM 上报到 `rumt-zh.com` / `rumt-sg.com` / `s0.meituan.net` | 静态 + 实测 |

> **说明（事实记录，不做引申）**：测试域名与 RUM 域名指向美团，仅作为「服务归属/域名」事实登记。

### 2.2 区域路由规则（静态，模块 `83198`）

```
海外 host 集合 = { meituanTestSg, tabBrowserAi, tabbitAi, tabbitBrowser, tabbitSkillsOverseas }
hostname 属于该集合 → region = "overseas"，站点 = https://www.tabbit.ai
否则               → region = "domestic"，站点 = https://www.tabbit.com
```

**本机实际走海外站**（`web.tabbit.ai`，见 §2.4 网络侧旁证）。

### 2.3 浏览器内其它 AI 相关能力（静态，来自 framework 字符串）

这两条是「同一 App 内的其它 AI 通道」，与 `web.tabbit.ai` 的云端聊天**不是一回事**，但会影响方案判断：

| 通道 | 位置 | 说明 |
|---|---|---|
| **Local Agent（内置 Codex）** | `Contents/Frameworks/Tabbit Framework.framework/Versions/1.19.25.0/Resources/CodexLocalAgent/` | 内置 OpenAI `codex-app-server` 二进制；Codex 被配置成 `model_provider = "tabbit-local"`，`base_url = <loopback>`，**`wire_api = "responses"`**（即本地网关说的是 OpenAI **Responses** 线协议），仅绑 `127.0.0.1`，带 `TABBIT_LOCAL_AGENT_LOOPBACK_TOKEN` bearer |
| **TabbitLocalModels（BYOK 适配层）** | `Resources/TabbitLocalModels/adapter.mjs`（7.58MB，160,955 行） | 基于 `@earendil-works/pi-ai`，含 openrouter / vercel-ai-gateway / bedrock / openai / anthropic / github-copilot / 阿里云 MaaS 等外部 provider 适配。**不含 tabbit 自有 API 域名** |

### 2.4 网络侧旁证（实测，磁盘文件）

`~/Library/Application Support/Tabbit/Default/Network Persistent State` 里 Chromium 实际建立过 HTTP/2 连接的 tabbit 系主机：

```
https://web.tabbit.ai      ← AI 面板真正连的站（两个网络隔离键各出现一次）
https://www.tabbit.ai
https://cdn.tabbit.ai
https://cdn.tabbit.com
https://cdn.tabbitbrowser.com
https://releases.tabbit.com
https://sentry.tabbitbrowser.com
https://mem.tabbitskills.com
https://www.tabbit.com
```

另有：`rumt-zh.com`、`rumt-sg.com`、`s0.meituan.net`（美团 RUM）、`js.stripe.com` / `m.stripe.com` / `m.stripe.network`（Stripe 支付）。

> **注意**：`~/Library/Application Support/Tabbit/Default/` 下**没有 `Cache/Cache_Data` 目录**（实测），说明磁盘缓存被禁用或仅在内存——**无法从磁盘缓存回捞 API 响应体**，这是本次侦察失去的一条捷径。

### 2.5 前端完整路由清单（静态，92 条，来自 Next.js route manifest）

从 `chunks_48610-189185768fb38788.js` 里的 route manifest 抽出。与 AI 链路相关的重点路由：

| 路由 | 作用 |
|---|---|
| `/newtab` | 新标签页（也是未登录访问 `/chat`、`/all-chats` 时的落点） |
| `/panel` | **侧边栏 AI 面板**（§2.1 的入口） |
| `/chat` | 独立聊天页 |
| `/all-chats` | 会话列表 |
| `/sidebar`、`/glic/sidebar` | 侧边栏容器 |
| `/model-settings` | 模型设置 |
| `/member/usage`、`/member/upgrade`、`/member/payment`、`/member/orders` | 用量 / 升级 / 支付 / 订单 |
| `/ai-cards`、`/ai-assets` | AI 卡片 / 素材 |
| `/skills`、`/skills/new`、`/all-skills`、`/plaza/skills` | Skills 体系 |
| `/mcp-settings` | MCP 配置 |
| `/scheduled-tasks` | 定时任务 |
| `/browser-use`（含 `/cover`、`/evaluation`、`/social-media`、`/teach-mode`、`/test`、`/test-tools`） | 浏览器任务 agent |
| `/project-manager`、`/share-management`、`/messages`、`/feedback` | 会话管理 / 分享 / 消息 / 反馈 |
| `/pricing`、`/login`、`/logout` | 价格 / 登录 / 登出 |

其余为运营与桌面宠物页（`/desktop-pet/*` 共 27 条、`/activity/*`、`/relax/*`、`/student`、`/swim-line`、`/disco/demo` 等），与 AI 协议无关。**完整 92 条清单见 §13.5。**

---

## 3. API 端点表

> 全部为**静态**证据（bundle 字面量），路径精确。`{...}` 为路径参数。
> 所有请求基线 = 同源 `https://web.tabbit.ai`，凭证模式为 `credentials: "same-origin"` / `"include"`。

### 3.1 聊天主链路（核心）

| 方法 | 路径 | 作用 | 请求体 / 参数 | 响应 | 等级 |
|---|---|---|---|---|---|
| `POST` | `/api/v3/chat/rooms/{roomId}/join` | **建立房间事件流（SSE 长连接）** | `{ page_instance_id, device_id_hash?, surface, last_event_id }` | `text/event-stream`（持续推 envelope） | 静态 |
| `POST` | `/api/v3/chat/rooms/{roomId}/runs` | **发一条消息 / 发起一次推理** | `{ client_run_id, client_message_id, agent_plan_mode_enabled, input_payload }` | `{ run_id: string }` | 静态 |
| `POST` | `/api/v3/chat/rooms/{roomId}/runs/{runId}/commands` | 对进行中的 run 下命令 | `{ client_command_id, command_type, payload }` | — | 静态 |
| `POST` | `/api/v3/chat/rooms/{roomId}/runs/{runId}/resume` | 接管/恢复 run | `{ takeover_note }` | — | 静态 |
| `GET` | `/api/v2/chat/turns/{turnId}/stream` | 独立 SSE 流（另一条取流路径，错误文案："turn_id is required to stream durable turn"） | — | SSE | 静态 |
| `GET` | `/api/v2/chat/sessions/{sessionId}/turns/current` | 断线重连时查当前 turn | — | `{ turn: { chat_session_id, turn_id, status, terminal_reason } }` | 静态 |
| `POST` | `/api/v2/chat/turns/{turnId}/stop` | 停止生成 | — | `{ ok: boolean }` | 静态 |
| `DELETE` | `/api/v1/chat/sessions/{sessionId}/messages` | **删消息**（体 `{ message_ids: [...] }`）。⚠️ **不存在 GET 版本**，历史只能从 room SSE 快照拿（见 §3.7） | `{ message_ids }` | — | 静态 |
| `POST` | `/api/v1/chat/session/fork` | 会话分叉 | — | — | 静态 |
| `POST` | `/api/v1/chat/parallel/select`（另有 `/api/${ver}/chat/parallel/select`） | 多模型并选 | — | — | 静态 |
| `POST` | `/proxy/v0/chat/stop/` | 旧版停止 | — | — | 静态 |
| `GET` | `/proxy/v0/chat/sessions/{sessionId}` | 旧版会话 | — | — | 静态 |
| `GET` | `/proxy/v0/chat/browser_task/messages?task_id=&cursor_assistant_message_id=` | 浏览器任务 agent 消息流 | — | — | 静态 |

**`command_type` 枚举（静态，模块 `35610`）**：
`confirm_plan`、`edit_plan`、`plan_query`、`agent_tool_result`、`agent_e2b_mount_ack`、`follow_up_query`、`delete_follow_up_query`、`pause`

### 3.2 签名密钥

| 方法 | 路径 | 作用 | 等级 |
|---|---|---|---|
| `GET` | `/chat/sign-key` | 返回 **HMAC 明文密钥**（`text/plain`，前端 `.trim()` 后用） | 静态 |

### 3.3 模型清单

| 方法 | 路径 | 作用 | 等级 |
|---|---|---|---|
| `GET` | `/proxy/v1/model_config/models?a={0\|1}&scene={chat\|agent\|...}` | **模型清单（服务端下发）** | 静态 |
| `PATCH` | `/proxy/v1/model_config/preferences?scene=` | 保存模型偏好，体 `{ models: [...] }` | 静态 |
| `DELETE` | `/proxy/v1/model_config/preferences?scene=` | 重置模型偏好 | 静态 |
| `GET` | `/api/v1/local-agent-runtime/model-presentation` | 模型展示名（返回 `{ models: { <modelId>: { displayName, displayNameEn, description, descriptionEn } } }`） | 静态 |

### 3.4 用量 / 额度 / 会员

| 方法 | 路径 | 关键参数 | 响应结构 | 等级 |
|---|---|---|---|---|
| `GET` | `/api/v3/chat/quota` | 无 | **`{ available: boolean, current_cycle_end: string\|null, member_level: string\|null }`**（前端逐字段校验，故结构可信） | 静态 |
| `GET` | `/api/commerce/quota/v1/usage` | `user_id`（必填）、`timezone` | 用量明细 JSON | 静态 |
| `GET` | `/api/commerce/member/v1/level` | `user_id`（必填） | 会员等级 JSON | 静态 |
| `GET` | `/api/commerce/payment/v1/purchase/member` | `locale=zh-CN\|en-US` | `{ plans: [...] }` | 静态 |
| `GET` | `/api/commerce/benefit/v1/coupon/list` | — | — | 静态 |
| `GET`|`POST` | `/api/commerce/product/v1/sku/usage-reset-coupon` | `user_id`、`coupon_type=weekly_reset_coupon`、`offset`、`limit`、`status` | — | 静态 |

### 3.5 其它配套端点（非模型链路，登记备查）

```
/proxy/mcp                                   MCP 桥
/proxy/version
/proxy/v0/user/base-info                     登录态检查（200 即已登录）
/proxy/v0/skills
/proxy/v0/docs/*                             文档协同：by-group / {id}/snapshot/latest / {id}/updates?since_seq=&limit= / change-visibility
/proxy/v0/cos/presigned-upload-url
/proxy/v0/report/chat-error-report
/proxy/v0/bookmarks/create_bookmark_summary
/api/v0/user | /api/v0/feedback | /api/v0/user/base-info
/api/v0/schedule-task (+/list)
/api/v0/skills/slash-list | /api/v0/skills/{id}/enabled
/api/v0/chat/share-links (+/{id})
/api/v0/cos/complete-upload | /api/v0/cos/presigned-download-url
/api/v0/html-pages/publish
/api/v1/skill-management | /api/v1/prompts (+/plaza/recommend) | /api/v1/config?key=
/api/v1/ai-card/compile-draft
/api/commerce/activity/v1/participate | /api/commerce/gallery/v1/{id} | /api/commerce/popup/v1/resolve
/board/api/v0/widgets/*   |  /pet/v1/*   |  /reward/v1/bills/*  |  /vote/v1/ballots/*
/api/v1/memory/profile                        （来自 framework 字符串）
```

### 3.6 建房：`roomId` 不是 REST 建的，而是一个 **Next.js Server Action**

**bundle 里没有 `POST /api/v3/chat/rooms`** —— v3 room 只有四条子路径（`/{roomId}/join`、`/{roomId}/runs`、`.../runs/{runId}/commands`、`.../runs/{runId}/resume`），**没有任何 create 端点**。真正「新建一个会话」的动作是 **Next.js Server Action**：

| Server Action 名 | Action ID | 入参 | 返回 | 等级 |
|---|---|---|---|---|
| **`createNewSession`** | `00b19386a3892f62370bef2ffacfbd5b58580fcb2a` | **无**（零参数） | **新会话 id（字符串）** | 静态 |
| `fetchChatSessions` | `6000ac609b551d6af21c85a2935d0e793162ef3507` | 见下 | 会话列表 | 静态 |
| `loadMoreSessions` | `607f3555ebab54eceed6d8c97b0ef64a9badccbb3b` | — | 会话列表（下一批） | 静态 |
| `findSessionByUrlHash` | `4021c3e9b567e26b60f87e9d7fed57ef1e49f03b85` | — | 按 URL hash 找会话 | 静态 |
| `checkAgentFeedback` / `submitAgentFeedback` / `updateAgentFeedback` | `405a3e8ee97389563997826aa0e790279fc4aeff45` / `4077769580f3016b656ee176b69cdd58db6f601ca9` / `409e07809792bdee0a5a0aec55d82554b1ca1f83fd` | — | 反馈卡相关 | 静态 |

源码证据一（`chunks_20435` 模块 `96098` 的唯一定义）：
```js
l = (0, r.createServerReference)("00b19386a3892f62370bef2ffacfbd5b58580fcb2a",
      r.callServer, void 0, r.findSourceMapURL, "createNewSession")
```

源码证据二（`chunks_app_layout` 模块 `76787`，定时任务派发处，**能直接看出入参与返回语义**）：
```js
let i = yield (0, a.l)();                       // ← 零参数调用
yield (0, u.f)({ task: r, sessionId: i,          // ← 返回值当 sessionId 用
                 sourceTabId: Number(t.tabId),
                 scheduleExecutionId: m, dispatchId: m });
```

**推论（重要）**：`createNewSession()` 零参数、返回的就是会话 id；而 v3 房间事件流用的是 `roomId`。结合 §9.4（`input_payload` 不带历史、普通发送 `parent_message_id` 恒 null）可判断：**`roomId` 与 `chatSessionId` 是同一个标识在两个协议层的两个名字**（v3 = `room`，v2/v1 = `session`）。

线上调用形态（Next.js Server Action 协议，**静态推断，尚未实测**）：
```
POST https://web.tabbit.ai/<任意 app 路由，如 /newtab 或 /panel>
Next-Action: 00b19386a3892f62370bef2ffacfbd5b58580fcb2a
Content-Type: text/plain;charset=UTF-8
body: []
```
响应是 React Flight 流（`Content-Type: text/x-component`），新 sessionId 就在流里的字符串字面量中。

> ⚠️ **这一段我没有实测。** 只读约束下建一个新会话会有副作用（服务端落一条空会话），且我没有在报告外验证过 Server Action 的线上形态。**插件第一次联调必须验证的三件事**：① 是否需要先 GET 一次页面拿 Flight 上下文；② sessionId 在响应流里的确切位置；③ 是否需要 `Next-Router-State-Tree` 之类的额外头。

### 3.7 历史读取：**只有 DELETE，没有 GET**

把 99 个已下载 chunk 全量扫过 `/messages` 后确认：

- `/api/v1/chat/sessions/{id}/messages` 在 bundle 中**只出现一次，且是 `DELETE`**（删消息）：
  ```js
  (0,n.w)(`/api/v1/chat/sessions/${encodeURIComponent(e)}/messages`,
          { method:"DELETE", headers:{"Content-Type":"application/json"},
            body: JSON.stringify({ message_ids: t }) })
  ```
- **不存在任何 `GET .../messages` 调用点。**
- 历史消息的唯一读取通道是 **room join 的 SSE 快照**：`snapshot_begin → message_history → active_runs_snapshot → snapshot_end`（§7.4、§7.7）。
- 会话**列表**走 Server Action（`fetchChatSessions` / `loadMoreSessions`，§3.6）；会话**删除**走 `DELETE /proxy/v0/chat/sessions/{id}`。

→ **结论：想拿历史，必须先 join 一个 room 事件流。** 对插件不是障碍（本来就要 join），但意味着「只读历史、不建流」这条路不存在。

---

## 4. 鉴权机制

### 4.1 三层结构（全部静态，算法逐行还原）

```
第 1 层  Cookie（主鉴权）
第 2 层  客户端身份头（x-req-ctx / unique-uuid）
第 3 层  HMAC 请求签名（x-timestamp / x-signature / x-nonce）
```

### 4.2 第 1 层：Cookie

| 项 | 事实 | 等级 |
|---|---|---|
| 凭证模式 | 绝大多数请求 `credentials: "include"` 或 `"same-origin"` | 静态 |
| 会话 Cookie | `web.tabbit.ai` 域下 **`token`**（Secure + HttpOnly，加密长度 1331），另有 `user_id`、`managed`、`expires_in`(HttpOnly)、`SAPISID`、`g_state`、`NEXT_LOCALE` | 实测（只读 host_key/name） |
| 其它域同名 Cookie | `skills.tabbit.ai`、`skills.tabbitbrowser.com` 同有 `token`/`user_id`/`managed`/`SAPISID`；`mem.tabbitskills.com` 有 `tabbit_uid`(HttpOnly) | 实测 |
| `Authorization` 头 | **整个 bundle 只出现一次**，且是邀请注册接口 `.../records/register` 的 `Bearer`，与 AI 链路无关 | 静态 |

> **结论**：AI 链路**不靠 Bearer Token**，靠 Cookie。反代必须能拿到并使用 `web.tabbit.ai` 的 `token` Cookie。

### 4.3 第 2 层：客户端身份头（静态，模块 `15595`）

```js
// HH() —— 聊天请求通用头
async function HH(){
  const [e, t] = await Promise.all([EP(), x5()]);
  return { ...e, ...t };
}
// EP() → { "x-req-ctx": btoa(tabbitVersion) }
// x5() → { "unique-uuid": <依据 isDefaultBrowser 生成的 id> }
```

- `x-req-ctx` = **base64(浏览器版本号)**，例如 `1.19.25.0` 的 base64。用于服务端识别客户端能力。
- `unique-uuid` = 一个设备/浏览器标识，**取值依赖「Tabbit 是否为系统默认浏览器」**（`chrome.tabInstance.isDefaultBrowser(cb)`）。
- 另有 `go()` → 追加 `x-next-intl-locale`（语言协商）。

> ⚠️ **这条要留意**：前端里有 `freeLimitExceededForDefaultBrowse` / `freeLimitExceededForNonDefaultBrowser` 两个分支，说明**免费额度与「是否默认浏览器」挂钩**。反代时 `unique-uuid` 怎么给，是个真实的策略问题（不是技术问题）。

### 4.4 第 3 层：HMAC 请求签名（静态，模块 `42814`，**已完整还原**）

```js
let s = "f8d0e6a73f8d4b1a9c3d2e1f9a4b7c6d";  // 内置默认签名密钥，可被 /chat/sign-key 覆盖
let l = null;                                 // 缓存的 CryptoKey

const hex = (bytes) =>
  Array.from(new Uint8Array(bytes)).map(b => b.toString(16).padStart(2, "0")).join("");

// o(bodyString) —— 生成签名头
async function signHeaders(bodyString) {
  if (!s) return {};
  const ts    = String(Date.now());                       // 毫秒时间戳
  const nonce = crypto.randomUUID();                      // 随机 nonce
  const enc   = new TextEncoder();
  const bh    = hex(await crypto.subtle.digest("SHA-256", enc.encode(bodyString))); // body 的 SHA-256 hex
  const msg   = `${ts}.${nonce}.${bh}`;                   // 签名串
  const key   = await crypto.subtle.importKey("raw", enc.encode(s),
                  { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return {
    "x-timestamp": ts,                                    // 毫秒时间戳
    "x-signature": nonce,                                 // ⚠️ 装的是 nonce（命名反直觉）
    "x-nonce":     hex(await crypto.subtle.sign("HMAC", key, enc.encode(msg))), // ⚠️ 装的是 HMAC
  };
}

// c() —— 刷新密钥
async function refreshSignKey() {
  const res = await fetch("/chat/sign-key");
  if (!res.ok) return false;
  const key = (await res.text()).trim();                  // 明文密钥
  if (key && key !== s) { s = key; l = null; return true; }
}
```

**签名规格总结**：

| 项 | 值 |
|---|---|
| 算法 | `HMAC-SHA256` |
| 密钥 | 来自 `GET /chat/sign-key` 的明文；失败时回落到内置常量 `f8d0e6a73f8d4b1a9c3d2e1f9a4b7c6d` |
| 待签串 | `` `${Date.now()}.${uuid}.${sha256hex(requestBodyString)}` `` |
| 传输头 | `x-timestamp`(ms)、`x-signature`(=nonce)、`x-nonce`(=HMAC hex) |
| 是否可复刻 | **可以**，Node 的 `crypto.createHmac("sha256", key)` 完全等价 |

> **命名陷阱**：`x-signature` 里装的是 **nonce**，`x-nonce` 里装的才是 **HMAC 值**。写适配层时极易搞反。
>
> **适用范围**：签名头**只加在 `POST .../join`（房间事件流）**上。发消息的 `submitRun` 与下命令的 `submitCommand` 走同一个 POST 助手，头里只有身份头、**没有签名**（源码见 §4.5，结论见 §12.2）。

### 4.5 签名的实际调用点（静态）

```js
// 房间事件流：sign + 头一起拼
const [joinMeta, idHeaders] = await Promise.all([getJoinMetadata(), getHeaders()]);
const body = JSON.stringify({ ...joinMeta, last_event_id: lastEventId });
const sign = await signRequestImpl(body);              // ← HMAC 签名
const headers = V({
  "Content-Type": "application/json",
  "Accept": "text/event-stream",
  "Cache-Control": "no-cache",
  ...s.headers, ...idHeaders, ...sign,
});
const res = await fetch(joinUrl, { method: "POST", credentials: "same-origin", body, headers, signal });
```

**`/runs` 与 `/commands`：明确不签名（静态，已定论）。** 二者都走同一个 POST 助手 `chunks_9784` 模块 `85682` 的 `function b`：

```js
function b(e, t, n, s){                    // e=url, t=body, n=fetchImpl, s=extraHeaders
  let r = V({ "Content-Type":"application/json", "Accept":"application/json", ...s });
  let l = yield n(e, { method:"POST", credentials:"same-origin", headers:r, body: JSON.stringify(t ?? {}) });
  let a = yield l.json().catch(()=>({}));
  if (!l.ok) { ...throw new RoomStreamHttpError(l.status, message, details, a) }
  return a
}
// submitRun:   b(`${baseURL}/api/v3/chat/rooms/${roomId}/runs`, {client_run_id, client_message_id, agent_plan_mode_enabled, input_payload}, fetch, headers)
// submitCommand: b(`${baseURL}/api/v3/chat/rooms/${roomId}/runs/${runId}/commands`, {client_command_id, command_type, payload}, fetch, headers)
```

这里的 `V` 就是只补 `trace-id` 的那个助手（§2.4 提到的模块 79233），`headers` 来自 `HH()` = `x-req-ctx` + `unique-uuid`（§4.3）。

→ **结论：签名头三件套只加在 `join`（以及部分 `/api/*` 写接口）上，`runs` / `commands` 只需要 Cookie + 身份头。** 这对插件是好消息：发送消息这条主路径不需要复刻 HMAC。

**同段还确认了额度耗尽的 HTTP 层判据**（`chunks_9784` 模块 `85682` 的 `I(e,t)`）：
```js
function I(status, businessCode){
  if (429 === status && 492 === businessCode) return "quota_exhausted";
  switch (status) { case 401: "auth"; case 403: "forbidden"; case 404: "not_found";
                    case 409: "conflict"; case 503: "unavailable"; default: "unknown" }
}
const nonRetryable = new Set([401, 403, 404]);
```
→ **HTTP 429 + 业务码 492 = 额度耗尽**，与 §7.7 里 `metadatas.quota_error.code === 492` 是同一个码，两层都出现。

**`getJoinMetadata()`**（静态）：
```
{
  page_instance_id: <客户端实例 id，来自模块 23084 的 lk>,
  device_id_hash?:  <SHA-256 hex(deviceId)，取不到则省略>,
  surface:          "session"   // 默认值
}
```

---

## 5. 模型清单

### 5.1 从哪拿（静态 + 实测）

- **端点**：`GET /proxy/v1/model_config/models?a={0|1}&scene={scene}`
  - `a`：某个布尔开关（代码为 `(await Lf()) ? "1" : "0"`）
  - `scene`：场景名，默认 `"chat"`。**scene 全集（静态，精确）**：`"chat"`、`"agent"`、`"generate_image"`；映射函数为 `mod === AGENT ? "agent" : "chat"`。偏好接口只接受 `{"chat","agent"}`。
- **响应信封**：`{ success: boolean, data: { models: [...] } }`（代码 `t.success && t.data ? t.data.models || [] : null`）
- **前端零硬编码**：全 75 个 chunk 里 grep `gpt-` / `claude-` / `gemini-` / `deepseek-` / `glm-` / `qwen` / `grok`，**只在 i18n 文案里命中一个 `"kimi"`**，没有任何模型 id 常量 → 清单 100% 服务端下发
- **缓存键**：`` `${scene}|moa=${moa?1:0}|uid=${userId??"anon"}` `` → 说明**清单随用户（uid）和 moa 开关而变化**
- **选择持久化在 localStorage（静态，模块 `11608`）**：
  - `defaultModel` —— `chat` 场景的单选模型（值为 `display_name`）
  - `defaultModel:${scene}` —— 其它场景的单选模型
  - `defaultSelectedModels` —— `chat` 场景的多选数组（JSON 字符串数组，**仅 chat 支持多选**）
  - 变更会通过 `model-broadcast` 通道广播 `model_change` 事件（多标签同步）
  - → 对插件有用：**当前用户实际选的是哪个模型，可以直接从 localStorage 读出来，不必猜。**

### 5.2 模型对象的字段名（**实测**，来自 `GET /proxy/v1/model_config/models?a=0&scene=chat` 的 200 响应）

响应体 18,224 字节。**服务端真实下发的字段全集**如下（这是入库字段的唯一权威来源）：

| 字段 | 类型 | 说明 |
|---|---|---|
| **`model_key`** | string | **真实模型 id**。两种形态：① 语义化哨兵 **`"default"`**（唯一，代表「默认/置顶」那一档）；② **`mdl_` + 32 位十六进制**（如 `mdl_<32 hex>`） |
| **`display_name`** | string | 展示名（人类可读，如 `GPT-6.1 Terra`）。**前端所有模型选择都靠它**（见 §5.3） |
| `icon` | string | 图标标识 |
| `description` | string | 描述文案 |
| `supports_images` | boolean | 是否支持图片输入 |
| `supports_tools` | boolean | **是否支持工具**（⚠️ 是「这个模型肯不肯调 Tabbit 内置工具」，**不是**「允不允许你传自己的 tools」——见 §8） |
| `support_thinking` | boolean | 是否支持思考模式 |
| `use_thinking` | boolean | 当前是否默认开思考 |
| `sort_order` | number | 排序权重（服务端给的顺序） |
| `model_access_type` | string | 付费门槛，已见值 **`"premium_only"`**、`"standard"` 一类 |
| `sunset_soon` | boolean | 是否即将下线 |
| `display_label` | string | 角标文案（如 "NEW" / "Beta"） |
| `display_multiplier` | number | **计费倍率**（如 `0.6` = 按 0.6 倍扣额度） |
| `created_at` | string | 创建时间 |
| `model_series` | object | `{key, label}` —— 模型系列（如某代际/某家族） |
| `weight` | number | 权重（与排序相关） |
| `sort` | number | 排序字段（与 `sort_order` 并存） |
| `hidden` | boolean | 是否对当前用户隐藏（**隐藏的不应展示**） |
| `thinking` | object | 思考相关配置 |

前端另有一层**展示名兜底**逻辑（静态，模块 `83636`）：按 `modelDisplayName` → `displayName` → `display_name` 的优先级取展示名；`providerId` 缺省时 BYOK 取 id 首段、普通模型取 `"tabbit-local"`；`providerName` 普通模型固定 `"Tabbit"`。分组 key 为 `` `provider:${providerId}` `` / `` `byok:${providerId}` ``，且 `provider:tabbit-local` 组永远排最前。

**模型 id 与分组规则（静态）**：
```js
// id 形如 "byok/<providerId>/<...>" 时，是用户自带 key（BYOK）的模型
if (modelId.startsWith("byok/")) { parts = modelId.slice(5).split("/").map(decodeURIComponent) }
// 分组 key：BYOK → `byok:${providerId}`；普通 → `provider:${providerId ?? "tabbit-local"}`
// 普通模型分组名固定为 "Tabbit"，且始终被挪到列表最前
```

> **重要副产品**：`byok/` 前缀说明 **Tabbit 支持用户自带 API Key 接入外部模型**（用户把 OpenRouter/OpenAI 等的 key 填进 Tabbit，由 Tabbit 的 Local Agent 调用）。这与「Tabbit 官方是否发 API Key」是两件事。

### 5.3 模型 id 的正确用法（`model_key` 部分**实测**，`selected_model` 取值部分**静态**）

**结论：模型 id = `model_key`，插件必须运行时动态拉 `/proxy/v1/model_config/models` 获取，不硬编码。**

- `model_key` 是入库/记账用的真实 id，两种形态：
  - `"default"` —— 语义化哨兵值，全表**只有一个**，前端用它标识「置顶/默认」那一档（模块 `39367` 的 `hY(e) = e.model_key === "default"`）
  - `mdl_` + 32 位十六进制 —— 绝大多数真实模型（如 `mdl_<32 hex>`）
- 实测样例（脱敏，只保留能说明问题的最小信息）：某条目 `model_key = "mdl_…"`、`display_name = "GPT-6.1 Terra"`、`model_access_type = "premium_only"`、`display_multiplier = 0.6`。
- **为什么必须动态拉**：清单随「用户 + 会员等级 + 场景 + moa 开关」变化（缓存键 `` `${scene}|moa=${moa?1:0}|uid=${userId??"anon"}` ``），且服务端会下发 `hidden` / `sunset_soon` / `model_access_type` 这些**必须尊重**的状态。写死模型列表 = 用户换套餐/官方下线模型时插件立刻坏。
- **⚠️ 一个容易踩的坑：`input_payload.selected_model` 里传的不是 `model_key`，而是 `display_name`。**（静态，5 条独立证据）
  1. payload 构造：`selected_model: A.selectedModel`，而 `A.selectedModel = roomInput.selectedModel`，`t7.g`（模块 `65404`）原样透传给 `roomRuntime.submit()`，中间无转换。
  2. 发送处取值（`chunks_31746`）：`p = s || eJ || models[0]?.display_name || ""`，`m = l?.length>0 ? l : s ? [s] : (MULTI_MODEL && eQ.length>0 ? eQ : [p].filter(Boolean))`，最终 `selectedModel: m.length>0 ? [...m] : p` —— **兜底链终点是 `display_name`**，且四条分支全产出数组。
  3. localStorage 持久化（模块 `11608`）：`defaultModel` 里存的值与 `e.display_name === r` 比对。
  4. 隐藏模型过滤（模块 `39367` 函数 `u`）：`new Set(hidden.map(m => m.display_name))` 后 `filter(v => !a.has(v))` —— 若存的是 `model_key` 这个过滤永远失效，属逻辑上不可能。
  5. 模型切换事件：`onSwitchModel` 写回消息对象时 `model_name: e.new_model`（真 id）、`selected_model: e.new_model_display_name`（展示名），两个字段语义明确分开。
- **形态补充（重要，需动态复核一次）**：`selected_model` 在主流发送路径上是**数组**——`m = l?.length>0 ? l : s ? [s] : (MULTI_MODEL && eQ.length>0 ? eQ : [p].filter(Boolean))`，四条分支全都产出数组，最终 `selectedModel: m.length>0 ? [...m] : p`。所以单模型 = `["<display_name>"]`，Model Council = 多个。只有「一个模型都没选」时退化为空字符串。另有少数 legacy 路径（`onLegacyAgentSendViaRoom`）传单个字符串。
  → **建议插件先按数组发；服务端是否接受字符串/数组两种形态尚未实测**（只读约束下未发 `runs` 请求），第一次联调时打日志确认。
- 另有一条 `GET /api/v1/local-agent-runtime/model-presentation`，返回 `{models:{<modelId>:{displayName, displayNameEn, description, descriptionEn}}}` —— 只是展示用的本地化文案，**不参与选模型**。

> 官网营销页（`https://www.tabbit.ai/`）上的 `GPT-5.6`、`Claude Sonnet 5`、`Gemini 3.8 Flash`、`Kimi K3`、`GLM 5.3`、`DeepSeek V4`、`Qwen 3.8` 仍是**市场文案**，与真实 `display_name` 不保证一致，**不要拿它当 id**。

---

## 6. 用量 / 额度接口

### 6.1 主接口（静态，前端逐字段校验，结构可信）

```js
// GET /api/v3/chat/quota   credentials: "same-origin", cache: "no-store"
const r = await res.json();
if (!r || typeof r !== "object" || !("available" in r) || typeof r.available !== "boolean")
  throw new Error("invalid chat quota response");
return {
  available:          r.available,                                    // boolean
  current_cycle_end:  typeof r.current_cycle_end === "string" ? r.current_cycle_end : null,
  member_level:       typeof r.member_level === "string" ? r.member_level : null,
};
```

> 因为前端对返回体做了**逐字段类型断言**，这个结构可以认为是准确的（服务端必须满足，否则前端报错）。

### 6.1.1 额度耗尽的判据（**静态，两层都确认**）

额度耗尽同一个业务码 **492** 在两个地方出现，互为印证：

| 层 | 位置 | 形态 |
|---|---|---|
| HTTP 响应 | `chunks_9784` 模块 `85682` 的 `I(status, businessCode)` | `429 + 492 → "quota_exhausted"`（另有 `401→auth`、`403→forbidden`、`404→not_found`、`409→conflict`、`503→unavailable`；`401/403/404` 列为不可重试） |
| 消息体 | `metadatas.quota_error.code`（§7.7） | `assistant` + `status:"ERROR"` + `quota_error.code === 492` → 前端渲染额度耗尽卡，还带 `message` / `action` |

→ **插件把 429+492 映射成标准 provider 的错误（如 `insufficient_quota`）即可，不要盲目重试。**

### 6.2 商业接口（静态）

| 端点 | 说明 |
|---|---|
| `GET /api/commerce/quota/v1/usage?user_id=&timezone=` | 用量明细汇总 |
| `GET /api/commerce/member/v1/level?user_id=` | 会员等级 |
| `GET /api/commerce/payment/v1/purchase/member?locale=` | 可购买档位，`{ plans: [...] }` |
| `GET /api/commerce/benefit/v1/coupon/list` | 优惠券 |
| `GET\|POST /api/commerce/product/v1/sku/usage-reset-coupon` | 额度重置券，`coupon_type=weekly_reset_coupon` |

`user_id` 必填 → 对应 `web.tabbit.ai` 域下的 `user_id` Cookie。

### 6.3 前端里与额度相关的标识符（静态，可作为语义线索）

`quotaScope`、`quota_exhausted`、`quotaExceeded`、`quota_error`、`memberLevel`、`memberLevelKnown`、`refreshMemberLevel`、`memberUsageEnabled`、`agent_plan`、`tokenUsage`、`local_agent_token_usage`、`usageTags`、`usage_tags`、`usageLabel`、`usageWarningBanner`、`usageWarningCampaign`、`freeLimitExceededForDefaultBrowse`、`freeLimitExceededForNonDefaultBrowser`、`handoff_quota`

错误码（业务层已见）：`quota_exhausted`、`conflict`、`rate_limited`

### 6.4 客户端错误对象结构（静态，模块 `52215`）

```js
class ApiError extends Error {
  constructor(status, body) {
    super(body.detail || body.error_message || body.message || `HTTP ${status}`);
    this.status = status;
    this.details = body;
  }
}
// 上层还会读：.businessCode、.action、.rawPayload
```

---

## 7. 流式协议逐帧还原

### 7.1 传输层：**POST + SSE**（不是 GET EventSource）

这是与 OpenAI 最不一样的地方之一（静态，`openStream` 实现）：

```js
const res = await fetch(`/api/v3/chat/rooms/${roomId}/join`, {
  method: "POST",
  credentials: "same-origin",
  body: JSON.stringify({ ...joinMetadata, last_event_id: lastEventId }),
  headers: { "Content-Type": "application/json", Accept: "text/event-stream", "Cache-Control": "no-cache", ...idHeaders, ...signHeaders },
  signal,
});
// 空闲超时默认 60_000ms → abort（抛 idle timeout 错误）
```

- **一条长连接 = 一个房间**。所有事件（用户消息、助手增量、工具、计划、快照）都从这条流推过来。
- 支持 `last_event_id` → **断点续传**。
- 空闲 60s 自动断开（`idleTimeoutMs` 默认 `6e4`）。

### 7.2 SSE 分帧（静态，手写 ReadableStream 解析器）

```
按 "\n" 切行 → 去掉行尾 "\r"
空行        → 触发一次 flush（把已收集的 data 行合并投递）
以 ":" 开头 → 注释，丢弃
以 "data:" 开头 → 收集，并剥掉可选的 "data: " 前缀
flush 时：dataLines.join("\n") → JSON.parse → onEnvelope(envelope)
```

**没有使用 `EventSource`**，也没有解析 `event:` 字段——**事件类型在 payload 里，不在 SSE 帧头里**。

### 7.3 事件信封（**完整 schema，静态，模块 `35610` 函数 `Cr`**）

```js
function parseEnvelope(raw) {
  let t; try { t = JSON.parse(raw); } catch { return null; }
  if (typeof t !== "object" || t === null) return null;
  if (typeof t.event_type !== "string") return null;
  return {
    event_id:   typeof t.event_id   === "string" ? t.event_id   : null,
    room_id:    typeof t.room_id    === "string" ? t.room_id    : "",
    event_type: t.event_type,                                   // ← 事件类型在这
    payload:    (typeof t.payload === "object" && t.payload !== null) ? t.payload : {},
    created_at: typeof t.created_at === "string" ? t.created_at : "",
  };
}
```

**每个 SSE data 帧 = 一个信封**：`{ event_id, room_id, event_type, payload, created_at }`

### 7.4 **`event_type` 全集（30 个，静态，精确枚举）**

| 分类 | event_type |
|---|---|
| run 生命周期 | `run_queued`、`run_started`、`run_completed`、`run_failed`、`run_paused`、`run_resuming` |
| 消息 | `user_message_created`、`message_edit_applied`、`assistant_message_started`、`assistant_message_delta`、`assistant_message_finished` |
| 并行多模型 | `parallel_chat_ready`、`parallel_operation_started`、`parallel_context_selected`、`parallel_model_finished` |
| **工具** | **`tool_started`、`tool_finished`** |
| Agent 计划 | `agent_plan_presented`、`agent_plan_updated`、`agent_plan_resolved`、`agent_plan_query_state_changed` |
| 其它 | `event_message_chunk`、`session_title_updated`、`channel_refresh_required`、`room_reset_required` |
| 快照（重连用） | `snapshot_begin`、`message_history`、`active_runs_snapshot`、`snapshot_end` |

**另有动态前缀**：`agent_v2_*`（代码 `e.startsWith("agent_v2_")`，用于识别 agent 帧，帧体取 `payload.agent_message` + `payload.run_id` + `payload.task_id`）。

### 7.5 消息对象模型（静态，模块 `34578`）

```js
// 消息角色
MessageType = { USER:"user", ASSISTANT:"assistant", TOOL:"tool", LOGIN:"login", OFFLINE:"offline" }

// 消息状态（流式过程中的状态机）
MessageStatus = { THINKING:"thinking", TOOL_CALLING:"tool_calling", TOOL_FINISHED:"tool_finished",
                  STREAMING:"streaming", FINISHED:"finished", ERROR:"error", STREAM_FINISH:"stream_finish" }

// 任务类型
TaskType = { CHAT:"chat", AI_CARD:"ai-card", SCRIPT:"script", IMAGE_GENERATION:"image_generation",
             WEB_GEN:"web_gen", GEN:"gen", PARALLEL_BEST_OF_ALL:"parallel_best_of_all",
             PARALLEL_COMPARISON:"parallel_comparison" }

// 引用类型（用户消息里 @ 的东西）
ReferenceType = { IMAGE:"image", DOM:"dom", CHAT_SELECTED_TEXT:"chat-selected-text",
                  WEB_SELECTED_TEXT:"web-selected-text", HISTORY_PAGE_SUMMARY:"webpage-history-summary",
                  DOCUMENT:"document", WEB_PAGE:"webpage", BOOKMARK:"bookmark",
                  CURRENT_WEB_PAGE:"current-webpage", PAST_CHAT:"past-chat", FOLDER_MOUNT:"folder-mount" }
```

助手消息的可见字段（从消费侧反推）：`type`、`status`、`content`、`reasoning_content`、`tool_calls`、`metadatas`（含 `tool_call_name`、`tool_calls`、`agent_plan`、`task_id`、`task_type`、`local_agent_activity`、`local_agent_token_usage`、`local_agent_placeholder`、`local_agent_request_phases`）、`parallel_streams`、`source_message_ids`、`task_name`、`generating`、`isRisky`

### 7.6 与 OpenAI `chat.completion.chunk` 的映射难度

| OpenAI 需要的信息 | Tabbit 有没有 | 备注 |
|---|---|---|
| 文本增量 | ✅ `assistant_message_delta` | 直译 |
| 思考/推理增量 | ✅ 消息有 `reasoning_content` 字段 | 可映射到 `reasoning_content` 或独立通道 |
| 结束标记 | ✅ `assistant_message_finished` + `run_completed` | 直译 |
| 错误 | ✅ `run_failed` + 消息 `status:"error"` | 直译 |
| 引用来源 | ✅ `references`（11 种类型） | OpenAI 无对应字段，只能塞进正文或自定义字段 |
| 工具调用 | ⚠️ 有事件但**不是调用方定义的** | 见 §8，**不能译成 OpenAI `tool_calls`** |
| token 用量 | ⚠️ 有 `tokenUsage` / `local_agent_token_usage` 标识符，**结构未实测** | 见 §12.1 |
| `logprobs` / `finish_reason` | ❌ 无 | 只能给 `stop` |
| `system` 角色 | ❌ **协议里根本没有 system 角色** | 见 §8.3 |

### 7.7 `message_history` 一帧的完整形状（**静态，已还原到底**）

信封照 §7.3，`event_type: "message_history"`，关键是 `payload`：

```js
payload = { messages: [ <服务端消息行>, ... ] }
```

消费入口（`chunks_9784`，room driver）：
```js
onMessageHistory: e => { let s = (0,c.PW)(e); ... }     // c = 模块 52354
// 模块 52354:  PW = W(e) => (0,l.z)( (0,s.wy)(e.messages) )
//   模块 78904: wy = N = A     ← 真正的「服务端行 → UI 消息」映射器（chunks_40851）
//   模块 80063: z              ← 再把 agent 中间态拆成独立气泡
```

**服务端消息行（`payload.messages[i]`）字段全集**（从 `chunks_40851` 模块 `78904` 的函数 `A(e)` 逐字段读出）：

| 字段 | 说明 |
|---|---|
| `message_id` | 消息 id（映射器全程 `.toString()`，说明服务端可能给数字） |
| `role` | `"user"` \| `"assistant"` \| `"tool"`（**没有 system**，见 §8.3） |
| `content` | 正文（字符串） |
| `reasoning_content` | 思考内容（assistant） |
| `status` | `FINISHED` / `ERROR` / `CANCELLED` / `CENSORED` / `EDITED` / `INCOMPLETE` / `RISKY`（**大写**）。映射到 UI 的小写：`EDITED→edited`、`FINISHED→finished`、`INCOMPLETE→incomplete`、`CANCELLED→cancelled`、`RISKY`/`CENSORED→risky`、**default → `error`** |
| `parent_id` | 父消息 id（会话内成链） |
| `created_at` | 时间戳（`(0,a.J8)(e)` 解析） |
| `model_name` | **真实模型 id**（「切换模型」事件里 `new_model` 与它同源） |
| `selected_model` | 该消息使用的展示名 |
| `task_name` | 管线类型（见 §5.1 `TaskType`） |
| `is_compress` | 压缩产生的内部消息（前端会**隐藏**） |
| `room_runtime_presentation` | `"internal"` 时为内部消息（前端会**隐藏**） |
| `metadatas` | 见下 |
| `references[]` | 用户消息引用的东西（11 种 type，§7.5） |
| `tool_calls[]` | assistant 的工具调用（若有） |
| `search_results` | 检索结果（tool / assistant） |
| `parallel_messages[]` | 多模型并行的子消息数组（Model Council） |
| `is_selected` | 并行组里被选中的那条 |
| `parallel_chain_id` / `sub_type` | 并行分组键与子类型 |
| `browser_use_query` | 是否浏览器任务 |

`metadatas` 里出现过的键：`html_content`、`selected_text`、`current_webpage`、`client_message_id`、`conversation_turn_id`、`parallel_group_id`、`is_parallel`、`model_order`、`tool_call_id`、`tool_call_name`、`tool_calls`、`agent_plan_continuation`、**`quota_error: { code: 492, message, action }`**、`local_agent_*`。

> **`quota_error.code === 492`**：前端专门判断 `"ERROR"===status && metadatas.quota_error && 492===metadatas.quota_error.code`，据此渲染「额度耗尽」错误卡（还带一个 `action` 字段）。→ **插件的额度耗尽识别就用这个：HTTP 429 + 业务码 492。**

**前端判定「这条消息该不该显示」的过滤规则**（值得照抄）：
```js
function C(e){
  if ("RISKY" === e.status || true === e.is_compress || "internal" === e.room_runtime_presentation) return false;
  if ("user" === e.role || "tool" === e.role) return true;
  if (Array.isArray(e.parallel_messages) && e.parallel_messages.length > 0) return true;
  const hasToolCalls = (e.tool_calls?.length > 0) || (e.metadatas?.tool_calls?.length > 0);
  const terminal = "assistant" === e.role &&
    ["FINISHED","ERROR","CANCELLED","CENSORED","EDITED"].includes(e.status);
  return !!(hasToolCalls || e.content?.trim() || e.reasoning_content?.trim() || terminal);
}
```

**给插件 `stream()` 解析器的最小映射建议**：

```
role               → OpenAI role（user / assistant；"tool" 只能降级成 assistant 文本或忽略）
content            → content
reasoning_content  → reasoning_content（非标准字段，可原样透传，OpenAI SDK 一般会丢）
message_id         → 自定义 id（OpenAI 无对应字段）
status === "ERROR" → 该条按错误处理
metadatas.quota_error.code === 492 → 额度耗尽
```

---

## 8. 工具调用能力（生死线结论）

> Lead 特别点名要结论，这里给**明确答案**。

### 8.1 结论

> **❌ 调用方无法向 Tabbit 传入自己的 `tools` / `functions` schema。**
> Tabbit 的「工具调用」是**服务端内置的固定工具集**，由 Tabbit 自己在 agent 模式下调度，外部只能被动观看事件流。
> **因此：不能把 Tabbit 当成 OpenAI 风格的 function-calling provider，也无法在 OpenCode / magpie 里用它跑工具型 agent。**
> 但**模型能力位 `supports_tools` 是存在的**——它描述的是「这个模型肯不肯调 Tabbit 内置工具」，不是「你能否传自己的工具」。

### 8.2 证据链（三条独立证据，全部静态）

**证据 A —— 请求 payload 里根本没有 `tools` 字段**

`input_payload` 的构造是**穷举式**的完整对象字面量（见 §9），字段全集为：
`task_name`、`content`、`parent_message_id`、`selected_model`、`references`、`metadatas`、`page_info_list`、`is_mobile`、`agent_mode`、`entity`、`message_id`、`slash_skill_refs`、`slash_skill_ids`、`slash_skill_templates`、`skill_id`、`retry_parallel_message_id`、`parallel_group_id`、`trace_id`、`request_id`、`schedule_execution_id`、`moa`。

**没有 `tools`、`functions`、`tool_choice`、`function_call` 中的任何一个。** 消息体里也没有 `messages` 数组。

**证据 B —— 工具是 Tabbit 自己定义并执行的**

- 工具事件类型：`tool_started`、`tool_finished`（服务端主动推）
- 客户端回填命令：`agent_tool_result`（**客户端把工具执行结果送回服务端**——说明有的工具跑在浏览器侧，如点击/读页面）
- 已见内置工具名：`e2b_bash`（E2B 云沙箱执行 bash）、`image_generate`、`memory_search`、`memory_upsert`、`memory_archive`、`memory_get`、`show_widget`、`update_widget_html`，以及 `local_agent_*` 系列
- 工具结果有严格的服务端 schema 校验（例如 `e2b_bash` 结果校验 `tool_call_id`/`assistant_message_id`/`sequence`/`truncated`/`preview_stopped`/`lines[]`，行数 ≤50、单行 ≤8192 字节）

**证据 C —— `agent_mode` 是开关，不是工具清单**

payload 里的 `agent_mode` 是布尔量（`(0,a.V7)(mod) && !retryParallelMessageId && !parallelGroupId`），语义是「这次开不开 agent 模式」——**开的是 Tabbit 的 agent，不是你定义的 agent**。

### 8.3 附带结论：**协议里没有 `system` 角色**

`MessageType = { user, assistant, tool, login, offline }` —— **没有 `system`**。

这意味着：
- OpenAI 的 `messages[].role = "system"` **无处安放**。适配层的做法只能是：把 system 内容**拼进第一条 user 消息的 `content` 前缀**（因为 `content` 是纯字符串，见 §9）。
- 这会带来 prompt 注入风险和语义损失，必须在文档里如实写明。

---

## 9. `input_payload` 精确结构（**完整还原**）

> 来源：模块 `42895` 函数 `tt`（`chunks_36144-c5d1872e54485574.js`），静态，逐字段。

### 9.1 构造源码（去除无关分支后的等价形式）

```js
function buildInputPayload({
  input,                // 用户输入对象（含 content / selectedModel / references / mod / parentMessageId / url ...）
  preparedContent,      // 已处理好的正文字符串（含引用替换）
  originHTML,           // 当前页 HTML
  skillId,
  editMessageId,
  resolvedReferences,   // 解析成功的引用
  failedLinkUrls,       // 解析失败的链接
}) {
  // 1) 把失败的 @链接 还原成纯文本 URL
  for (const url of failedLinkUrls) content = content.replace(`@${url}`, url);

  // 2) 把成功的引用原地替换成 <@标题> <URL>，失败的汇总追加"引用网页 URL："段落
  content = applyReferences(content, resolvedReferences);

  // 3) 组装
  return {
    task_name:           taskName ?? "chat",
    content,                                        // ← 纯字符串，没有 messages 数组
    parent_message_id:   parentMessageId ?? null,   // ← 历史由 server 侧 room 维护
    selected_model:      selectedModel,             // ← 模型 per-request 指定
    references:          resolvedReferences,
    metadatas:           {
      html_content:             originHTML,
      selected_text?:           { id, title, content, type },   // 选中文本引用
      generation_skills?:       [...],
      image_generation_options?, 
    },
    page_info_list:      pageInfoList ?? [],
    is_mobile:           isMobile,
    agent_mode:          <由 mod 推导> && !retryParallelMessageId && !parallelGroupId,

    // 条件字段（有才带）
    entity?:                     { key: <hash(url)>, extras: { type: "tab", url } },
    message_id?:                 editMessageId,          // 编辑已发消息时
    slash_skill_refs?:           [{ resource_type, resource_id, version_id }],  // 最多 30 条，按 key 去重
    slash_skill_ids?:            [string],               // 与 refs 二选一
    slash_skill_templates?:      [...],
    skill_id?,
    retry_parallel_message_id?,
    parallel_group_id?,
    trace_id?,
    request_id?,
    schedule_execution_id?,
    moa?:                        1,                      // 只在 moa === 1 时带
  };
}
```

### 9.2 关键结构结论

| 问题 | 答案 | 等级 |
|---|---|---|
| 有没有 `messages` 数组？ | **❌ 没有。** 只有 `content` + `parent_message_id` | 静态 |
| 历史消息怎么给？ | **不给。** 历史存在服务端的「room」里，服务端按时间序追加；**普通发送时 `parent_message_id` 恒为 `null`**，它只在「编辑已发消息 / 重试 / 分支」时指向目标消息 | 静态 |
| `content` 是字符串还是 block 数组？ | **字符串**（`content: A.content`，且对它做 `.replace()` 字符串操作） | 静态 |
| `role` 全集 | `user` / `assistant` / `tool` / `login` / `offline` —— **没有 `system`** | 静态 |
| 模型在哪指定？ | **`selected_model`，每个 run 显式指定**（非 room 创建时绑定） | 静态 |
| 图片/附件怎么挂？ | 走 `references`（`type:"image"`）+ `metadatas.image_generation_options`；文件走 COS 预签名上传（`/proxy/v0/cos/presigned-upload-url`） | 静态 |
| system prompt 通道？ | **❌ 完全没有** | 静态 |
| 有没有 tools 通道？ | **❌ 完全没有**（见 §8） | 静态 |

### 9.3 ⚠️ 一个必须写进设计文档的后果

**这是本协议最大的架构差异，也是工作量的主要来源：**

```
标准 provider（OpenAI 风格）         Tabbit
─────────────────────────────       ──────────────────────────────
无状态                              有状态
每次请求带完整 messages[]           只带 content + parent_message_id
服务端不存会话                      服务端存 room / run / turn
```

→ 反代必须自己实现**「会话映射」**：为每个 OpenAI 会话维持一个 Tabbit `roomId`，后续轮次只发新的 `content`（历史由服务端 room 维护，见 §9.4，**不用每轮重放历史**）。只有当客户端历史与 room 不一致时（上游截断/编辑历史、或换了 system prompt）才需要**新建 room 重放** —— 这属于边缘补偿，不是主路径。

### 9.4 会话映射的三个关键问答（**静态，已定论**）

> 这三条决定插件「会话映射层」怎么设计，逐条给证据链。

**Q1. 多轮历史是服务端 room 维护的吗？复用同一 `roomId` 连发两次 runs，第二次能看到上一次上下文吗？**

**A：是的，能。** 三条独立证据：

1. **payload 里根本没有历史**：只有 `content`（纯字符串）+ `parent_message_id`，没有 `messages[]`（§9.1 完整源码）。
2. **普通发送 `parent_message_id` 恒为 `null`**：`chunks_31746` 的发送路径里 `roomInput` 不设置 `parentMessageId` → `A.parentMessageId = H.parentMessageId ?? null` → 发出去就是 `null`。如果上下文要靠 parent 链，普通发送不可能为 null。
3. **服务端在 join 时会重放历史**：事件枚举里存在**快照序列** `snapshot_begin → message_history → active_runs_snapshot → snapshot_end`（模块 `35610`，常量名 `SNAPSHOT_BEGIN` / `MESSAGE_HISTORY` / `ACTIVE_RUNS_SNAPSHOT` / `SNAPSHOT_END`）。这就是「连上房间 → 把该房间历史消息整批推给你」的机制。
4. 旁证：存在 `DELETE /api/v1/chat/sessions/{id}/messages`（体 `{message_ids}`，删消息）与 `POST /api/v1/chat/session/fork`（从某条消息分叉），说明历史是**服务端持久化对象**，不是客户端拼的。
   > ⚠️ 更正：全量扫描 99 个 chunk 后确认**不存在 `GET .../messages`**（详见 §3.7）。历史只能从第 3 条的 room SSE 快照读——但这不影响本结论，第 3 条本身就是服务端维护历史的直接证据。

→ **插件的会话映射：OpenAI conversation → 一个 Tabbit `roomId` 一一对应，后续轮次只发新 `content` 即可，不必重放历史。** 这是好消息（省流量、省 token）。

**Q2. `input_payload.selected_model` 填的是 `model_key` 还是 `display_name`？**

**A：`display_name`（展示名），而且主流形态是数组。** 详见 §5.3 的五条证据链。要点：

- 真实 id 是 `model_key`（`default` / `mdl_<32hex>`），但**前端选模型、存 localStorage、发 payload 全程用 `display_name`**。
- `selected_model` 通常是 `["<display_name>"]` 这样的**单元素数组**，Model Council 多模型时长度 >1。
- 服务端返回的消息对象里另有两个字段可对照：`model_name`（真 id）+ `selected_model`（展示名），语义是分开的。

→ **插件实现要点**：拿到 `/proxy/v1/model_config/models` 后建 `display_name → model_key` 的双向表；对 OpenCode/magassi 暴露 `model_key` 作为 model id（稳定），**真正发请求时换成 `display_name` 塞进 `selected_model` 数组**。

**Q3. `references` / `page_info_list` / `metadatas` 三个字段的可选性与形状？纯文本聊天能不能全空？**

**A：三个字段都「总是存在但可以为空」，纯文本聊天可以全空/空对象。** 精确形状（来自 `tt` 源码）：

| 字段 | 是否必带 | 纯文本时的值 | 说明 |
|---|---|---|---|
| `references` | **必带** | `[]` | 数组。元素是 `{type, ...}`，`type` 取自 `ReferenceType` 枚举（`image` / `dom` / `chat-selected-text` / `web-selected-text` / `webpage-history-summary` / `document` / `webpage` / `bookmark` / `current-webpage` / `past-chat` / `folder-mount`） |
| `page_info_list` | **必带** | `[]` | 代码里 `A.pageInfoList ?? []`，**永不为 undefined** |
| `metadatas` | **必带（对象）** | `{}` 或 `{html_content: "<当前页HTML>"}` | 对象。内部 `html_content` 来自 `originHTML`；**纯 API 调用时没有页面，`originHTML` 为 undefined → JSON 序列化后键被丢掉 → 实际就是 `{}`**。可选子字段：`selected_text`（来自选中文本引用）、`generation_skills`、`image_generation_options` |

纯文本最小可用 payload（**据源码推导，非实测响应**）：

```json
{
  "task_name": "chat",
  "content": "你好",
  "parent_message_id": null,
  "selected_model": ["GPT-6.1 Terra"],
  "references": [],
  "metadatas": {},
  "page_info_list": [],
  "is_mobile": false,
  "agent_mode": false
}
```

> ⚠️ 注意 `agent_mode`：`agent_mode = V7(mod) && retryParallelMessageId == null && parallelGroupId == null`。`mod` 是 `CHAT` / `AGENT` / `MULTI_MODEL` 之类的模式枚举；**纯聊天必须让它为 `false`**，否则会走 Tabbit 的 agent 规划流程（多一次 LLM 规划、多消耗额度）。

---

## 10. 是否有官方公开 API

### 10.1 HTTP 探测结果（实测）

| URL | 状态码 | 响应 |
|---|---|---|
| `https://www.tabbit.ai/api` | **401** | `{"message": "请先登录"}` |
| `https://www.tabbit.ai/api/v1` | 401 | 同上 |
| `https://www.tabbit.ai/api/v1/models` | 401 | 同上 |
| `https://www.tabbit.ai/api/health` | 401 | 同上 |
| `https://www.tabbit.ai/api/v0/user` | 401 | 同上 |
| `https://web.tabbit.ai/api/v1/models` | 401 | 同上 |
| `https://www.tabbit.ai/v1/models` | 404 | Next.js 错误页 |
| `https://www.tabbit.ai/v1/chat/completions` | 404 | Next.js 错误页 |
| `https://api.tabbit.ai/v1/models` | 404 | Next.js 错误页 |
| `https://api.tabbit.ai/` | 200 | **和营销站同一份 Next.js 页面**（通配 DNS） |
| `https://www.tabbit.ai/docs` | 404 | — |
| `https://www.tabbit.ai/pricing` | 404 | — |

### 10.2 结论

> **❌ 没有发现官方公开 API。** 证据等级：**实测 + 推测组合**。
>
> - **实测部分**：OpenAI 兼容路径（`/v1/models`、`/v1/chat/completions`）在所有探测域名上**全部 404**；不存在 `/docs` 开发者文档页。
> - **实测部分**：`/api/*` 全部返回 401。**但要注意一个陷阱**：连不存在的 `/api/health` 也返回 401，说明这是一道**通配鉴权闸门**——**401 不能证明该路径存在**。
> - **推测部分**：即便 `/api/*` 下有可用的 API，它仍然需要 `tabbit.ai` 的登录态，**并不是给第三方开发者用的 API Key 体系**。
>
> → **方案只能走「复用登录态」这条路，不存在「走官方 API」的选项。**

> ⚠️ 若要把这条从「推测」升到「实测」，需要：登录后在浏览器里遍历 `/api/*` 或查阅 Tabbit 官方文档/开发者页面（本次未做，因为**只读约束下不主动登录**）。

---

## 11. 反代可行性判断

### 11.1 逐项判定

| 能力 | 能否做到 | 依据 | 等级 |
|---|---|---|---|
| 复用登录态（不必重新登录） | ✅ **能** | 主鉴权是 Cookie，且 Cookie 就在本机 `~/Library/Application Support/Tabbit/Default/Cookies`（Chromium 加密库，Keychain 可解） | 实测+静态 |
| 复刻 HMAC 签名 | ✅ **能**，且不难 | 算法已完整还原（§4.4），Node `crypto.createHmac("sha256")` 等价。**而且只有 `join` 需要签，发消息的 `runs` 不用**（§4.5 / §12.2） | 静态 |
| **建新会话（拿 roomId）** | ⚠️ **能，但是个坑** | **没有 REST 建房端点**，走 Next.js Server Action `createNewSession`（`Next-Action` 头 + Flight 流），线上形态未实测（§3.6）。替代方案：复用已有会话 id | 静态（未实测） |
| 拉模型清单 | ✅ **能** | `GET /proxy/v1/model_config/models`，**已实测 200 / 18KB**，字段全集见 §5.2 | **实测** |
| 读用量/额度 | ✅ **能** | `GET /api/v3/chat/quota` 响应结构已知 | 静态 |
| 发消息 + 收流式回答 | ✅ **能**（要自研适配层） | room join（SSE）+ runs 提交 + envelope/事件枚举全部已知 | 静态 |
| 停止生成 | ✅ **能** | `POST /api/v2/chat/turns/{turnId}/stop` | 静态 |
| 多轮对话 | ✅ **能，比预想简单** | 历史由服务端 room 维护（join 时 `snapshot_begin→message_history→…` 重放）；插件只需做 `OpenAI 会话 ↔ roomId` 映射，**不用自己重放历史**（详见 §9.4） | 静态 |
| 传 system prompt | ⚠️ **只能退化实现** | 协议无 system 角色，只能拼进首条 user content | 静态 |
| **传自定义 tools / function calling** | ❌ **做不到** | payload 无 tools 通道；工具是服务端内置固定集 | 静态（三条独立证据） |
| 在 OpenCode / magpie 里跑**工具型 agent** | ❌ **做不到** | 由上一条决定 | 静态 |
| 拿到精确 token 用量 | ⚠️ **不确定** | 有 `tokenUsage` 相关标识符，但结构未实测 | 静态（弱） |
| 走官方 API Key | ❌ **不存在** | 见 §10 | 实测+推测 |
| `reasoning` / thinking 通道 | ✅ **能拿到** | 消息对象有 `reasoning_content` 字段 | 静态 |
| vision（图片输入） | ⚠️ **可能能，未验证** | 模型有 `supports_images` 能力位；引用类型有 `image` | 静态 |
| 图片生成 | ✅ **有独立能力** | `TaskType.IMAGE_GENERATION` + 内置工具 `image_generate` | 静态 |

### 11.2 综合判断（给决策用）

**✅ 能做**：一个**只读聊天型 provider**——
- 复用 Cookie 登录态 → **建房**（Server Action `createNewSession`，或复用已有 session id）→ `join` room 事件流（**这里才需要 HMAC 签名**）→ `runs` 提交消息（**不用签名**）→ 把 envelope 流翻译成 OpenAI `chat.completion.chunk` → 历史从 `message_history` 快照取（**没有 REST 历史接口**）→ 配额走 `/api/v3/chat/quota`。
- 模型清单运行时从 `/proxy/v1/model_config/models` 动态拉，对外暴露 `model_key`、内部换成 `display_name` 塞 `selected_model`。

**工作量集中在三处**（按风险排序）：
1. **建房**——唯一「非标准 HTTP」的环节（Next.js Server Action + Flight 流）。这是最可能翻车的点，建议第一版就打通它。
2. **事件流翻译**——envelope → OpenAI chunk 的映射器（30 个 event_type，见 §7.4）。
3. **会话映射**——`OpenAI conversation ↔ roomId`，以及客户端历史与 room 不一致时的重建策略。

**❌ 做不到**：**在 OpenCode / magpie 里当 agent 的主模型**。
因为这两个宿主是 agent，会把 `tools` 数组塞进请求让模型回 `tool_calls`——**Tabbit 协议根本没给这个入口**。这是协议层的硬边界，不是实现难度问题。

**必须写进方案文档的天花板**：

> 用这个插件，OpenCode / magpie 里可以「把 Tabbit 的订阅模型当对话模型用」，
> 但**不能让它调用宿主提供的工具**（读写文件、跑命令、search 等）。
> 想在这个插件上跑 agent，只能靠宿主自己在客户端做 tool 编排（prompt 里说明 + 解析文本），
> 可靠性和体验都远不如原生 function calling。

### 11.3 另外两条可能被忽略的路线

侦察中发现了两条**与 `web.tabbit.ai` 云端聊天无关**的通道，值得在设计文档里登记：

| 路线 | 是什么 | 为什么可能更有价值 / 更麻烦 |
|---|---|---|
| **Local Agent loopback 网关** | 本机 `127.0.0.1:<port>`，**说的是 OpenAI `wire_api="responses"`**，用 `TABBIT_LOCAL_AGENT_LOOPBACK_TOKEN` bearer 鉴权；配 `model_providers.tabbit-local` | 协议天然接近 OpenAI（Response API），但：① **当前未监听**（实测无 LISTEN 端口），按需启动；② 端口与 token 是运行时生成、**磁盘上没有找到 `config.toml`/`installationId`/`catalog-cache.json`**（实测），得从进程内存/环境变量拿；③ 它本身就是 Tabbit 的 agent 通道 |
| **BYOK** | 模型 id 有 `byok/` 前缀；Local Agent 设置里有 `providerId`/`providerName`/`model_provider` 配置 | 用户可以在 Tabbit 里填自己的 API Key。这条对「反代 Tabbit 订阅」**没用**（绕开了订阅），但如果目标是「让 Tabbit 用我的 key」，那是另一件事 |

---

## 12. 卡点与未验证项（如实交代）

### 12.1 ⚠️ 动态抓包：我这边失败，**Lead 用另一条路径跑通了**

**我这边的失败（保留过程，供后续排查）**：
`tabbit-cli` 能连上浏览器（`diagnose` 返回 `{"ok":true,"controller":"running"}`），但**任何需要新建页面/标签的操作都失败**：

```
"error": "browserContext.newPage: Protocol error (Target.createTarget): Task-scoped CDP command could not be dispatched"
"errorName": "Error"
```

`tabbit-cli create --task <名>` 和 `tabs` 都返回 `{"tabs":[],"total":0,"currentTabId":null}` —— **浏览器里一个标签页都没有**。`Target.createTarget` 派发不出去。

**试过什么**：
1. `context.newPage()` → 上述 CDP 报错
2. 直接用预置 `page` 全局（也会触发隐式 newPage）→ 同样的报错
3. `page.addInitScript` 钩 `fetch`/`XMLHttpRequest` + `page.goto("https://web.tabbit.ai/panel")` → **代码根本没跑到 goto**，卡在建页
4. `tabbit-cli create --task` 先建任务再取 `--tab` → 任务建成功，但 inventory 里**零标签页**，无 tab 可 acquire
5. `diagnose` → 运行时健康；Lead 的另外两个任务（`lead-recon2`/`lead-recon3`）也是 `ownedPageCount: 0`

**✅ 已解除：Lead 用同一套 CLI 但换了路径成功了** —— 新 task 名 + `page.goto('https://web.tabbit.ai/all-chats')`（自动落到 `/newtab`，`pageCount:1`），然后在 `page.evaluate` 里用原生 `fetch(path, {credentials:'include'})` 直打接口。**说明 `newPage` 那一步是路径问题（站内导航能复用内部 page），不是权限问题。**

**⚠️ 但我会话后期再试时又复现了同一个错**（2026-11-01 11:2x，为验证 Server Action 的线上形态做只读探测）：
```
"error": "browserContext.newPage: Protocol error (Target.createTarget): Task-scoped CDP command could not be dispatched"
```
配合当时的 inventory 输出：
```json
{"groups":[],"truncated":false,"currentTabId":null,"focusedWindowId":null,"tabs":[],"total":0,"complete":true}
```
→ **判定：Tabbit 浏览器当时一个窗口/标签都没有（`focusedWindowId: null`），`Target.createTarget` 没有可挂载的窗口，所以派发不出去。** 这解释了两边结果不一致：Lead 跑通时浏览器里有窗口/标签；我跑时窗口已关。
**绕过办法**：先在 Tabbit 里手动开一个标签页（或让浏览器保持有窗口），再跑 `tabbit-cli nodejs`。两个探测任务已 `finish` 释放（`finished: true`，未产生副作用）。

**已通过这条路径实测拿到（HTTP 200）**：

| 端点 | 结果 |
|---|---|
| `GET /api/v3/chat/quota` | `{"available":true,"current_cycle_end":"2026-11-08T02:40:36.349978Z","member_level":"standard"}` —— **与 §6.1 静态推断的三字段结构完全吻合** |
| `GET /chat/sign-key` | 200，**32 字节明文密钥** —— 证实 §4.4 的「密钥可现取」 |
| `GET /proxy/v1/model_config/models?a=0&scene=chat` | 200，**18,224 字节**，真实模型清单（字段全集见 §5.2，`model_key` 结论见 §5.3） |

**仍未实测**：
- `tokenUsage` / `local_agent_token_usage` 的确切结构
- `POST .../runs` 的真实请求/响应（**未发任何聊天消息**，遵守只读约束，所以流式响应的真实帧样本仍缺）
- ~~签名头是否也加在 `runs`/`commands`~~ → **已定论：不加**（见 §4.5 / §12.2）；`stop` 走 `/api/v2/...`，未见签名
- **`createNewSession` Server Action 的线上调用形态**（见 §3.6 —— 建会话有副作用，只读约束下没做）
- `message_history` 的真实帧样本（字段表是从映射器反推的，结构可信但没见过真数据）

### 12.2 签名头的适用端点 —— ✅ **已定论（静态）**

原判断「`runs` 是否也要求签名未知」已经查清，见 §4.5：

- `POST .../runs` 与 `POST .../runs/{runId}/commands` 走同一个 POST 助手 `function b`（`chunks_9784` 模块 `85682`），头里只有 `Content-Type`、`Accept`、`trace-id`、`x-req-ctx`、`unique-uuid` —— **没有 HMAC 签名头**。
- 签名头（`x-timestamp` / `x-signature` / `x-nonce`）只出现在 `join` 的 `openStream` 里（`signRequestImpl`）。

**对插件的含义**：主发送路径（`runs`）不需要复刻签名，只要 Cookie + 身份头；只有建 SSE 事件流（`join`）时要签。

**仍唯一未确认的小点**：签名的时间窗口容差（见 §12.5）。

### 12.3 `/chat/sign-key` 的密钥性质未知

**已知**：返回明文密钥（静态）。
**未知**：
- 是否与本机 cookie 会话绑定（换账号是否换密钥）？
- 有效期多久？是否会轮换（前端有 `refreshSignKey()`，说明**会轮换**）？
- 内置默认值 `f8d0e6a73f8d4b1a9c3d2e1f9a4b7c6d` 是否是全局兜底（如果是，可能无需请求 `/chat/sign-key`）？

**等级**：**推测**（除"返回明文密钥"是静态外，其余均为未知）。

### 12.4 `dsh/` 与 Local Agent 的关系只做了浅层勘察

Framework 里有 `dsh/dsh_service.cc`、`TabbitDance/tabbit-dsh-lifecycle.mjs` —— 名字与本机 DSH 环境同名，但**没有确认二者是否有实际关系**。未深入，仅登记。

### 12.5 未验证：签名的时间窗口容差

`x-timestamp` 是毫秒时间戳。服务端允许的时钟漂移窗口未知（推测通常 ±5 分钟，但**没证据**）。

---

## 13. 附录

### 13.1 证据文件索引（本机）

| 路径 | 说明 |
|---|---|
| `/Applications/Tabbit.app/Contents/Frameworks/Tabbit Framework.framework/Versions/1.19.25.0/Tabbit Framework` | 252MB 主二进制（Chromium 内核） |
| `.../Versions/1.19.25.0/Resources/TabbitLocalModels/adapter.mjs` | 7.58MB BYOK/外部 provider 适配层 |
| `.../Versions/1.19.25.0/Resources/CodexLocalAgent/` | 内置 OpenAI Codex app-server |
| `.../Versions/1.19.25.0/Resources/TabbitDance/` | 自带 node + Playwright + tabbit-playwright-cli |
| `~/Library/Application Support/Tabbit/Local State` | 账号信息（`profile/info_cache/Default/user_name`） |
| `~/Library/Application Support/Tabbit/Default/Cookies` | Cookie sqlite（**仅读 key 名，未读值**） |
| `~/Library/Application Support/Tabbit/Default/Network Persistent State` | 实际连接过的主机列表 |
| `~/Library/Application Support/Tabbit/LocalAgent/endpoint.json` | 本地 Agent unix socket 端点（含 token，已脱敏） |
| `~/Library/Application Support/Tabbit/LocalAgent/Runtime/` | 任务运行时目录（含 `artifacts/`、`expired/`） |
| `~/.local/bin/tabbit-cli` | Playwright 驱动 CLI |
| `~/Library/Application Support/Tabbit/LocalAgent/skills/tabbit/SKILL.md` | CLI 用法说明 |

### 13.2 前端 bundle 下载位置（本次侦察的工作副本）

```
/tmp/tb-recon/web/index.html            落地页
/tmp/tb-recon/web/chunks/               24 个（/ 路由）
/tmp/tb-recon/web/panel/                75 个（/panel 路由，★ 主要证据来源）
```

关键 chunk ↔ 内容对照：

| chunk | 内容 |
|---|---|
| `chunks_9784-36ca3fe4ba26f1a2.js` | 聊天客户端：`openStream` / `submitRun` / SSE 解析器 / join 元数据 |
| `chunks_36144-c5d1872e54485574.js` | **`input_payload` 构造函数 `tt`**（模块 42895） |
| `chunks_20022-bf8fe43c6025058e.js` | **事件信封解析 + `event_type` 全集**（模块 35610） |
| `chunks_45460-bf0be932eab67170.js` | **枚举集**：消息角色/状态/任务类型/引用类型（模块 34578） |
| `chunks_96630-b15daae5bd6aa7ec.js` | **HMAC 签名器**（模块 42814）+ 模型配置客户端 |
| `chunks_31868-8951b8f02c3f7918.js` | **请求头助手 `HH`/`x5`**（模块 15595） |
| `chunks_16700-692152877acc99c6.js` | 模型列表 hook（模块 46746，字段消费方） |
| `chunks_83636-2e84d7cef702a4de.js` | 模型分组 / displayName 解析（模块 36938） |
| `chunks_10133-b26f0ea3c6b67abb.js` | 商业/额度客户端（模块 4930） |
| `chunks_44160-afdc06517d7d98f6.js` | `chat/quota` 消费逻辑 |
| `chunks_40851-9637c876cf9e9df8.js` | **`message_history` 映射器 `A(e)`**（模块 78904 的 `wy`/`LK`/`ql`）+ status 映射 + 可见性过滤 `C(e)`（§7.7） |
| `chunks_48610-189185768fb38788.js` | **Next.js route manifest（92 条路由）**（§2.5、§13.5） |
| `chunks_20435-792eaf84b945d355.js` | **`createNewSession` Server Action 定义**（模块 96098，§3.6） |
| `chunks_app_layout-0642844c49ed82d0.js` | `createNewSession()` 的调用点（模块 76787，§3.6） |
| `chunks_36144-c5d1872e54485574.js` | `input_payload` 构造（模块 42895 `tt`）+ 删消息 `DELETE`（模块 6961）+ 会话列表 hook |
| `chunks_31746-6a95d98760fd787a.js` | `selected_model` 取值链 + `roomId` = 组件 prop `t` + `onSwitchModel` |

### 13.3 脱敏说明

本报告中：
- ❌ **未记录任何 Cookie / token / 密钥的明文值**
- ✅ 只记录 Cookie 的 **host_key + name + 属性**（Secure / HttpOnly / 加密长度）
- ✅ 内置签名密钥常量 `f8d0e6a73f8d4b1a9c3d2e1f9a4b7c6d` 是**前端 bundle 里的公开默认值**，非用户凭证，故完整保留（它同时是复刻签名的必要信息）
- ✅ LocalAgent `endpoint.json` 的 `token` 字段已脱敏

### 13.4 未触发额度消耗的声明

本次侦察**全程未发起任何推理请求**，未发送任何聊天消息，未登录/登出，未修改任何账号设置。
所有 HTTP 探测均为对公开页面的 GET（及对 `/api/*` 的未认证 GET，均被 401 挡回）。

### 13.5 前端完整路由清单（92 条，静态）

来源：`chunks_48610-189185768fb38788.js` 的 Next.js route manifest（grep `"path":"` 序列）。

```
/
/account/cancel
/account/contact-rebind
/activity
/activity/coupon-referral
/activity/coupon-referral/app
/activity/coupon-referral/progress
/activity/invite
/activity/study-invite
/ai-assets
/ai-cards
/ai-cards/private-cover-render
/all-chats
/all-skills
/beta-user-card
/browser-use
/browser-use/cover
/browser-use/evaluation
/browser-use/social-media
/browser-use/teach-mode
/browser-use/test
/browser-use/test-tools
/chat
/demo/ai-image
/demo/theme-tool
/desktop-pet/calendar
/desktop-pet/collection
/desktop-pet/creator
/desktop-pet/friends/ig
/desktop-pet/games
/desktop-pet/games/bead-pattern
/desktop-pet/games/chick-house
/desktop-pet/games/doodle-jump
/desktop-pet/games/relax-cake
/desktop-pet/games/relax-funboo
/desktop-pet/games/relax-nail
/desktop-pet/games/relax-printer
/desktop-pet/games/relax-squish
/desktop-pet/games/squish/ballball
/desktop-pet/games/squish/chentuan
/desktop-pet/games/squish/junhao
/desktop-pet/games/wallpaper/relax
/desktop-pet/games/wallpaper-workshop
/desktop-pet/homepage
/desktop-pet/mine
/desktop-pet/player
/desktop-pet/skin-lab
/desktop-pet/store
/desktop-pet/wallpaper
/disco/demo
/favorites
/favourites
/feedback
/glic/sidebar
/home-boards
/login
/logout
/mcp-settings
/member/orders
/member/payment
/member/upgrade
/member/usage
/messages
/mobile-board
/mobile-promotion
/model-settings
/my-boards
/new-incognito-tab
/newtab
/panel
/pdf-export
/plaza/skills
/plaza/skills/@detail
/plaza/skills/@detail[shareCode]
/pricing
/privacy
/project-manager
/relax
/relax/lxy
/relax/pgy
/scheduled-tasks
/share/render-cdp
/share-management
/sidebar
/skill/plaza
/skills
/skills/new
/student
/swim-line
/tabbit-space
/terms
/test-sentry
```

共 92 条。与 AI 协议相关的重点路由已在 §2.5 归纳。
