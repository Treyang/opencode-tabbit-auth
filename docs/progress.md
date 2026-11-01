# 进度交接单

## 三行速览

- 当前状态：**已交付，装进 magpie 可用**
- 能做：对话 ✅、`Gemini-4-Argon` 工具调用 ✅
- 不能做：大上下文 ❌、稳定工具调用 ❌

## 已完成

| 事项 | 结论 |
|---|---|
| 协议侦察 | 建房 `POST /panel/session`、join SSE、runs 发消息，全链路跑通 |
| 插件 v0.1 | `index.mjs` 755 行，auth / config / provider / loader 四件套齐全 |
| 端到端 | `tabbit/Default` 对话 ✅，6.6 秒返回 |
| 工具调用 | 6 模型实测，只有 `Claude-Sonnet-5.5` / `Gemini-4-Argon` 会遵守我们规定的格式 |
| 稳定性 | 10 次采样 × 2 模型 = 80%；重试保护 3 次可用率 99.2% |
| 上下文 | 实测硬上限 21,500 字符，三模型一致 |
| 装机 | `tabbit/` 6 个模型出现在 magpie 的 `/v1/models` |
| 工作区初始化 | AGENTS.md + README + LICENSE + .gitignore + docs/，git init |

## 挂起与待裁决

1. **要不要推远端**？用户说暂时不推，等以后定。
2. **测试产生的空会话删不掉**（Tabbit 没有公开的删除接口），但它们不进 UI 列表，无影响。

## 关键数字（改代码前必看）

| 指标 | 值 | 出处 |
|---|---|---|
| 单条消息上限 | 21,500 字符 | `scripts/test-context.mjs` 实测 |
| 插件截断阈值 | `MAX_PROMPT_CHARS = 20000` | `index.mjs` |
| 工具调用成功率 | 约 80% | `scripts/repeat-test.mjs` 10 次采样 |
| 重试上限 | 3 次 | `runWithRetry` |
| magpie 可见模型 | 6 个（33 个在 provider 里待启用） | `GET /v1/models` |

## 下一步（可选）

- 如果要在 DSH 里用：需要关掉 magpie MCP（否则工具定义 300K 直接爆）
- 如果要多模型可用：在 magpie UI 里把其余 27 个模型勾选启用
- 如果要更稳的工具调用：改用手动重试或换其他模型再测
