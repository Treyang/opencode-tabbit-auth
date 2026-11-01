# magpie 社区插件接口契约 + magpie 反代机制

> 本文是**照抄用**的接口契约，不是教程。目标读者：要在 `/Volumes/Tree/AI-related/coding/opencode-tabbit-auth` 里新建一个「把 Tabbit 浏览器的 AI 订阅反代成标准 AI provider」的插件，范本是 `/Users/tree/Documents/magpie-mirasim-plugin/`。
>
> **证据标注约定**（每条事实都带）：
> - `源码` = 读过具体文件的某一行（给出 `文件:行号`）
> - `文档` = 官方文档/README 原文（给出 URL）
> - `实测` = 本机跑命令/读状态文件得到的观察
> - `推测` = 从上述推断，未直接证据
>
> **一句话结论**：magpie 不是「又一个中转服务器」，它是一台**本地网关 + 多 agent 配置器**；插件在链路里的位置是**「一个 provider 的实现」**——负责登录、列模型、发请求这三件事。插件契约 = OpenCode 的 provider 插件契约，magpie 只在其上加了几个可选钩子（`usage`/`refresh`/`checkin`）和几个 `package.json` 字段。

---

## 0. 插件契约速查表（写代码时的对照表）

| 宿主会调用 | 插件要实现 | 必须返回 / 副作用 | 证据 |
|---|---|---|---|
| 加载模块，调用 `export` 的**每一个函数** | `export async function XxxAuthPlugin(input, options)` | 一个 hooks 对象 | `文档` usemagpie.ai/docs/plugins |
| `auth.provider` | 一个字符串 id | 模型名里 `<id>/<model>` 的 id；**不能和 magpie 内置 provider 撞名**（撞了会被改名 `<id>-plugin`） | `文档`；`实测` magpie 输出确认 `google-plugin` 类改名规则 |
| `auth.methods[]` | 登录方法数组 | `{type:"api"}` 或 `{type:"oauth", authorize()}` | `源码` `@opencode-ai/plugin/dist/index.d.ts:62-125` |
| `authorize(inputs)` → `{url, instructions, method, callback}` | 起登录流程 | `method:"auto"` 时 `callback()` 自己 resolve；`method:"code"` 时 `callback(code)` | `源码` 同上 `:126-163`；`源码` mirasim `index.mjs:1127-1224` |
| `callback()` resolve → `{type:"success", refresh, access, expires, accountId?}` | 交回凭证 | magpie 存成 `{type:"oauth", refresh, access, expires, ...你多返回的字段}` | `文档`；`源码` mirasim `index.mjs:1071-1122`；`实测` `~/.config/magpie/plugin-auth.json` |
| `config(config)` | **声明 provider**（name/npm/api/models） | 就地改 `config.provider[id]`，**必须用 `??=`** | `文档`；`源码` mirasim `index.mjs`（config hook） |
| `provider.models(provider, {auth})` | 列模型（**每个账号各调一次**） | `Record<id, Model>`（OpenCode Model 形状） | `源码` `index.d.ts:164-170`；`文档` |
| `auth.loader(getAuth, provider)` | 返回 AI SDK 的接入参数 | `{baseURL, apiKey, headers, fetch}` | `源码` `index.d.ts:64`；`源码` mirasim `index.mjs:1458-1554` |
| `loader.fetch(input, init)` ← **反代核心** | 转发一次推理请求 | **必须返回 `Response`**，status/headers/body 原样流式回传 | `文档`（明确写 "必须返回一个 Response"） |
| 宿主读响应头 `X-Magpie-Sign-In` | 表达登录态 | `expired` / `kept` / `renewed` | `文档`（magpie 专属，OpenCode 忽略） |
| `auth.usage(getAuth, provider)` | 报额度（**可选**，magpie 专属） | `{plan, windows:[...], ...}` 全部字段可选 | `文档`；`源码` mirasim `index.mjs:1377-1402` |
| `auth.refresh(auth, provider)` | 续期（**可选**，magpie 专属） | 返回要 **merge** 的字段（不是整替换） | `文档` |
| `auth.checkin(getAuth, provider)` | 签到（**可选**，magpie 专属） | `{outcome: claimed\|done\|ineligible\|inactive\|captcha\|failed}` | `文档` |
| `client.auth.set({path:{id}, body})` | 存回当前作用域账号 | 副作用；**约等于唯一必需的 client 调用** | `源码` `@opencode-ai/sdk/dist/gen/types.gen.d.ts:3342-3365`；`实测` 社区插件 12 处调用点 |
| `client.app.log({body:{service,level,message}})` | 写日志（**可选**） | 副作用 | `源码` `opencode-orcaterm-auth/index.mjs:1800-1801` |

**最小必须集**（`实测`：13 个社区插件全量普查）＝ `auth`(13/13) + `provider`(13/13) + `loader`(13/13)。其余为常见增强：`config` 10/13、`usage` 9/13、`refresh` 9/13、`checkin` 8/13、`chat.headers` 8/13。

---

## 1. 模块契约与加载

### 1.1 模块必须导出什么

```js
// 具名导出一个 async 函数即可
export async function TabbitAuthPlugin({ client, project, directory, worktree, serverUrl, $ }, options) {
  return { /* hooks */ }
}
```
- 也支持 OpenCode v1 形状：`export default { id, server }`。`文档`
- `input` 字段全集：`{ client, project, directory, worktree, serverUrl, $, experimental_workspace }`。`文档`；与 `源码` `@opencode-ai/plugin/dist/index.d.ts:36-46` 的 `PluginInput` 一致。
- `options` 来自 `plugins.json` 里该项的 `"options"`，没有就是 `undefined`。`文档`

> ⚠️ **最大的坑**：**模块里每一个被 export 的函数都会被宿主当作插件调用**。所以：
> - helper 一律不要 export；
> - 测试要用的内部函数放 `export const _internal = { ... }`（一个对象，不是散落的函数）。
>
> 证据：`文档` 明确写了这条；`源码` mirasim 正是这么做的（`index.mjs:1597-1624` 的 `_internal`，README 里也写明「不要把 helper 直接 export」）。

### 1.2 宿主怎么找到入口

按顺序找：`exports["./server"]` → `main` → `exports["."]`（或字符串形式 `exports`）；都没有就试文件 `index.ts` / `index.tsx` / `index.js` / `index.mjs` / `index.cjs`。`文档`

### 1.3 运行环境（影响你写什么代码）

| 项 | magpie | 证据 |
|---|---|---|
| 运行时 | **Bun**（首次用到才下载），一个 plugin host 进程，stdin/stdout 每行一条 JSON | `文档`；`实测` `~/.cache/magpie/bun/<version>/magpie-bun` 存在（reference 也记了这个路径） |
| `console.log` | 被转到 stderr，日志里显示成 `plugin: …` | `文档` |
| npm 安装 | `bun add`，**不跑 install script** → 别依赖有 postinstall 构建的包 | `文档` |
| 单测 | `bun test`，测挂在 `_internal` 上的函数 | `文档` |

---

## 2. `client` 的 API 面（全量）

### 2.1 权威表（magpie 文档原文）

