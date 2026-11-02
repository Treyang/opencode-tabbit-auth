# 进度交接单

> 最后更新：v0.9.6（会话 TTL 放宽到 12 小时，实测服务端 room 闲置 9 小时仍可用）。开工先读：`AGENTS.md` → `DESIGN.md` → 本文件。

## 三行速览

- 当前状态：**M1~M5 全部落地，真 agent 端到端验收通过，多步工具循环全程单房间，会话池 TTL 放宽到 12 小时**
- 能做：对话 ✅、工具调用 ✅（Argon / DeepSeek 破甲后稳定）、长上下文 ✅（附件上传绕过 21.5K）、**干活场景不重建房间** ✅
- 已实测：同一房间连发 10 轮 9/9 全记得；多步工具循环 56K 增量走附件、仍是 1 个房间；服务端 room 闲置 9 小时仍可用

## 已完成

| 事项 | 结论 |
|---|---|
| 协议侦察 | 建房 `POST /panel/session`、join SSE、runs 发消息，全链路跑通（含 CDP 抓包复核） |
| 插件 v0.1~v0.7 | adapters / auth / config / provider / loader 齐全，`index.mjs` 单文件 |
| 端到端 | `tabbit/Default` 对话 ✅ |
| 工具调用（Plan B） | 6 模型实测；v0.9.4 按真 agent 判据重定为 `TOOL_CAPABLE_MODELS = {Gemini-4-Argon, DeepSeek-V4.1-Flash}` |
| 破甲提示词 | 六档措辞实测，L6（纯业务措辞 + few-shot）→ `Default` 3/3、`Argon` 5/5 ✅ |
| 上下文上限 | 单条硬顶 **21,500 字符**，三模型一致；文件内容**不占**这个额度 |
| 附件读取（M4 链路） | `Default` ✅ / `DeepSeek-V4.1-Flash` ✅ / `Gemini-4-Argon` ✅（宽松提示词下；旧「读不到」结论已被推翻，实为拒答） |
| **M4 固定 room + 附件（v0.9）** | `SessionStore` 会话池 + `uploadDocument()` 附件上传 + 三种分支分流（首轮/增量/降级）全部写进代码 |
| **M4 离线单测** | `scripts/test-session.mjs` **63 项全过**（v0.9 落地时 56 项，v0.9.5 补增量走附件后增至 63），含端到端 mock 全链路 |
| **M4 联网实测（v0.9.1）** | 10 轮连发 **9/9 全记得**、只建 1 房间只上传 1 次、36.3K 字符上下文完整送达、降级重建通过 |
| **实测抓出的 2 个 bug（v0.9.1）** | ① 降级重建复用旧文件导致新消息丢失（已修）② 引导语硬编码小节名导致模型拒答（已修） |
| **试过但被打回的优化（v0.9.2）** | 去掉 assistant 回放 → 9 轮里 4 轮拒答，已回退。代码里加了 ⚠️ 注释防再犯 |
| **真机验收（v0.9.4）** | `Claude Code → magpie 网关 → 插件 → Tabbit` 全链路跑通；`TOOL_CAPABLE_MODELS` 重定为 Argon + DeepSeek |
| **增量走附件（v0.9.5）** | 超 21.5K 不再重建房间，打包成 `delta-N.md` 走附件通道；实测多步循环 **1 个房间 / 0 次重建** |
| **会话 TTL（v0.9.6）** | 服务端 room 闲置 **9 小时**仍可用、上下文完整；`SESSION_TTL_MS` 30 分钟 → **12 小时**；确认 `DELETE /proxy/v0/chat/sessions/{id}` 可用（清理 222 条） |

## 关键数字（改代码前必看）

| 指标 | 值 | 出处 |
|---|---|---|
| 单条消息上限 | 21,500 字符 | `scripts/test-context.mjs` 实测 |
| 插件截断阈值 | `MAX_PROMPT_CHARS = 20000` | `index.mjs` |
| **首轮上传是否截断** | **不截断（传 `Infinity`）** | 文件不占 21.5K 额度，截断纯属自伤 |
| 会话池上限 / TTL | 20 个房间 / **12 小时** | `MAX_SESSIONS` / `SESSION_TTL_MS`（实测服务端空闲 9 小时仍可用，故从 30 分钟放宽） |
| 会话指纹 | `sha256(系统提示词 + 首条 user)` 前 32 位 hex | `fingerprintOf()` |
| 工具调用成功率 | 破甲后 ~100%（`Default` 20/20、`Argon` 5/5）；这是「听话度」测试，能不能干活以真机验收为准 | `DESIGN.md §11.9` |
| **增量超限处理** | **打包成 `delta-N.md` 走附件，房间不换** | `prepare()` 分流（v0.9.5） |
| 重试上限 | 3 次 | `runWithRetry` |
| `parent_message_id` | **恒传 `null`**（实测证明够用，10 轮回忆全对） | `DESIGN.md §8.1` |
| 后续轮平均耗时 | 约 5.3 秒（首轮 7.7 秒含上传） | `scripts/test-m4-live.mjs` 实测 |
| magpie 可见模型 | 6 个（33 个在 provider 里待启用） | `GET /v1/models` |

## 测试命令

离线（不耗额度，随时可跑）：
```bash
bun scripts/test-parser.mjs    # 工具调用 JSON 解析
bun scripts/test-prompt.mjs    # 消息拼装
bun scripts/test-session.mjs   # M4 会话池 + 上传 + 超限走附件 + 端到端 mock（63 项）
```

