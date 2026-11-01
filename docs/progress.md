# 进度交接单

> 最后更新：v0.9.3（推翻「Argon 读不到附件」的旧结论）。开工先读：`AGENTS.md` → `DESIGN.md` → 本文件。

## 三行速览

- 当前状态：**M1~M4 全部落地并联网验证通过，已装进 magpie 跑通**
- 能做：对话 ✅、工具调用 ✅（`Default` 破甲后 ~100%）、长上下文 ✅（附件上传绕过 21.5K，实测 36.3K 字符）
- 已实测：同一房间连发 10 轮，9/9 全部记得第 1 轮内容，全程只建 1 个房间

## 已完成

| 事项 | 结论 |
|---|---|
| 协议侦察 | 建房 `POST /panel/session`、join SSE、runs 发消息，全链路跑通（含 CDP 抓包复核） |
| 插件 v0.1~v0.7 | adapters / auth / config / provider / loader 齐全，`index.mjs` 单文件 |
| 端到端 | `tabbit/Default` 对话 ✅ |
| 工具调用（Plan B） | 6 模型实测，`TOOL_CAPABLE_MODELS = {Claude-Sonnet-5.5, Gemini-4-Argon}` |
| 破甲提示词 | 六档措辞实测，L6（纯业务措辞 + few-shot）→ `Default` 3/3、`Argon` 5/5 ✅ |
| 上下文上限 | 单条硬顶 **21,500 字符**，三模型一致；文件内容**不占**这个额度 |
| 附件读取（M4 链路） | `Default` ✅ / `DeepSeek-V4.1-Flash` ✅ / `Gemini-4-Argon` ✅（宽松提示词下；旧「读不到」结论已被推翻，实为拒答） |
| **M4 固定 room + 附件（v0.9）** | `SessionStore` 会话池 + `uploadDocument()` 附件上传 + 三种分支分流（首轮/增量/降级）全部写进代码 |
| **M4 离线单测（v0.9）** | `scripts/test-session.mjs` **56 项全过**，含端到端 mock 全链路 |
| **M4 联网实测（v0.9.1）** | 10 轮连发 **9/9 全记得**、只建 1 房间只上传 1 次、36.3K 字符上下文完整送达、降级重建通过 |
| **实测抓出的 2 个 bug（v0.9.1）** | ① 降级重建复用旧文件导致新消息丢失（已修）② 引导语硬编码小节名导致模型拒答（已修） |
| **试过但被打回的优化（v0.9.2）** | 去掉 assistant 回放 → 9 轮里 4 轮拒答，已回退。代码里加了 ⚠️ 注释防再犯 |

## 关键数字（改代码前必看）

| 指标 | 值 | 出处 |
|---|---|---|
| 单条消息上限 | 21,500 字符 | `scripts/test-context.mjs` 实测 |
| 插件截断阈值 | `MAX_PROMPT_CHARS = 20000` | `index.mjs` |
| **首轮上传是否截断** | **不截断（传 `Infinity`）** | 文件不占 21.5K 额度，截断纯属自伤 |
| 会话池上限 / TTL | 20 个房间 / 30 分钟 | `MAX_SESSIONS` / `SESSION_TTL_MS` |
| 会话指纹 | `sha256(系统提示词 + 首条 user)` 前 32 位 hex | `fingerprintOf()` |
| 工具调用成功率 | 破甲后 ~100%（`Default` 20/20，`Argon` 5/5） | `DESIGN.md §11.9` |
| 重试上限 | 3 次 | `runWithRetry` |
| `parent_message_id` | **恒传 `null`**（实测证明够用，10 轮回忆全对） | `DESIGN.md §8.1` |
| 后续轮平均耗时 | 约 5.3 秒（首轮 7.7 秒含上传） | `scripts/test-m4-live.mjs` 实测 |
| magpie 可见模型 | 6 个（33 个在 provider 里待启用） | `GET /v1/models` |

## 测试命令

离线（不耗额度，随时可跑）：
```bash
bun scripts/test-parser.mjs    # 工具调用 JSON 解析
bun scripts/test-prompt.mjs    # 消息拼装
bun scripts/test-session.mjs   # M4 会话池 + 上传 + 端到端 mock（56 项）
```

联网验证 M4（已跑过，回归时再用）：
```bash
bun scripts/test-m4-live.mjs Default 10      # 10 轮连发，验记忆 + 房间复用
bun scripts/test-m4-context.mjs Default      # 长上下文附件 + 降级重建
```

联网（**耗 Tabbit 额度，跑前先问秋老师**）：
```bash
bun scripts/verify-loop.mjs "<模型>"              # 闭环
bun scripts/repeat-test.mjs "<模型>" 10           # 稳定性采样
bun scripts/test-context.mjs "<模型>" "10000,20000"  # 探上下文上限
bun scripts/probe-limit.mjs "<模型>" <字符数>      # 单发探针
```

## M4 已实测结论

| 项 | 结论 |
|---|---|
| 10 轮连发记忆 | ✅ 9/9 全对，房间复用生效（只建 1 个房间） |
| 36.3K 字符上下文 | ✅ 上传成 111,707 字节文件，模型读到埋在第一轮的编号 |
| 降级重建 | ✅ 触发正常、重建后仍答对 |
| `parent_message_id` 传 null | ✅ 够用，无需从 SSE 取 message_id |

**仍然未知**：`Gemini-4-Argon` 走附件路径能否读到文件（本次只测 `Default`）。

## 挂起与待裁决

1. ~~要不要跑 M4 联网实测~~ ✅ 已跑完并通过。
2. **要不要推远端**？秋老师说过本地 commit 即可，等以后定。
3. **测试产生的空会话删不掉**（Tabbit 无公开删除接口），但不进 UI 列表，无影响。

## 下一步

- ~~联网实测 M4~~ ✅ 已完成（2026-11-01）
- **`Gemini-4-Argon` 走附件路径仍待验证**（若仍读不到，「工具 + 长上下文」不能兼得）
- room 空闲多久被服务端回收（TTL 30 分钟是拍的，待挂机观察）
- 可选：`SESSION_REUSE = false` 是降级开关，出问题一键退回 v0.7 行为
- ⚠️ **别去掉增量里的 assistant 回放** —— 试过，联网回归 9 轮挂 4 轮，已回退（见 DESIGN.md §8.1）