| 字段 | magpie 里的行为 |
|---|---|
| `client.auth.set` / `client.auth.remove` | 存 / 忘**当前作用域账号**的登录信息 |
| `client.app.log` | 写进 magpie 日志，格式 `plugin [level]: [service] message` |
| `client.tui.showToast` | 写进 magpie 日志 |
| `client.config.get` | 取所有插件 `config` hook 跑完之后的 config |
| **其他任何 `client.*`** | **返回 `{ data: undefined }`**（是个空壳，别指望） |
| `directory` / `worktree` | magpie 的配置目录（可以放自己的文件） |
| `project` | `{ id: "magpie", worktree }` |
| `$` | Bun 的 shell |
| `serverUrl` | 占位符，背后**没有** OpenCode server |

`文档` usemagpie.ai/docs/plugins（「插件拿到什么」表）

### 2.2 `client.auth.set` 的真实签名

OpenCode SDK v1.18.27 的类型定义（`源码` `~/.config/opencode/node_modules/@opencode-ai/sdk/dist/gen/types.gen.d.ts:3342-3365`）：

```ts
export type AuthSetData = {
  body?: Auth
  path: { id: string }          // ← 是 options 对象里的 path，不是位置参数
  query?: { directory?: string }
  url: "/auth/{id}"
}
export type AuthSetResponses = { 200: boolean }
```

```ts
// 源码 types.gen.d.ts:1458-1477
export type Auth = OAuth | ApiAuth | WellKnownAuth
export type OAuth        = { type:"oauth"; refresh:string; access:string; expires:number; enterpriseUrl?:string }
export type ApiAuth      = { type:"api";   key:string; metadata?:{[k:string]:string} }
export type WellKnownAuth= { type:"wellknown"; key:string; token:string }
```

**正确写法**（社区插件 9 处调用点全是这个形状）：

```js
await client.auth.set({ path: { id: ID }, body: next })
```

**必须容错**——`client.auth.set` 不保证存在：
```js
if (typeof client?.auth?.set !== "function") return false
```
证据：`源码` `opencode-minimax-auth/index.mjs:765`、`opencode-kiro-auth/index.mjs:497`。

### 2.3 全量调用点（实测普查，12 处）

社区 13 个插件里，`client.*` 只有两类真实调用：

| 调用 | 处数 | 代表源码位置 |
|---|---|---|
| `client.auth.set` | 9 | `opencode-codearts-auth/index.mjs:3717`、`opencode-kiro-auth/index.mjs:497-500`、`opencode-minimax-auth/index.mjs:765`、`opencode-orcaterm-auth/index.mjs:1885`、`opencode-qoder-auth/index.mjs:2622`/`2648`/`2683` |
| `client.app.log` | 1 | `opencode-orcaterm-auth/index.mjs:1800-1801`（注释原话：`magpie: client.app.log; OpenCode has the same signature`） |

另 2 处是误报（`client.rs` / `client.js` 出现在注释和文件名里）。

mirasim 本体更省——**只有两处**：`index.mjs:1352`（刷新 token 后写回）、`index.mjs:1371`（缓存模型 catalog）。

> **结论（可直接照抄的心智模型）**：插件的 client 面 ≈ 只有 `client.auth.set` 一个真正必需的调用，加可选 `client.app.log`。**账号不靠 client 读，而是宿主通过 `getAuth()` 参数注入**；其余一切靠模块内部状态 + 厂商 HTTP。

### 2.4 一个容易踩的并发坑

`opencode-qoder-auth/index.mjs:2622/2648/2683` 在 `client.auth.set` 之外**额外用内存 Set 记「这个 token 对已经轮换过了」**，注释理由是「save 可能失败，下一个请求不能花掉已经用过的 refresh token」。`opencode-cline-auth/index.mjs:886-890` 有同样注释。`源码`

→ 照抄经验：**单次性 refresh token（用一次就失效）必须用内存兜底 + 串行化**。mirasim 的做法是 `locked(fn)` 串行化整个轮换过程。`源码` `index.mjs:34-79` 区段

---

## 3. provider 注册

两条路，可以只用一条，也可以都用（mirasim 两条都用）。

### 3.1 路线 A：`config` hook（静态声明）

```js
config: async (cfg) => {
  cfg.provider ??= {}
  cfg.provider["tabbit"] ??= {
    name: "Tabbit",
    npm: "@ai-sdk/anthropic",            // ← 决定模型说哪种 API（见 3.3 对照表）
    api: "https://<上游>/v1",            // ← 请求去哪（除非 loader 的 baseURL 覆盖）
    models: {
      "tabbit-large": {
        name: "Tabbit Large",
        id: "tabbit-large-2026-09",      // 当 key ≠ API 认的 id 时才写
        limit: { context: 400000, output: 64000 },
        reasoning: true, tool_call: true,
        modalities: { input: ["text", "image"] },
        cost: { input: 3, output: 15, cache_read: 0.3 },  // 每百万 token 美元；套餐类省略
        variants: { low: {}, medium: {}, high: {} },      // reasoning 档位
      },
    },
  }
}
```
`文档`

要点：
- **必须 `??=`**，不能覆盖用户在 `plugins.json` 里配的 provider。`文档`
- 模型还能带 `provider: {npm, api}`（覆盖 provider 级）、`headers`、`options`、`disabled: true`（隐藏）。`文档`
- 若该 id 在 models.dev 有记录，magpie 会从 models.dev 起底（和 OpenCode 一样）。`文档`
- `源码` mirasim 的 config hook 里直接赋值（`config.provider[ID] = {...}`），照抄时建议改成 `??=` 更安全。

### 3.2 路线 B：`provider.models` hook（动态列模型）

```js
provider: {
  id: ID,
  async models(provider, { auth } = {}) {
    // provider.models 是 models.dev + config hook 给的列表（按 id 键）
    // 返回 Record<id, Model>
    return Object.fromEntries(kept.map(m => [m.id, runtimeModel(m, roster)]))
  },
}
```
- 签名：`models?(provider: ProviderV2, ctx: {auth?: Auth}) => Promise<Record<string, ModelV2>>`。`源码` `index.d.ts:164-170`
- magpie **对每个账号各调一次**，在该账号作用域、走该账号代理；每个账号只服务「为它列出」的模型。`文档`
- Model 是 OpenCode 的 Model 形状：`{ id, name, api:{id,url,npm}, limit:{context,input?,output}, capabilities:{reasoning,toolcall,attachment,input:{...}}, cost:{input,output,cache:{read,write}}, variants, release_date, status }`。`status:"deprecated"` 不显示。`文档`
- **magpie 额外读的字段**（OpenCode 不读）：`free: true`（**只有这个标志算免费**，绝不从 `rate` 推断）、`rate`（倍数，数字或 `"x0.5"`；`0` = 没给 ≠ 免费）、`rateWas`、`serviceTiers`（如 `["priority","ultrafast"]`）。`文档`
- `variants` 的键 = 该模型的 reasoning 档位。`文档`；`实测` `settings.json` 的 `modelEfforts` 会在插件给的档位之上再覆盖（例：`"mirasim/deepseek-flash": ["off","high","max"]`）。

