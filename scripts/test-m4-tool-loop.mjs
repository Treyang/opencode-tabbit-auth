// M4 工具循环实测：走插件完整路径，验证「吐 tool_calls → 喂回工具结果 → 基于结果作答」
// 这是真 agent 的核心动作。用法：bun scripts/test-m4-tool-loop.mjs [模型]
import { TabbitAuthPlugin, _internal as I } from "../index.mjs";
import { readFileSync } from "node:fs";
import os from "node:os";

const MODEL = process.argv[2] || "Default";
const WORK = "/Volumes/Tree/AI-related/coding/opencode-tabbit-auth";
const cookie = JSON.parse(readFileSync(os.homedir() + "/.config/magpie/plugin-auth.json", "utf8")).tabbit?.access;
if (!cookie) { console.error("❌ 读不到 tabbit 登录态"); process.exit(1); }

const plugin = await TabbitAuthPlugin();
const loader = await plugin.auth.loader(async () => ({ type: "oauth", access: cookie }));

const SYS = `你是一个编程助手，工作目录是 ${WORK}。需要查看文件内容时必须调用 read_file 工具。`;
const TOOLS = [{ type: "function", function: { name: "read_file", description: "读取指定文件的文本内容", parameters: { type: "object", properties: { path: { type: "string", description: "文件路径" } }, required: ["path"] } } }];

function collect(sse) {
  let text = ""; const acc = new Map();
  for (const line of sse.split("\n")) {
    if (!line.startsWith("data:")) continue;
    const raw = line.slice(5).trim();
    if (!raw || raw === "[DONE]") continue;
    let d; try { d = JSON.parse(raw)?.choices?.[0]?.delta; } catch { continue; }
    if (!d) continue;
    if (d.content) text += d.content;
    for (const c of d.tool_calls ?? []) {
      const i = c.index ?? 0; const cur = acc.get(i) ?? { name: "", args: "" };
      if (c.function?.name) cur.name += c.function.name;
      if (c.function?.arguments) cur.args += c.function.arguments;
      acc.set(i, cur);
    }
  }
  return { text, calls: [...acc.values()].filter((c) => c.name) };
}

async function chat(messages) {
  const t0 = Date.now();
  const res = await loader.fetch(loader.baseURL + "/chat/completions", {
    method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + loader.apiKey },
    body: JSON.stringify({ model: MODEL, messages, tools: TOOLS, stream: true }),
  });
  return { ...collect(await res.text()), ms: Date.now() - t0, status: res.status };
}

const messages = [{ role: "system", content: SYS }];
console.log(`\n=== M4 工具循环实测  模型=${MODEL} ===\n`);

messages.push({ role: "user", content: "你好" });
const r1 = await chat(messages);
console.log(`[1] 你好        ${r1.ms}ms  ${JSON.stringify(r1.text.slice(0, 60))}`);
messages.push({ role: "assistant", content: r1.text });

messages.push({ role: "user", content: "请用 read_file 读一下 DESIGN.md 的前 5 行，把内容原样告诉我" });
const r2 = await chat(messages);
console.log(`[2] 要求调工具  ${r2.ms}ms  工具=${r2.calls.map((c) => c.name).join("、") || "（无）"}  文本=${JSON.stringify(r2.text.slice(0, 60))}`);

if (!r2.calls.length) { console.log("\n❌ 第 2 轮没调工具，后面测不了"); process.exit(1); }
messages.push({ role: "assistant", content: r2.text || null, tool_calls: r2.calls.map((c, i) => ({ id: `call_${i}`, type: "function", function: { name: c.name, arguments: c.args } })) });

const fileLines = readFileSync(`${WORK}/DESIGN.md`, "utf8").split("\n").slice(0, 5).join("\n");
messages.push({ role: "tool", tool_call_id: "call_0", content: fileLines });
const r3 = await chat(messages);
console.log(`[3] 喂工具结果  ${r3.ms}ms  工具=${r3.calls.map((c) => c.name).join("、") || "（无）"}`);
console.log(`    文本=${JSON.stringify(r3.text.slice(0, 300))}`);

const answered = r3.text.includes("opencode-tabbit-auth") || r3.text.includes("设计方案") || r3.text.includes("版本：v0.9");
console.log("\n=== 结论 ===");
console.log(`① 首轮正常：${r1.text ? "✅" : "❌"}`);
console.log(`② 调工具：${r2.calls.length ? "✅" : "❌"}`);
console.log(`③ 基于工具结果作答：${answered ? "✅" : "❌ 只回了「已收到」之类"}`);
console.log(`④ 会话池：${I.sessionStore.size}`);
