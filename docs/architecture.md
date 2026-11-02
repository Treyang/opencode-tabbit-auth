# 架构

> v0.9.6：M4（固定 room + 附件上下文）＋ 增量超限走附件（v0.9.5）已落地，下图含会话池与上传链路。

## 整体链路

```mermaid
flowchart TB
    subgraph Client["调用方"]
        DSH["DSH / 任意 OpenAI 客户端"]
        CURL["curl / 脚本"]
    end

    subgraph Magpie["magpie 网关 127.0.0.1:3425"]
        Router["/v1/chat/completions"]
        Host["插件宿主 bun 进程<br/>host-*.js"]
    end

    subgraph Plugin["opencode-tabbit-auth / index.mjs"]
        Auth["auth：登录态<br/>从 plugin-auth.json 读 cookie"]
        Cfg["config：注册 provider<br/>npm = @ai-sdk/openai-compatible"]
        Fetch["loader.fetch：拦截请求<br/>OpenAI 协议 → Tabbit 协议"]
        Sess["SessionStore 会话池<br/>指纹(前 32 位 hex) → roomId<br/>20 房间 / TTL 12 小时 / LRU"]
        Prep["prepare(attempt) 分流<br/>首轮全量 / 后续轮增量 / 超限走附件 / 降级重建"]
        Up["uploadDocument + buildReference<br/>附件绕过 21.5K 上限"]
        Retry["runWithRetry：最多 3 次"]
        Trans["StreamTranslator<br/>私有 SSE → OpenAI chunk"]
        Parse["parseToolCalls：<br/>从文本里抠 tool_calls"]
    end

    subgraph Tabbit["web.tabbit.ai"]
        Upload["presigned-upload-url<br/>→ PUT → complete-upload"]
        Session["POST /panel/session<br/>建房"]
        Join["POST /api/v3/chat/rooms/{id}/join<br/>SSE 长连接"]
        Runs["POST /api/v3/chat/rooms/{id}/runs<br/>发消息"]
        Models["GET /proxy/v1/model_config/models<br/>33 个模型"]
    end

    DSH --> Router
    CURL --> Router
    Router --> Host
    Host --> Auth
    Host --> Cfg
    Host --> Fetch
    Fetch --> Sess
    Sess --> Prep
    Prep --> Up
    Prep --> Retry
    Up --> Upload
    Retry --> Session
    Retry --> Join
    Retry --> Runs
    Retry --> Trans
    Trans --> Parse
    Parse --> Fetch
    Fetch --> Models
    Prep -.->|成功后回写| Sess
```

## 关键设计决策

| 决策 | 选择 | 原因 |
|---|---|---|
| 反代方式 | 借 Tabbit 聊天面板的协议 | Tabbit 没有公开 API，只能模拟浏览器行为 |
| 工具调用 | 提示词注入 + 文本解析（Plan B） | Tabbit 内建工具由服务端注入，我们拿不到执行权 |
| 重试保护 | 最多 3 次，只在未吐字时重试 | 已流式输出无法重放，只能整体重来 |
| **上下文处理（v0.9）** | **首轮打包成 md 上传（不截断）+ 后续轮只发增量** | 单条消息硬顶 21,500 字符，但**文件内容不占这个额度** |
| **会话复用（v0.9）** | **指纹 → roomId，固定房间续聊** | 每轮新建房间会导致上下文丢失 + 额度平方级浪费 |
| **会话池存储** | **进程内存 `Map`，不落盘** | 插件宿主是常驻 bun 进程；映射丢了重建约 1 秒 |
| **`parent_message_id`** | **恒传 `null`** | 实测 10 轮回忆 9/9 全对，靠 room 自动串；无需从 SSE 取 `message_id` |

## 数据流（一次带工具的对话）

```mermaid
sequenceDiagram
    participant C as 客户端
    participant M as magpie
    participant P as 插件 fetch
    participant S as SessionStore
    participant T as web.tabbit.ai

    C->>M: POST /v1/chat/completions (含 tools)
    M->>P: 转发
    P->>P: messagesToPrompt 拼装 + buildToolPrompt 注入工具说明
    P->>S: 按指纹查 roomId
    alt 首轮 / 指纹未命中（或降级重建）
        P->>T: uploadDocument 三步上传完整上下文 md
        P->>T: POST /panel/session 建房
        P->>T: POST rooms/{id}/join（SSE）
        P->>T: POST rooms/{id}/runs（content=@文件名，references=[文件]）
    else 后续轮 / 指纹命中
        P->>T: POST rooms/{id}/join（复用同一房间）
        P->>T: POST rooms/{id}/runs（content=只有新消息）
    end
    T-->>P: SSE 流式回复
    P->>P: StreamTranslator 转 chunk + parseToolCalls 抠 tool_calls
    P->>S: 成功后写回 {roomId, sentCount, file}
    P-->>C: 流式返回 OpenAI chunk
```

## 会话池的三个分支

| 分支 | 触发条件 | 行为 |
|---|---|---|
| 首轮 | 指纹未命中 | 上传完整上下文 + 新建房间 + 发引用文件的消息 |
| 后续轮 | 指纹命中、有新增、且增量 ≤ 21.5K | 复用房间，只发新增消息 |
| **超限走附件（v0.9.5）** | 指纹命中、有新增、但增量 **> 21.5K** | 打包成 `delta-N.md` 上传，`references` 带上，**房间不换** |
| 降级重建 | 历史变短 / 没新消息 / 首轮失败重试 | 删缓存 → 按首轮走；`file_id` 本次请求内复用不重复上传 |

## 已知限制

见 `README.md` 的「它不能做什么」一节，以及 `AGENTS.md` 的硬约束段。当前最要紧的三条：

1. **附件只增不减** —— 每轮超限都新增一个 `delta-N.md`，服务端有没有数量/大小上限、会不会拖慢，未测。
2. **长时挂机 / 并发未测** —— 目前只跑过多轮串行。
3. **room 服务端回收策略只测到下限** —— 实测闲置 **9 小时**仍可用、上下文完整；本地 `SESSION_TTL_MS = 12 小时`。更长的回收上限（几天？）仍未测。