**mirasim 的实测产出形状**（`源码` `index.mjs:1565-1594` 的 `runtimeModel`；`实测` 与 `~/.config/magpie/plugin-providers.json` 吻合）：
```js
{ id, providerID, name,
  api: { id, url, npm },
  status: "active", headers: {}, options: {},
  cost: { input:0, output:0, cache:{ read:0, write:0 } },
  limit: { context, output },
  capabilities: { temperature, reasoning, attachment, toolcall,
                  input:{text,image,audio,video,pdf}, output:{...}, interleaved },
  release_date: "",
  variants: { <level>: { reasoningEffort: <level> } } }
```
其中 `npm = family === "codex" ? "@ai-sdk/openai" : "@ai-sdk/anthropic"`。

### 3.3 API family 对照表（选错就全盘不通）

| npm | 说哪种 API | base URL 之后拼的路径 |
|---|---|---|
| `@ai-sdk/anthropic`、`@ai-sdk/google-vertex/anthropic` | Anthropic Messages | `/messages` |
| `@ai-sdk/openai`、`@ai-sdk/azure` | OpenAI Responses | `/responses` |
| `@ai-sdk/google` | Gemini | `/models/<id>:streamGenerateContent?alt=sse` |
| `@ai-sdk/github-copilot` | GPT-5+ 走 Responses，其余 chat completions | 两种 |
| **其他全部** | OpenAI Chat Completions | `/chat/completions` |

`文档`。**baseURL 优先级**：`loader.baseURL` > 模型的 `provider.api` > provider 的 `api` > AI SDK 包默认。`文档`
请求 body 里的 `model` = 模型的 API id（`id` 字段，没有就用 key）。`文档`

### 3.4 provider id 的取名规则（重要）

- 模型被 agent 叫成 `<id>/<model>`，`id` = `auth.provider`。`文档`
- **id 与 magpie 内置 / preset / magpie 自身撞名时，插件 provider 会被改名成 `<id>-plugin`**。`文档`；`实测` `magpie plugin` 输出中 `google-plugin` 就是这个现象（reference `docs/reference.md:1026-1060` 也写了）。
- 两个已安装插件签同一个 provider id 时，只有一个在服务：你挑的那个，否则最后添加的那个；`magpie plugin use <path> <provider>` 可以改。`文档`（reference 同段）
- → **给 Tabbit 挑一个只有自己用的 id**（例如 `tabbit`），别用 `openai`/`anthropic`/`google` 这类。

---

## 4. 反代钩子 `loader.fetch` 契约（= mirasim 的 `ask`）

### 4.1 两层

```js
auth: {
  provider: ID,
  async loader(getAuth, provider) {
    return {
      baseURL: "https://<上游>/v1",     // 优先级最高
      apiKey: "tabbit",                  // 按 AI SDK 包的方式发（见下）
      headers: { ... },                  // 加到每个请求
      async fetch(input, init = {}) {    // ← 反代核心
        return ask(input, init, getAuth)
      },
    }
  },
}
```
`源码` `index.d.ts:64` + mirasim `index.mjs:1458-1554`；`文档` loader 契约

`loader(getAuth, provider)` **每账号一次**，登录变化后重跑。`文档`

`apiKey` 的发送方式（由 AI SDK 包决定，不用你管）：Anthropic → `x-api-key`；Google → `x-goog-api-key`；其他 → `Authorization: Bearer`。api-key 登录时默认取存的那个 key。`文档`

### 4.2 `fetch(input, init)` 收到什么

| 参数 | 内容 |
|---|---|
| `input` | **完整 URL**（baseURL + 该 API 的路径），例如 `https://<上游>/v1/messages` |
| `init.method` | 通常 `POST` |
| `init.headers` | 按此顺序设置，后者覆盖前者：① apiKey 的 key header ② `loader.headers` ③ 网关的请求头 ④ `chat.headers` hook 加的 |
| `init.body` | 该 API 形状的 JSON **字符串**（非 UTF-8 时是 bytes）；`model` 是 API id，`stream` 是 agent 要的 |
| `init.signal` | agent 放弃时 abort |

`文档`

### 4.3 必须返回什么

- **必须返回一个 `Response`**。其 status / headers / body 会被**原样回传并按块流式**。`文档`
- **若你重写了流式 body，必须从 headers 里删掉 `content-length` 和 `content-encoding`**。`文档`
- mirasim 的实现：`ask(url, init, getAuth)` 会先**删掉入站的 `x-mirasim-*` / `x-api-key` / `authorization` 头**，再写入自己签的名，然后转发。`源码` `index.mjs:1408-1456`

### 4.4 错误处理约定（决定了「要不要让用户重新登录」）

| 你返回 | 宿主怎么读 |
|---|---|
| 非 2xx | 当作**厂商的答复**，网关按常规处理：限流 / 服务端错误 → 换下一个账号或模型；401 → 标记账号 |
| **403 或 404 + 厂商原话** | 正确做法，用于「这个账号不该用这个模型」。**别回 401**（会被读成登录失效） |
| 抛错 | = 请求失败，触发 failover |
| 响应头 `X-Magpie-Sign-In: expired` | 登录被拒（**不论状态码**）——厂商对登录失效回 403/502 时用这个 |
| 响应头 `X-Magpie-Sign-In: kept` | 账号保持原样（那个 401 是别的事） |
| 响应头 `X-Magpie-Sign-In: renewed` | 登录已续期，清除标记（**不论请求随后遇到什么**） |
| 抛 `Object.assign(new Error("..."), { signIn: "expired" })` | 和 `expired` 同效（`fetch` 和 `provider.models` 里都可以抛） |

`文档`。magpie 会在答复往下走之前**把这个头删掉**。`文档`

**401 的默认判定与特例**（`文档` 原文语义）：
- 默认 401 → 标记账号，成功 → 清除标记。
- 401 **没带** `X-Magpie-Sign-In`、且 body 只说模型不服务（`"model … not available"` / `model_not_found` / 「模型不支持」）而**完全没提** token/key/session/登录 → 读成 `kept`。
- 401 既点名模型**又**说 token 无效 → 仍然标记。

mirasim 的实现（`源码` `index.mjs:1302-1324`）：
- `errorResponse({status, message, signIn})` → 产出 OpenAI 形状 `{ error: { message, type:"mirasim_error", code: status } }` + 响应头 `X-Magpie-Sign-In`
- `signed(res, renewed)` → 给成功响应补 `X-Magpie-Sign-In: kept|renewed`
- `SignInGone` 类（带 `expired` bool）→ 401；其他错误 → 502

### 4.5 `chat.headers`（可选，跨轮次稳定的会话头）

```js
"chat.headers": async (input, output) => {
  if (input.model.providerID === "tabbit") output.headers["x-tabbit-session"] = input.sessionID
}
```
`input.sessionID` 是 magpie 的会话 id，**跨轮次稳定** → 适合放厂商的 session / cache 键。`文档`

---

## 5. 登录流程契约

### 5.1 三种方法

```js
methods: [
  // ① 纯 API key
  { type: "api", label: "Tabbit API key (tabbit.ai/keys)", placeholder: "sk-tabbit-…" },
  // ② oauth，浏览器回调
  { type: "oauth", label: "Tabbit (browser)", prompts: [...], authorize: browserSignIn },
  // ③ oauth，粘贴验证码
  { type: "oauth", label: "Tabbit (email code)", prompts: [...], authorize: emailSignIn },
]
```