联网验证 M4（已跑过，回归时再用）：
```bash
bun scripts/test-m4-live.mjs Default 10      # 10 轮连发，验记忆 + 房间复用
bun scripts/test-m4-context.mjs Default      # 长上下文附件 + 降级重建
bun scripts/test-delta-attach.mjs Default    # 同房间追加新附件，模型读不读得到
bun scripts/test-m4-tool-loop.mjs <模型>     # 工具循环：吐 tool_calls → 喂回结果 → 基于结果作答
bun scripts/test-m4-plugin.mjs <模型>        # 插件完整路径（系统提示词 + 工具 + 多轮）
bun scripts/test-m4-real.mjs <模型>          # 真实规则文件当 system 的 3 轮会话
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

## 增量走附件（2026-11-02，v0.9.5）

**问题**：工具结果动辄几十 KB，超过 21.5K 单条上限 → `buildIncrementalPrompt()` 返回 `null` → 判「增量对不上」→ 重建房间 + 全量重传。实测多步工具循环日志里出现 **6 个不同房间号**、6 次降级重建、上传 101K~262K 字节。

**前提验证**（`scripts/test-delta-attach.mjs`，Default）：三条消息同一房间，①建房+传 A ②同房间追加 B ③不带附件问两个代号 → **A/B 全记得**，证明「同房间追加附件，模型读得到」。

**实现**：超限时打包成 `delta-N.md` 上传，正文只写一句引导语，`references` 带新附件，**房间不换**。

**实测**（DeepSeek-V4.1-Flash + Claude Code 多步任务：读 DESIGN.md 版本号 + 读 index.mjs:913 build 标记 + 对比）：

| 判据 | 结果 |
|---|---|
| 房间数 | ✅ **1 个** |
| 「降级重建」出现次数 | ✅ **0 次** |
| 增量 | 56,037 字符 → 65,288 字节附件 |
| 任务完成 | ✅ 两个版本号都答对 |
| 离线单测 | ✅ 63/63 |

日志：
```text
02:28:58 [tabbit] 上下文已上传 2188be08…（101291 字节）
02:29:07 [tabbit] 复用房间 6416bf6e-…，增量过大（56037 字符）改走附件 abbcf351…（65288 字节）
```

## 真机验收（2026-11-02，M5）

**链路**：`Claude Code → magpie 网关 127.0.0.1:3425 → 插件 loader.fetch → web.tabbit.ai` —— 走的是真实生产链路，不再是脚本模拟。

**同一真 agent 任务横评**（`claude -p "读一下 DESIGN.md 的前 5 行"`，上下文约 100KB）：

| 模型 | 结果 |
|---|---|
| `Gemini-4-Argon` | ✅ 一次过，5 行全对 |
| `DeepSeek-V4.1-Flash` | ✅ 5 行全对（与 Argon 逐字一致），第 1 次走了内建工具后重建成功 |
| `Default` | ⚠️ 一次给 3 行、一次回「无法处理该请求。」→ **移出工具名单，当 RP / 闲聊用** |
| `Claude-Haiku-5.5` | ❌ 回「我没有可以访问本地文件系统的工具」（看到工具说明也不信） |

**修掉 4 个真机才暴露的 bug**：工具循环丢任务背景 / 首轮工具定义被埋 / magpie 不热重载 / 大上下文下工具格式被淹没。详见 DESIGN.md §12.2。

**结论**：`TOOL_CAPABLE_MODELS` 重定为 `Gemini-4-Argon` + `DeepSeek-V4.1-Flash`。**「工具 + 长上下文」可以兼得**（v0.9.3 之前担心的「Argon 读不到附件」已被推翻）。

## 挂起与待裁决

1. ~~要不要跑 M4 联网实测~~ ✅ 已跑完并通过。
2. ~~要不要推远端~~ ✅ **已推送** —— 私有仓库 `Treyang/opencode-tabbit-auth`。是否一致别在这里写时间戳（一 commit 就过期），用 `git status -sb` 现场查。
3. ~~测试产生的空会话删不掉~~ ✅ **可以删** —— `DELETE /proxy/v0/chat/sessions/{id}`，2026-11-02 实测（返回 `Session deleted successfully`），当天已清理 222 条。

## 下一步

- ~~联网实测 M4~~ ✅ 已完成（2026-11-01）
- ~~`Gemini-4-Argon` 走附件路径待验证~~ ✅ 已验（2026-11-02 真机一次过），且已定为干活主力
- ~~增量超限每次都重建房间~~ ✅ 已修（v0.9.5，改走附件），多步循环实测 1 个房间
- **附件累积**：每轮新增一个 `delta-N.md`，服务端有没有数量/大小上限、会不会拖慢 —— 未测
- **长时间挂机 / 并发** —— 未测
- ~~room 空闲多久被服务端回收~~ ✅ 实测闲置 **9 小时**仍可用、上下文完整；本地 `SESSION_TTL_MS` 已放宽到 **12 小时**
- 可选：`SESSION_REUSE = false` 是降级开关，出问题一键退回 v0.7 行为
- ⚠️ **别去掉增量里的 assistant 回放** —— 试过，联网回归 9 轮挂 4 轮，已回退（见 DESIGN.md §8.1）
- ⚠️ **别把 `buildIncrementalPrompt` 超限改回返回 `null`** —— 那会让干活场景每轮重建房间（见 DESIGN.md §13）