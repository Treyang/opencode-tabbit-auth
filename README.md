# opencode-tabbit-auth

把 [Tabbit](https://www.tabbit.ai/) 浏览器的模型反代成 magpie 插件的 OpenAI 兼容接口。

## 它能做什么

- 在 magpie 里看到 Tabbit 的 33 个模型（Default、GPT-6.x、Claude 系列、Gemini 系列、DeepSeek、GLM、Qwen、Kimi 等）
- 用标准 OpenAI `/chat/completions` 协议调用
- 部分模型支持 function calling（工具定义 → 模型返回 tool_calls）

## 它不能做什么

- **上下文很小**：Tabbit 单条消息硬上限约 **21,500 字符**（实测），插件再留余量截到 20,000
- **工具调用不稳定**：只有 `Gemini-4-Argon` 和 `Claude-Sonnet-5.5` 会遵守我们规定的格式，成功率约 80%（有 3 次重试保护）
- **工具集不可控**：模型可能转而调用 Tabbit 服务端注入的 `agent_v2_subagent` / `browser_task_tool`，这些我们拿不到执行权
- **不能设置参数**：temperature、max_tokens、reasoning_effort 全部无效（Tabbit 聊天面板没有这些入口）

## 安装

1. 确保 magpie 已安装并运行
2. 把本目录路径加进 `~/.config/magpie/plugins.json`：

```json
{
  "plugins": [
    { "spec": "/Volumes/Tree/AI-related/coding/opencode-tabbit-auth" }
  ]
}
```

3. 重启 magpie
4. 在 magpie 的插件列表里找到 **Tabbit**，点登录，粘贴浏览器 cookie

### 怎么拿 cookie

1. 在 Tabbit 里打开任意一个 AI 会话
2. DevTools → Network → 找 `join` 请求
3. Headers → Request Headers → 复制整条 `Cookie:` 值
4. 粘进 magpie 的登录框（**整条都要**，不只是 token）

> `token` 是 HttpOnly 的，`document.cookie` 读不到，必须从 Network 面板复制。

## 使用

装上并在 magpie 登录后，`http://127.0.0.1:3425/v1/models` 里会出现 `tabbit/` 前缀的模型，直接用 OpenAI 协议调：

```bash
curl http://127.0.0.1:3425/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{"model":"tabbit/Default","messages":[{"role":"user","content":"你好"}]}'
```

## 开发

详见 `AGENTS.md`（硬约束）和 `DESIGN.md`（完整方案）。

离线单测（不联网、不消耗额度）：

```bash
bun scripts/test-parser.mjs
bun scripts/test-prompt.mjs
```

联网测试（消耗额度）：

```bash
bun scripts/verify-loop.mjs "Gemini-4-Argon"
bun scripts/repeat-test.mjs "Gemini-4-Argon" 10
```

## 许可证

MIT