- `{type:"api"}` **没有** `authorize` 时：原样存成 `{type:"api", key, metadata?}`；`prompts` 的答案进 `metadata`。`文档`
- `{type:"api", label, placeholder}`：`label` 是 key 输入框的标题，`placeholder` 是框内灰字提示（也是 `magpie plugin login` 里问题后的提示）。`文档`（reference）
- `{type:"oauth"}` 的 `prompts` / `authorize` 见下。

### 5.2 `authorize(inputs)` 返回什么

OpenCode 权威类型（`源码` `index.d.ts:126-163`）：

```ts
type AuthOAuthResult = {
  url: string
  instructions: string
} & (
  { method: "auto"; callback(): Promise<Success | {type:"failed"}> } |
  { method: "code"; callback(code: string): Promise<Success | {type:"failed"}> }
)
```
`Success` = `{ type:"success"; provider?: string } & ({ refresh, access, expires, accountId?, enterpriseUrl? } | { key, metadata? })`

- `url`：magpie **会自动打开**它（浏览器）。
- `instructions`：显示给用户看。
- `method:"auto"`：`callback()` 无参，**你自己 resolve**（典型做法：本地起 loopback HTTP 服务器等回调）。
- `method:"code"`：`callback(code)` 收用户粘贴的验证码。
- 结果里的 `provider: "other-id"` 可以把登录存到**本插件登录的另一个 provider**。`文档`
- 失败结果上的 `error` 是 **magpie 自有字段**（≤500 字符，用户会看到原因）；OpenCode 类型里 `failed` 没有 `error`。`文档`

### 5.3 mirasim 的两个真实实现（照抄模板）

**`browserSignIn(inputs)`**（`源码` `index.mjs:1127-1198`）：
在 `127.0.0.1` 随机端口起本地 `createServer`，监听 `/oauth/callback`，返回
```js
{ url: login.href,
  instructions: "Sign in to Mirasim in the browser.",
  method: "auto",
  callback: () => done }
```

**`emailSignIn(inputs)`**（`源码` `index.mjs:1202-1224`）：
```js
{ url: "",
  instructions: "...",
  method: "code",
  async callback(code) { /* 校验 code，换 token */ } }
```

> **回答背景问题：「browserSignIn 是怎么和宿主交互的？」**
> **不是**宿主提供 UI 或浏览器通道——插件**自己在 `127.0.0.1` 上起一个 loopback HTTP 服务器**收回调，只把 `url` 和 `instructions` 交给宿主去「打开 + 显示」。`源码` 实锤（`createServer`）+ `文档`（`url` 由 magpie 打开）。

### 5.4 `prompts` 结构

```js
[{ type: "select" | "text" | "password",   // "password" 是 magpie 自有；OpenCode 只有 text/select
   key, message,
   options: [{ label, value, hint? }],     // select 用
   placeholder,                            // text 用
   when: { key, op: "eq" | "neq", value }, // 条件显示
   condition: (inputs) => boolean,         // 已废弃，用 when
   validate: (v) => string | undefined }]
```
`文档`；`源码` `index.d.ts:65-124`

- 按顺序问，每个只在条件成立时问。`文档`
- **`inputs` 只传给带 `prompts` 的方法**；没有 `prompts` 的方法收到 `undefined`（和 OpenCode TUI 的调法一致）；OpenCode CLI 传的是空对象 `{}`。`文档`

### 5.5 登录成功后写回什么（记录字段结构）

magpie 存成 `{type:"oauth", refresh, access, expires, …你返回的其余字段原样保留在旁边}`。`文档`

**mirasim 的 `successWith` 返回**（`源码` `index.mjs:1071-1122`）：
```js
{ type: "success", provider: ID,
  access, refresh, expires,
  accountId?, email?, plan?, planExpiresAt?,
  deviceKey, models, roster }
```
**实测落盘结果**（`~/.config/magpie/plugin-auth.json` 的 `mirasim` 键）字段完全吻合：
```
type, refresh, access, expires, accountId, email, plan, planExpiresAt, deviceKey, models, roster
```
→ **结论：你返回的任意自定义字段都会被 magpie 存下来**（OpenCode 的类型只声明了 `refresh/access/expires/accountId/enterpriseUrl`，所以自定义字段在 OpenCode 下**可能丢**——见 §9 差异）。

### 5.6 多账号与覆盖规则

| 规则 | 内容 |
|---|---|
| 存储位置（magpie） | `~/.config/magpie/plugin-auth.json`（0600），顶层 `{ <providerId>: <record> }` |
| 存储位置（OpenCode） | `~/.local/share/opencode/auth.json`（0600），形状 `{ <providerId>: Auth }`；`实测` 本机只有 `opencode-go` 一个键 |
| 账号键 | 第一个账号用 provider id；后续用 `id#xxxxxx`（`实测` 例：`qoder#0650h6`） |
| 显示名 | `accountId` > `metadata.email` > `email` |
| 重登覆盖同账号的条件 | 两边都有 `accountId` 且相同；两边都有 `uid` 时 `uid` 也必须相同；都没有 id 时靠相同 secret 匹配；否则**新建**账号 |
| 保存的写法 | `client.auth.set({path:{id:"tabbit"}, body})` 存回**当前作用域账号** → 按拿到的 auth 存，**别用模块级变量按 provider 键存** |

`文档`；`实测` plugin-auth.json

---

## 6. magpie 侧的反代机制（插件在链路里的位置）

### 6.1 magpie 本体是什么

**magpie 是一台本地网关 + 多 agent 配置器**，不是插件市场。`文档`/`实测`：

- 网关监听 **`127.0.0.1:3425`**（`MAGPIE_ADDR` 可改）。`实测` `lsof` 确认 `magpie` 进程 LISTEN `*:3425`；`文档` reference `docs/reference.md:2025`
- 网关**同时说四种 API 并互相翻译**：OpenAI Chat、OpenAI Responses、Anthropic Messages、Gemini —— 流式、工具调用、reasoning 都含。`文档` README 第 97 行
- 任何「接受 base URL」的客户端都能用：
  ```sh
  export OPENAI_BASE_URL=http://127.0.0.1:3425/v1     OPENAI_API_KEY=magpie
  export ANTHROPIC_BASE_URL=http://127.0.0.1:3425     ANTHROPIC_API_KEY=magpie
  export GOOGLE_GEMINI_BASE_URL=http://127.0.0.1:3425 GEMINI_API_KEY=magpie
  ```
  `文档` README 第 90-92 行；reference `docs/reference.md:2166-2168`
- `实测` 本机 `GET http://127.0.0.1:3425/` 返回：
  ```json
  {"apis":["/v1/chat/completions","/v1/responses","/v1/messages","/v1/systemone",
   "/v1beta/models/{model}:generateContent","/v1/images/generations","/v1/images/edits",
   "/v1/videos","/v1/embeddings","/v1/rerank","/v1/audio/transcriptions","/v1/audio/translations",
   "/v1/audio/speech","/v1/magpie/quotas","/v1/magpie/quotas/history","/v1/magpie/usage",
   "/v1/magpie/usage/requests","/v1/magpie/route","/v1/magpie/trace","/v1/magpie/mcp",
   "/mcp/magpie/web-search","/mcp/magpie/vision","/mcp/magpie/image","/mcp/magpie/browser",
   "/mcp/magpie/tools","/mcp/magpie/hub","/mcp/magpie/hub/{agent}"],
   "models":91,"name":"magpie","pid":79660,"serves":"app","version":"0.1.2519","window":true}
  ```
  （`/health` 返回 404——别拿它探活，用 `/`。）

