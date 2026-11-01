// M4 **真闭环**实测：走插件的完整代码路径（系统提示词 + tools + 多轮），
// 而不是脚本自己拼的裸 messages。验证「记得历史」和「会调工具」能不能在同一个房间里共存。
//
// 用法：bun scripts/test-m4-plugin.mjs [模型]
import { TabbitAuthPlugin, _internal as I } from "../index.mjs";
import { readFileSync } from "node:fs";
import os from "node:os";

const MODEL = process.argv[2] || "Default";

// 从 magpie 凭证文件读登录态（用完即丢，不落盘）
const authFile = os.homedir() + "/.config/magpie/plugin-auth.json";
const cookie = JSON.parse(readFileSync(authFile, "utf8")).tabbit?.access;
if (!cookie) {
  console.error("❌ 读不到 tabbit 登录态");
  process.exit(1);
}

const plugin = await TabbitAuthPlugin();
const loader = await plugin.auth.loader(async () => ({ type: "oauth", access: cookie }));

// 模拟真实 agent 场景：有系统提示词、有工具定义
const SYS = "你是一个编程助手，可以调用工具来读写文件和执行命令。";
const TOOLS = [
  {
    type: "function",
    function: {
      name: "read_file",
      description: "读取指定文件的完整内容",
      parameters: {
        type: "object",
        properties: { path: { type: "string", description: "要读取的文件路径" } },
        required: ["path"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "run_command",
      description: "在终端执行一条命令",
      parameters: {
        type: "object",
        properties: { cmd: { type: "string", description: "要执行的命令" } },
        required: ["cmd"],
      },
    },
  },
];

/** 把 SSE 拼成 {text, calls}；tool_calls 是分片流式来的，要按 index 合并 */
function collect(sse) {
  let text = "";
  const acc = new Map();
  for (const line of sse.split("\n")) {
    if (!line.startsWith("data:")) continue;
    const raw = line.slice(5).trim();
    if (!raw || raw === "[DONE]") continue;
    let d;
    try {
      d = JSON.parse(raw)?.choices?.[0]?.delta;
    } catch {
      continue;
    }
    if (!d) continue;
    if (d.content) text += d.content;
    for (const c of d.tool_calls ?? []) {
      const i = c.index ?? 0;
      const cur = acc.get(i) ?? { name: "", args: "" };
      if (c.function?.name) cur.name += c.function.name;
      if (c.function?.arguments) cur.args += c.function.arguments;
      acc.set(i, cur);
    }
  }
  return { text, calls: [...acc.values()].filter((c) => c.name) };
}

async function chat(messages, label) {
  const t0 = Date.now();
  const res = await loader.fetch(loader.baseURL + "/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + loader.apiKey },
    body: JSON.stringify({ model: MODEL, messages, tools: TOOLS, stream: true }),
  });
  const sse = await res.text();
  return { ...collect(sse), ms: Date.now() - t0, status: res.status, label };
}

const CODE = "紫色海豚-7391";
const messages = [{ role: "system", content: SYS }];

console.log(`\n=== M4 插件闭环实测  模型=${MODEL} ===`);
console.log(`（走完整插件路径：系统提示词 + ${TOOLS.length} 个工具 + 多轮）\n`);

// ── 第 1 轮：埋代号（首轮 → 上传附件 + 新建房间）──
messages.push({ role: "user", content: `请记住这个代号：${CODE}。` });
const r1 = await chat(messages, "埋代号");
console.log(`[1] 埋代号    ${r1.ms}ms  文本=${JSON.stringify(r1.text.slice(0, 80))}  工具调用=${r1.calls.length}`);
messages.push({ role: "assistant", content: r1.text });

// ── 第 2 轮：问代号（应复用房间 + 只发增量、但工具定义仍要带上）──
messages.push({ role: "user", content: "刚才让你记的代号是什么？" });
const r2 = await chat(messages, "回忆");
const ok2 = r2.text.includes(CODE) || r2.text.includes("7391");
console.log(`[2] 回忆      ${r2.ms}ms  ${ok2 ? "✅ 记得" : "❌ 忘了"}  文本=${JSON.stringify(r2.text.slice(0, 80))}`);
messages.push({ role: "assistant", content: r2.text });

// ── 第 3 轮：同一个房间里调工具（这才是「工具 + 长上下文」的真闭环）──
messages.push({ role: "user", content: "用 read_file 读一下 DESIGN.md 的开头，另外刚才的代号是什么？" });
const r3 = await chat(messages, "调工具");
const ok3 = r3.calls.some((c) => c.name === "read_file");
const ok3b = r3.text.includes(CODE) || r3.text.includes("7391");
console.log(`[3] 调工具    ${r3.ms}ms  工具调用=${r3.calls.map((c) => c.name).join("、") || "（无）"}`);
console.log(`    参数=${(r3.calls[0]?.args ?? "（无）").slice(0, 140)}`);
console.log(`    文本=${JSON.stringify(r3.text.slice(0, 100))}`);

// ── 汇总 ──
console.log("\n=== 结论 ===");
console.log(`① 首轮上传 + 建房：${r1.text || r1.calls.length ? "✅" : "❌ 空回复"}`);
console.log(`② 复用房间记得代号：${ok2 ? "✅" : "❌"}`);
console.log(`③ 同房间调工具：${ok3 ? "✅ 调了 read_file" : "❌ 没调工具"}${ok3b ? "，且还记得代号" : "，但代号忘了"}`);
console.log(`④ 会话池：${I.sessionStore.size}`);

if (!ok2 || !ok3) {
  console.log("\n失败明细：");
  console.log(`  第2轮 → ${JSON.stringify(r2.text.slice(0, 200))}`);
  console.log(`  第3轮 → ${JSON.stringify(r3.text.slice(0, 200))}`);
}
