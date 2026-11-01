# 架构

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
        Retry["runWithRetry：最多 3 次"]
        Parse["parseToolCalls：<br/>从文本里抠 tool_calls"]
    end

    subgraph Tabbit["web.tabbit.ai"]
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
    Fetch --> Retry
    Retry --> Session
    Retry --> Join
    Retry --> Runs
    Fetch --> Models
    Retry --> Parse
    Parse --> Fetch
```

## 关键设计决策

| 决策 | 选择 | 原因 |
|---|---|---|
| 反代方式 | 借 Tabbit 聊天面板的协议 | Tabbit 没有公开 API，只能模拟浏览器行为 |
| 工具调用 | 提示词注入 + 文本解析（Plan B） | Tabbit 内建工具由服务端注入，我们拿不到执行权 |
| 重试保护 | 最多 3 次，只在未吐字时重试 | 已流式输出无法重放，只能整体重来 |
| 上下文处理 | 保留最近历史 + 硬截断 20000 字符 | Tabbit 实测上限 21,500 字符 |

## 数据流（一次带工具的对话）

```mermaid
sequenceDiagram
    participant C as 客户端
    participant M as magpie
    participant P as 插件 fetch
    participant T as web.tabbit.ai

    C->>M: POST /v1/chat/completions (含 tools)
    M->>P: 转发（npm 决定走 /chat/completions）
    P->>P: messagesToPrompt 拼装 + 注入工具说明
    P->>T: POST /panel/session 建房
    P->>T: POST rooms/{id}/join（SSE）
    P->>T: POST rooms/{id}/runs 发消息
    T-->>P: SSE 流式回复
    P->>P: parseToolCalls 抠出 tool_calls
    P-->>C: 流式返回 OpenAI chunk
```

## 已知限制

见 `README.md` 的「它不能做什么」一节，以及 `AGENTS.md` 的硬约束段。