### 6.2 完整链路（插件在哪一环）

```
agent（claude / codex / opencode / dsh / …）
  │  模型名：<provider>/<model>  或  group/<name>  或  magpie/<provider>/<model>
  ▼
magpie 网关  127.0.0.1:3425        ← 同时说 4 种 API 并翻译
  │  ① 解析模型名 → provider + 账号（affinity 复用上次的账号）
  │  ② 路由组 group/* → 按 smart | order | rotate 挑成员
  │  ③ 选中账号后，走该账号的代理
  ▼
AI SDK（按 provider 的 npm 选包）
  │  baseURL / apiKey / headers 来自 loader
  ▼
插件的 loader.fetch(input, init)     ← ★ 插件就在这一环
  │  签名 / 换 header / 转发
  ▼
厂商上游（Tabbit 的 AI 订阅接口）
```
`文档` README 的架构图说明（第 101 行原话：`your agents send requests to the magpie gateway at 127.0.0.1:3425, which routes them through routing groups and plugins to your API keys, subscriptions and local models`）+ `文档` plugins 页 loader/fetch 契约 + `实测` `routing/*.jsonl`

**一句话**：插件 = **provider 的实现**（登录 + 列模型 + 发请求）；magpie = **网关 + 路由 + 账号池 + 用量统计**。插件**不需要**自己起 HTTP 服务器对外，也**不需要**实现 OpenAI/Anthropic 兼容层——那都是 magpie 干的。

### 6.3 路由组与失败转移（决定了插件该抛什么错）

路由组 = 「多个模型，agent 当成一个用」，如 `group/daily-coding`。网关在每个成员的 key/账号之间分散请求：`文档` README 第 174-176 行

| 模式 | 行为 |
|---|---|
| `smart` | 在有剩余额度的订阅里，挑**最早重置**的那个用（少浪费） |
| `order` | 按顺序用第一个，答不了再下一个 |
| `rotate` | 每轮换下一个成员 |

`实测` 本机 2026-11-01 的一条路由记录（`~/.config/magpie/routing/2026-11-01.jsonl`）：
```json
{"agent":"dsh","session":"57d62e71-…","model":"group/deepseek-v4-1-flash","effort":"max",
 "provider":"raccoon",
 "group":{"id":"deepseek-v4-1-flash","routing":"rotate",
          "members":["raccoon/sn-…","modelscope/…","loomy/DeepSeek-V4.1-Flash","qoder-cn/dfmodel", …]},
 "affinity":{"mode":"","turn":5,"within":true,"last":"loomy@198****4398","kept":true,"why":"turn"},
 "usage":[{"provider":"loomy","model":"DeepSeek-V4.1-Flash","in":1239,"out":701,
           "cache_read":384768,"reasoning":422}]}
```
→ 两条插件必须遵守的推论：
1. **插件抛错 = 该账号/模型失败 → 网关换下一个**；所以「这个账号不该用这个模型」要**抛错或回 403/404**，回 401 会误伤整个账号。`文档`
2. `affinity` 说明网关会尽量把同一会话钉在同一账号（吃厂商的 prompt cache）——所以插件**不要把账号状态存在模块级变量里按 provider 键**。

`文档` reference 另有 `affinity.json`「哪个 key/账号答了哪次会话，重启也保持」。`实测` reference `docs/reference.md:3394+`

### 6.4 magpie 本机的关键文件（排查用）

| 文件 | 内容 |
|---|---|
| `~/.config/magpie/plugins.json` | 已装插件 spec 列表（`实测` 18 项，含本地路径 `/Users/tree/Documents/magpie-mirasim-plugin`） |
| `~/.config/magpie/plugin-auth.json` | 插件登录记录（0600）。顶层 `{ <providerId>: <record> }`，多账号 `id#xxxxxx` |
| `~/.config/magpie/plugin-providers.json` | 插件上次列出的 provider + models（`实测` 24 项；每项 `{id, spec, name, npm, api, methods, usage, options, signedIn, authType, accountId, models, accounts, icon}`；**`methods` 只存 `{type,label}`，`prompts`/`authorize` 不落盘**） |
| `~/.config/magpie/routing/<date>.jsonl` | 每天的路由尝试记录（见 6.3） |
| `~/.config/magpie/affinity.json` | 会话 ↔ 账号的黏着记录 |
| `~/.config/magpie/quotas.json` | 各账号最近一次上报的额度 |
| `~/.config/magpie/usage.jsonl` | 每请求一行（Usage 页数据源） |
| `~/.config/magpie/applied.json` | magpie 给各 agent 写进去的配置（`实测` 形如 `model: "magpie/<provider>/<model>"`） |
| `~/.config/magpie/plugin-checkin.json` | 签到记录，键 `<provider>\|<accountId>`，字段 `day, at, outcome, credit, streak?, msg?, claimed?` |

`实测` + `文档` reference `docs/reference.md:3394-3470`（Files 一节，权威清单）

### 6.5 命令行（本机实测可用）

二进制不在 PATH 里：`/Applications/magpie.app/Contents/MacOS/magpie`（`实测` v0.1.2519，`com.yetone.magpie`）。常用：

```sh
magpie plugin                    # 插件列表：各自的 provider、模型数、登录状态
magpie plugin add <name|path|git spec>
magpie plugin login <provider>
magpie plugin logout <provider>
magpie plugin off/on <spec>
magpie plugin use <path> <provider>   # 两个插件抢同一 id 时指定谁生效
magpie provider test <id> [model]     # 每种 API 发一个极小请求，带延迟
magpie quota                          # 跑 usage hook
magpie providers                      # 列出 provider: host, key, models, 谁在用
```
`实测`；`文档` README 第 208-216 行 + reference `docs/reference.md:1026-1060, 346`

**沙箱测试法**（官方给的做法，强烈建议照抄——不污染你自己的配置）：`文档`
```sh
sb=$(mktemp -d)
m() { env HOME=$sb XDG_CONFIG_HOME=$sb/.config XDG_CACHE_HOME=$sb/.cache MAGPIE_ADDR=127.0.0.1:3499 magpie "$@"; }
m plugin add ./opencode-tabbit-auth </dev/null
m plugin --json      # 插件列出的东西：methods、accounts、models、加载错误
m plugin login tabbit
m provider test tabbit
m quota
m plugin logout tabbit
```
加载失败的插件在 `magpie plugin` 里说明原因；hook 报错和插件的所有 print 都以 `plugin: …` 出现在输出里。`文档`

### 6.6 宿主实际会调用哪些钩子（别白写）

**只有这些**：`config`、`auth`（`methods` / `loader` / `usage` / `refresh` / `checkin`）、`provider.models`、`chat.headers`。`文档`

