# opencode-tabbit-auth

把 [Tabbit](https://www.tabbit.ai/) 浏览器的模型，反代成 magpie / OpenCode 里一个 OpenAI 兼容的 provider，模型名形如 `tabbit/<模型名>`。

## 它能做什么

- **33 个模型**：GPT-6.x、Claude、Gemini、DeepSeek、GLM、Qwen、Kimi 等，全部走标准 OpenAI `/chat/completions` 协议
- **会话复用**：按「系统提示词 + 首条消息」指纹复用同一个 Tabbit 房间。纯聊天连发 10 轮实测 **9/9** 全部记得第 1 轮内容，且全程只建 1 个房间、只传 1 次文件
- **长上下文**：Tabbit 单条消息硬上限约 **21,500 字符**，但**文件内容不占这个额度** —— 超出部分打包成 markdown 从附件通道传，实测 36.3K 字符、1.5MB 全文都能完整读到
- **工具调用（function calling）**：模型能吐出标准 `tool_calls`，支持多步循环。已实测确认可用的模型见下表
- **干活场景不掉链子**：多步工具循环全程待在同一个房间、**0 次重建**（工具结果动辄几十 KB，超出单条上限时同样走附件通道）

## 已知限制

- **拿不到内建工具的执行权**：模型可能转而调用 Tabbit 服务端注入的 `browser_task_tool`，那些我们执行不了
- **不能设置参数**：temperature、max_tokens、reasoning_effort 全部无效，Tabbit 聊天面板没这些入口
- **单条消息上限 21,500 字符**：超出部分走附件绕过，代价是每轮多一个上传动作
- **只在 macOS 上测过**：Windows / Linux 未验证

## 工具调用：已测过哪些模型

| 模型 | 状态 |
|---|---|
| `Gemini-4-Argon` | ✅ 已实测通过 |
| `DeepSeek-V4.1-Flash` | ✅ 已实测通过 |
| 其他模型 | ⚪ 未测（可能能用，只是没测过） |

> 插件只对**已实测通过**的模型注入工具定义，避免把工具塞给没验过的模型反而干扰它。名单在 `index.mjs` 的 `TOOL_CAPABLE_MODELS` 里，加一行就能启用。

## 安装

1. 确保 magpie 已安装并运行
2. 把本仓库路径加进 `~/.config/magpie/plugins.json`：

```json
{
  "plugins": [
    { "spec": "/你的路径/opencode-tabbit-auth" }
  ]
}
```

3. 不用重启 magpie —— `touch ~/.config/magpie/plugins.json` 就会热重载插件
4. 在 magpie 的插件列表里找到 **Tabbit**，点登录，粘贴浏览器 cookie

### 怎么拿 cookie

1. 在 Tabbit 里打开任意一个 AI 会话
2. DevTools → Network → 找 `join` 请求
3. Headers → Request Headers → 复制整条 `Cookie:` 值
4. 粘进 magpie 的登录框（**整条都要**，不只是 token）

> `token` 是 HttpOnly 的，`document.cookie` 读不到，必须从 Network 面板复制。

## 使用

装上并在 magpie 登录后，`http://127.0.0.1:3425/v1/models` 里会出现 `tabbit/` 前缀的模型：

```bash
curl http://127.0.0.1:3425/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{"model":"tabbit/Gemini-4-Argon","messages":[{"role":"user","content":"你好"}]}'
```

给 agent（比如 Claude Code、DSH）用时，选**已实测支持工具调用**的模型，否则它只会聊天、不会动手。

## 开发

完整方案见 `DESIGN.md`（1400+ 行），硬约束见 `AGENTS.md`。

离线单测（不联网、不消耗额度）：

```bash
bun scripts/test-parser.mjs      # 工具调用 JSON 解析
bun scripts/test-prompt.mjs      # 消息拼装
bun scripts/test-session.mjs     # 会话池 / 增量组装 / 上传链路，63 项
```

联网测试（**消耗 Tabbit 额度**，跑之前想清楚）：

```bash
bun scripts/test-m4-live.mjs "Gemini-4-Argon" 3   # 会话复用：连发 N 轮记不记得第 1 轮
bun scripts/test-m4-plugin.mjs                    # 工具 + 长上下文同房间
bun scripts/test-m4-tool-loop.mjs                 # 多步工具循环（吐 tool_calls → 喂回结果 → 继续）
bun scripts/test-m4-real.mjs                      # 真实规则文件（15KB）当系统提示词
bun scripts/test-room-ttl.mjs                     # 房间闲置多久还能用
```

## 许可证

MIT