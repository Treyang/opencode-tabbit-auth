# 项目规则（opencode-tabbit-auth）

## 项目定位

把 Tabbit 浏览器的模型反代成 magpie 插件的 OpenAI 兼容接口，让 DSH 或其他 agent 工具能调用 Tabbit 的模型。

## 技术栈与常用命令

- 运行时：Bun（magpie 插件宿主用的就是 bun 1.4.4）
- 无构建步骤，`index.mjs` 直接被 magpie 加载
- 测试命令（`scripts/` 下）：
  - `bun scripts/test-parser.mjs` —— 离线单测：工具调用 JSON 解析
  - `bun scripts/test-prompt.mjs` —— 离线单测：消息拼装
  - `bun scripts/verify-loop.mjs "<模型>"` —— **联网**闭环测试（消耗额度）
  - `bun scripts/repeat-test.mjs "<模型>" 10` —— **联网**采样稳定性
  - `bun scripts/test-context.mjs "<模型>" "10000,20000"` —— **联网**上下文探底
  - `bun scripts/probe-limit.mjs "<模型>" <字符数>` —— **联网**单发探针

## 目录结构

- 根目录：`index.mjs`（插件入口，**位置不可动**）、`package.json`（插件元数据，**不可动**）、`DESIGN.md`（方案文档）
- `docs/`：侦察记录、magpie 规范、工具可行性、架构图、进度
- `scripts/`：测试与探测脚本，不进插件运行路径

## 硬约束（改动前必读）

1. **`index.mjs` 必须留在根目录**：magpie 通过 `package.json` 的 `main`/`exports` 找入口，挪进子目录会让插件直接失联。
2. **Tabbit 单条消息上限约 21,500 字符**（实测：21,500 过、22,000 被拒，三模型一致）。`MAX_PROMPT_CHARS = 20000` 是实测留余量的值，**改之前必须用 `scripts/test-context.mjs` 重测**。
3. **`limit.context` 声明 32,000**：这是给 magpie 看的本地预算，Tabbit 侧真实上限是 21.5K 字符。
4. **哪些模型能调工具**：`TOOL_CAPABLE_MODELS = new Set(["Gemini-4-Argon", "DeepSeek-V4.1-Flash"])`。
   判据是**真 agent 场景能否把活干完**（2026-11-02 实测，Claude Code ~100KB 上下文）：
   - `Gemini-4-Argon` 一次过、`DeepSeek-V4.1-Flash` 重试后过 —— 这两个是主力
   - `Default` **移出**：同一任务一次成功一次回「无法处理该请求。」（它被定型成 Tabbit 浏览器助手，干通用活会甩手；**当 RP / 闲聊用没问题**）
   - `Claude-Haiku-5.5` **移出**：回「我没有可以访问本地文件系统的工具」—— 看到工具说明也不信
   - `Claude-Sonnet-5.5` 保持在外：会跑偏去调 Tabbit 内建工具
5. **重试保护**：`runWithRetry` 最多 3 次，只在「一个字都没吐」时重试（已流式输出无法重放）。失败判据三选一：报错 / 空文本 / 走了 Tabbit 内建工具。

## 编码行为准则

1. 先思考再写代码：假设明说、不清楚就停下来问。
2. 简洁优先：最少代码、不加超需求功能。
3. 精准修改：只动必须动，不顺手"改进"旁边代码。
4. 目标驱动：任务转成可验证目标（"修 bug" → "写复现测试让其通过"）。
5. 不要为了让代码跑起来而注释掉报错——找根本原因。

## 密钥处理

- Tabbit 的 cookie / token **绝不写进任何文件**（包括本文档、DESIGN.md、commit message）。登录态由 magpie 的 `~/.config/magpie/plugin-auth.json` 保管。
- 测试脚本从 `plugin-auth.json` 读 cookie，或临时从环境变量传，**用完即丢**。

## 禁区

- 不擅自 `git push`（用户已明确：本地 commit 即可）。
- 不删除 `~/.config/magpie/` 下的任何配置文件。
- 不在插件里硬编码 cookie 或任何凭证。
- 联网测试会消耗 Tabbit 额度，跑之前先跟用户确认数量。

## 任务约定

- 新对话开工先读：本文件 → `DESIGN.md` → `docs/progress.md`。
- 小改动直接做；大改动先出方案到 `docs/`。
- 功能完成必更新 `docs/progress.md`。
- commit 按 Conventional Commits 中文起草给用户确认。

## 演化条款

出现换技术栈、能力边界变化（比如以后有更多模型能调工具）、Tabbit 接口升级、目录重组 → **必须更新本文件对应段落**，而不是死守初始写法。