**插件的其他钩子不会被调**：`tool`、`event`、`chat.params`、`tool.execute.*`、`chat.message`、`permission.ask` …（工具由 agent 自己跑）。`文档`
→ 想加自定义工具，别指望 magpie 走插件的 `tool` 钩子。

---

## 7. OpenCode 侧 vs magpie 侧

### 7.1 OpenCode 怎么发现和加载插件

| 方式 | 细节 |
|---|---|
| 本地目录 | `.opencode/plugins/`（项目级）、`~/.config/opencode/plugins/`（全局），启动时自动加载 |
| npm 包 | `opencode.json` 的 `"plugin": ["pkg", "@scope/pkg"]`；类型是 `Array<string \|[string, PluginOptions]>` |
| 安装器 | npm 插件用 **Bun** 在启动时装，缓存在 `~/.cache/opencode/node_modules/` |
| 加载顺序 | 全局 config → 项目 config → 全局 plugin 目录 → 项目 plugin 目录；同名同版本 npm 包只加载一次，但「本地插件」和「同名 npm 插件」会被分别加载 |

`文档` https://opencode.ai/docs/plugins/ ；类型 `源码` `index.d.ts:48-51`
`实测` 本机：`~/.config/opencode/package.json` 只声明 `@opencode-ai/plugin@1.18.27`；`opencode.jsonc` 里**没有** `plugin` 字段，只有 `mcp` 和 `provider`；`~/.config/opencode/plugins/` 下只有一个 orca 状态插件。

### 7.2 同一份代码要兼容两边：差异清单

| 项 | OpenCode（v1.18.27 类型） | magpie 0.1.2519 | 影响 |
|---|---|---|---|
| `auth.usage` / `auth.refresh` / `auth.checkin` | **类型里没有** → 忽略 | 有 | 这三个是 magpie 专属；写在对象里对 OpenCode 无害，但**别指望它跑** |
| `config` hook 签名 | `config?(input: Config) => Promise<void>`（就地改） | 同（+ 明确要求 `??=`） | 一致 |
| `prompts` 的 `type` | 只有 `text` / `select` | 多一个 **`password`**（不显形） | 想兼容两边就用 `text` + `validate` |
| 登录结果的自定义字段 | 类型只声明 `refresh/access/expires/accountId/enterpriseUrl` | **你返回的任意字段都保留** | mirasim 的 `deviceKey`/`models`/`roster` 在 magpie 下能存，**OpenCode 下未确认会不会被裁掉** |
| 失败结果的 `error` | 类型里 `failed` **没有** `error` | 有（≤500 字符，展示给用户） | 兼容写法：`failed` 里带上 `error`，OpenCode 忽略即可 |
| `X-Magpie-Sign-In` 响应头 | 不识别 | 识别 | 加上无害 |
| `magpie.*` 字段（`package.json`） | 忽略（所以加进去安全） | `icon` / `name` / `maxConcurrency` | 可以放心加 |
| client 面 | 完整 OpenCode SDK | 只有 `auth.set/remove`、`app.log`、`tui.showToast`、`config.get` 有真实行为，**其他返回 `{data: undefined}`** | 只用这几个 |
| 账号存储文件 | `~/.local/share/opencode/auth.json` | `~/.config/magpie/plugin-auth.json` | 插件不用管，宿主管 |
| 登录驱动 | `authorize()` 的 `callback` 由 TUI/CLI 驱动 | 由 magpie 驱动（自动开 url） | 插件代码不用区别对待 |
| 交付形态 | 单个 JS/TS 文件丢目录即可 | `magpie plugin add <npm 名 / git spec / 本地文件夹>` | **一个模块两边都能跑** |

`源码` `@opencode-ai/plugin/dist/index.d.ts` 全文；`文档` usemagpie.ai/docs/plugins + https://opencode.ai/docs/plugins/ ；`实证` magpie README 第 168 行原话：**「Any OpenCode auth plugin or pi package」**；reference `docs/reference.md:1026`：**「A subscription magpie doesn't sign in to itself can come from an OpenCode provider plugin … the npm packages OpenCode users install to sign in to a plan (their `auth` hook) … work in magpie as they do there」**

> 换句话说：**magpie 不做自己的插件标准**。写 OpenCode 的 provider 插件就是写 magpie 插件；magpie 只是额外多认几个可选钩子。这也是为什么范本 `opencode-mirasim-auth` 的 `keywords` 里同时有 `opencode-plugin` 和 `magpie`。

---

## 8. 照抄清单：新建一个同类插件，最小必须实现什么

### 8.1 文件清单（最小 4 个）

```
opencode-tabbit-auth/
├── package.json        # 必须
├── index.mjs           # 必须（单文件全装）
├── README.md           # 建议（magpie 插件页会显示它）
└── test.mjs            # 建议（测 _internal）
```

`package.json` 最小形状（`源码` 范本 package.json）：
```json
{
  "name": "opencode-tabbit-auth",
  "version": "0.1.0",
  "type": "module",
  "main": "./index.mjs",
  "exports": "./index.mjs",
  "files": ["index.mjs", "README.md"],
  "keywords": ["opencode", "opencode-plugin", "magpie", "tabbit"],
  "magpie": { "icon": "data:image/svg+xml;base64,<...>", "name": "Tabbit" }
}
```
- `magpie.icon`：≤1MB 的 `https://` 图 URL 或 `data:image/…`；PNG/JPEG/GIF/WebP/ICO/SVG。`文档`
- `magpie.name`：≤80 字节，只影响 Installed 行的显示名。`文档`
- `keywords` 决定 npm 搜索能不能找到（搜 `<query> opencode`，展示名字或 keywords 含 `opencode` 且含 `auth`/`plugin`/`provider` 的包）。`文档`

### 8.2 最小骨架（可直接开工的 `index.mjs`）

```js
// opencode-tabbit-auth — 把 Tabbit 的 AI 订阅反代成标准 provider
const ID = "tabbit"                    // ← 只给自己用的 id，别撞内置
const ANTHROPIC = "@ai-sdk/anthropic"  // ← 按 Tabbit 上游实际说的 API 选（见 §3.3）
const OPENAI = "@ai-sdk/openai"
const UPSTREAM = "https://<上游 host>" // ← 待确认，见 §9.3

// ---------- 工具 ----------
const locked = (() => {                 // 单次性 refresh token 必须串行
  let tail = Promise.resolve()
  return (fn) => (tail = tail.then(fn, fn))
})()

function errorResponse({ status, message, signIn }) {
  const headers = { "content-type": "application/json" }
  if (signIn) headers["X-Magpie-Sign-In"] = signIn
  return new Response(
    JSON.stringify({ error: { message, type: "tabbit_error", code: status } }),
    { status, headers })
}

// ---------- 反代核心：宿主每次请求都走这里 ----------
async function ask(url, init, getAuth) {
  const cred = await getAuth()
  try {
    return await forward(url, init, cred)        // 转发 + 签名，见 §4
  } catch (e) {
    if (e instanceof SignInGone) return errorResponse({ status: 401, message: e.message, signIn: "expired" })
    return errorResponse({ status: 502, message: String(e?.message || e) })
  }
}
class SignInGone extends Error {}

// ---------- 登录 ----------
async function browserSignIn(inputs) { /* 起 127.0.0.1 loopback，见 §5.3 */ }

// ---------- 插件 ----------
export async function TabbitAuthPlugin({ client }) {
  return {
    // ① 声明 provider（必须）
    async config(config) {
      config.provider ??= {}
      config.provider[ID] ??= {                  // ← 必须 ??=
        name: "Tabbit", npm: ANTHROPIC, api: UPSTREAM + "/v1",
        models: { /* 静态兜底列表 */ },
      }
    },

    // ② 登录 + 反代（必须）
    auth: {
      provider: ID,
      async loader(getAuth) {
        const a = await getAuth()
        return {
          baseURL: UPSTREAM + "/v1",
          apiKey: "tabbit",
          async fetch(input, init = {}) { return ask(input, init, getAuth) },
        }
      },
      methods: [
        { type: "oauth", label: "Tabbit (browser)", authorize: browserSignIn },
        { type: "api",   label: "Tabbit API key",  placeholder: "sk-tabbit-…" },
      ],
      // 可选增强：usage / refresh / checkin（magpie 专属）
    },

    // ③ 列模型（必须）
    provider: {
      id: ID,
      async models(provider, { auth } = {}) {
        if (!auth) return {}                      // 未登录：返回空
        try {
          const raw = await listModels(auth)
          return Object.fromEntries(raw.map((m) => [m.id, runtimeModel(m)]))
        } catch (e) {
          if (isExpired(e)) throw Object.assign(new Error("Tabbit 登录已失效，请重新登录"), { signIn: "expired" })
          return provider.models                   // 兜底：返回未变的那份 → magpie 保留上次列表
        }
      },
    },
  }
}

// ④ 测试用的内部函数：绝不散着 export
export const _internal = { ask, errorResponse, runtimeModel, browserSignIn, locked }
```

### 8.3 必须实现的 checklist

- [ ] `package.json`：`type:module` + `main`/`exports` 指向入口 + `keywords` 含 `opencode`/`opencode-plugin`
- [ ] 模块导出**一个** async 函数，其余 helper 收进 `_internal`
- [ ] `auth.provider` = 一个不撞名的 id
- [ ] `auth.methods[]`：至少一个（`{type:"api"}` 最省事；要浏览器登录就 `{type:"oauth", authorize}`）
- [ ] `auth.loader` 返回 `{baseURL, apiKey, fetch}`
- [ ] `loader.fetch(input, init)` **返回 `Response`**；重写流式 body 时删掉 `content-length` / `content-encoding`
- [ ] `provider.models` 返回 `Record<id, Model>`；登录失效抛 `{signIn:"expired"}`
- [ ] `config` hook 用 `??=` 声明 provider + npm family
- [ ] 登录失效的响应带 `X-Magpie-Sign-In: expired`（不是 `kept`/`renewed` 时）；
- [ ] 「账号不该用这个模型」→ 403/404 + 原话，**不要 401**
- [ ] 单次性 refresh token → `locked()` 串行 + 内存兜底
- [ ] `client.auth.set` 调用前判存在性
- [ ] `_internal` 挂上可测函数，`bun test` 能跑

**可选增强**（按需，magpie 专属，OpenCode 忽略）：`auth.usage`（额度展示 + 参与路由）、`auth.refresh` + `refreshLead`（提前续期）、`auth.checkin`（每日签到）、`chat.headers`（会话黏着头）、`magpie.maxConcurrency`（每账号并发上限 1..1000）。

---

## 9. 差异点：Tabbit vs Mirasim

> **前提说明**：本节里「Mirasim 侧」全部有实据（源码/实测）；**Tabbit 上游协议本文没有任何已确认事实**——本机只探到 Tabbit 是个 Chromium 浏览器（`/Applications/Tabbit.app`，`com.tabbit-ai.Tabbit`），`tabbit-cli` 是浏览器自动化 CLI（子命令 `create/finish/tabs/claim/resume/nodejs/receipt/resource/diagnose`），**不含 AI 认证入口**；Tabbit 的 Chromium profile（`~/Library/Application Support/Tabbit/Default`）里只出现 `web.tabbit.ai`、`www.tabbit.com` 两个域名，**没有 AI API host 的痕迹**。所以下面「Tabbit 列」凡未验证的都标 `未确认`。`实测`

### 9.1 分层判断：哪些能原样复用（不受上游协议影响）

| 层 | 复用性 | 说明 |
|---|---|---|
| **模块形态**（ESM + 单导出 + `_internal`） | ✅ 原样 | 上游是什么协议都一样 |
| **`package.json`**（含 `magpie.*` 字段、keywords） | ✅ 原样 | 只改 name/icon |
| **`config` hook 骨架**（`??=` 声明 provider + npm + api） | ✅ 原样 | 只改 id/name/npm/api |
| **`provider.models` 骨架**（每账号调一次、`Record<id,Model>`、`{signIn:"expired"}` 兜底、`fellBack`） | ✅ 原样 | 只换「怎么拿到模型列表」 |
| **`loader` 骨架**（返回 baseURL/apiKey/fetch） | ✅ 原样 | |
| **`ask` 的骨架**（拿 cred → 转发 → 包错误） | ✅ 骨架原样 | 中间「怎么签名/换 header」必须重写 |
| **错误映射**（`X-Magpie-Sign-In`、403/404 vs 401） | ✅ 原样 | 这是宿主的约定，与厂商无关 |
| **`locked()` 串行化** | ✅ 原样 | 只要厂商的 refresh token 是一次性的就需要 |
| **`errorResponse` / `signed`** | ✅ 原样 | 可整段抄 |

### 9.2 必须重写的部分（按「Mirasim 怎么做」逐项对）

| 功能 | Mirasim 的做法（有实据） | Tabbit 要怎么做 |
|---|---|---|
| **请求签名** | 自签 `x-mirasim-*` 头；入站同类头 + `authorization` + `x-api-key` 全删再写（`源码` `index.mjs:1408-1456`） | **未确认**。若 Tabbit 是纯 Cookie/Bearer 就整段删掉；若它有自己的签名（设备指纹/时间戳）就要重写。**验证法**：用 `tabbit-cli` 或 CDP 抓 Tabbit 自己发起的一次 AI 请求，看完整请求头 |
| **认证载体** | `refresh`/`access` + `deviceKey`（自造签名密钥） | **未确认**。若是 Cookie → 存 `{type:"api", key: <cookie 串>}` 或 `{type:"oauth", ...}` 并把 cookie 塞进 `loader.headers`；若是 Bearer token → `authorization`。**验证法**：看 Tabbit profile 的 `Cookies` 库 / Local Storage 里有没有 token 域 |
| **模型列表来源** | `GET /v1/models` + `/v1/model-roster`（`源码` 常量区 `index.mjs:34-79`） | **未确认**。若 Tabbit 不暴露模型列表 → 直接**硬编码**在 `config` hook 的 `models` 里（config hook 本来就支持静态声明），`provider.models` 可以退化成返回 `provider.models`（即原样透传） |
| **API dialect** | `@ai-sdk/anthropic`，走 `/messages`（Relay 是 Anthropic Messages 形状） | **未确认（最关键）**。必须抓包看 Tabbit 说的是 OpenAI Chat / Responses / Anthropic / Gemini 哪种，再定 `npm`。选错全盘不通（见 §3.3） |
| **流式格式** | Anthropic SSE，插件只转发不重写 → 不用处理 | **未确认**。若 Tabbit 用了非标准 SSE（比如自己包一层 JSON 行）→ 必须在 `ask` 里重写流，并**删掉 `content-length` / `content-encoding`**（`文档` 硬要求） |
| **额度上报** | `GET /v1/limits` → `{windows:[...]}`（`源码` `index.mjs:1377-1402`） | **未确认**。没有就不实现 `auth.usage`（它是可选的） |
| **登录方式** | 两条：浏览器 OAuth（本地 loopback 收回调）+ 邮箱验证码（`源码` `index.mjs:1127-1224`） | 取决于 Tabbit：① 有 OAuth 页 → 抄 `browserSignIn`（loopback server 那段可原样抄）；② 只能从浏览器抠 cookie → 用 `{type:"api"}` 方法让用户粘贴 cookie/token，**最省事**；③ 有设备码 → 抄 `emailSignIn` 的 `method:"code"` 形状 |
| **API family 运行时切换** | 按模型 `family==="codex"` 决定 `OPENAI` / `ANTHROPIC`（`源码` `runtimeModel`） | 若 Tabbit 只有一个上游就写死；多上游才需要这套 |
| **多账号** | `deviceKey` + `accountId`（`源码` `successWith`） | 看 Tabbit 有没有稳定的账号标识（邮箱/uid）。没有就让 magpie 按「相同 secret」规则处理（`文档`） |

### 9.3 Tabbit 协议怎么查（建议顺序）

1. **抓一次真实请求**（最直接）：用 `tabbit-cli` 或 Chrome DevTools 连 Tabbit 的 CDP，在 Tabbit 里跑一次 AI 对话，记录 `请求 URL / 方法 / 全部请求头 / body / 响应 Content-Type / SSE 帧格式`。
   → 这一步能同时定掉 §9.2 里的「dialect」「认证载体」「签名」「流式格式」四项。
2. **找模型列表接口**：同样抓包看有没有 `/models` 类请求；没有就在 `config` hook 里硬编码。
3. **确认账号标识**：登录响应里找 `uid`/`email`/`accountId` —— 它决定 magpie 能否把重登归到同一账号（`文档` 的覆盖规则）。
4. **确认 token 是否一次性**：看 refresh 之后旧的 refresh token 是否失效。是一次性 → 必须 `locked()` + 内存兜底（§2.4）。
5. **先用最小插件打通再说**：先只实现 `{type:"api"}` 方法（用户粘贴 token）+ 硬编码模型 + `ask` 纯转发，跑通 `magpie provider test tabbit` 再逐步加 `usage`/`refresh`/`checkin`。

### 9.4 一个现成的省事路径

如果 Tabbit 的 AI 端点就是标准 OpenAI 或 Anthropic 兼容接口 + 一个静态 token/cookie，那么**根本不需要写签名逻辑**：

- 用 `{type:"api"}` 登录方法直接存 key/cookie；
- `config` hook 里硬编码模型列表；
- `ask` 里只做「删掉入站 authorization → 换成 Tabbit 的 → fetch 转发」；
- `provider.models` 直接返回 `provider.models`（透传）。

这时插件的体量大概是 mirasim 的 1/10——**这也是为什么先做第 1 步抓包再动手**。

---

## 10. 未确认项清单（按影响排序）

| # | 未确认的事 | 影响 | 建议怎么验证 |
|---|---|---|---|
| 1 | **Tabbit 的 AI 上游 URL + API dialect**（OpenAI Chat / Responses / Anthropic / Gemini） | 决定 `npm` 和 `config.api`，选错全盘不通 | 抓一次真实对话请求（§9.3 步骤 1） |
| 2 | **Tabbit 的认证载体**（Cookie / Bearer / 自定义签名） | 决定登录方法类型 + `ask` 里怎么写 header | 同上，看请求头；再看 profile 里有没有 token 域 |
| 3 | **Tabbit 有没有独立签名机制** | 决定是否要重写 `ask` 的核心 | 对比两次请求：除时间戳外有无变化的签名字段 |
| 4 | **Tabbit 的流式格式是否标准 SSE** | 决定 `ask` 要不要重写 stream（并删 `content-length`） | 看响应的 Content-Type 和前几帧原始字节 |
| 5 | **Tabbit 的模型列表接口是否存在** | 决定 `provider.models` 是动态还是硬编码兜底 | 抓包找 `/models` 类请求；找不到就硬编码 |
| 6 | **Tabbit 的额度接口** | 只影响 `auth.usage`（可选功能） | 抓包找 limits/quota 类请求 |
| 7 | **OpenCode 会不会裁掉登录结果里的自定义字段**（如 mirasim 的 `deviceKey`） | 影响同一份代码在 OpenCode 下能否带自定义状态 | 在 OpenCode 里登录一次，读 `~/.local/share/opencode/auth.json` 看字段是否保留 |
| 8 | **OpenCode 侧的 `provider.models` / `config` hook 的确切调用时机** | 影响多账号行为 | 读 `@opencode-ai/plugin` 对应版本的 `dist/index.d.ts`（本机 v1.18.27 已确认有这两个类型）；或看 OpenCode 源码 |
| 9 | **`provider.models` 的 `fellBack` 兜底在当前 magpie 版本的准确行为** | 影响登录过期时的降级 | 官方文档有描述（`list[Symbol.for("magpie.fellBack")] = true`），可用沙箱实测确认 |
| 10 | `magpie --version` 与 `plugin` 子命令的完整参数（如 `--json` 输出 schema） | 只影响调试便利 | `magpie plugin --help`；本机 `magpie plugin list` 已验证可用 |
| 11 | magpie 文档里提到的 `magpie.maxConcurrency` 是否有上限外的其他约束 | 低 | 文档说 1..1000，未实测 |

---

## 附：证据文件索引

| 来源 | 位置 |
|---|---|
| magpie 官方插件规范（权威） | https://usemagpie.ai/docs/plugins |
| magpie README（网关/路由组/插件定位） | https://github.com/yetone/magpie `README.md` 第 90-92、97、101、168、174-176、208-216 行 |
| magpie Reference（插件作者 / Files / CLI） | https://github.com/yetone/magpie `docs/reference.md` 第 1026-1125、3394-3470 行 |
| OpenCode 插件文档 | https://opencode.ai/docs/plugins/ |
| OpenCode 插件权威类型 | `/Users/tree/.config/opencode/node_modules/@opencode-ai/plugin/dist/index.d.ts`（v1.18.27） |
| OpenCode SDK 类型 | `/Users/tree/.config/opencode/node_modules/@opencode-ai/sdk/dist/gen/types.gen.d.ts`、`gen/sdk.gen.d.ts` |
| 范本插件 | `/Users/tree/Documents/magpie-mirasim-plugin/index.mjs`（1624 行） |
| 社区插件（13 个 hooks/调用点普查） | `~/.config/magpie/plugins/node_modules/@magpie-community/opencode-*-auth/index.mjs` |
| magpie 本机运行实况 | `/Applications/magpie.app/Contents/MacOS/magpie`（v0.1.2519）、`http://127.0.0.1:3425/`、`~/.config/magpie/` |
