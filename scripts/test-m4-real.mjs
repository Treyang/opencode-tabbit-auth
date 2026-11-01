// M4 真实会话实测：像真人一样从「你好」开始，走插件完整链路
// （系统提示词 + 工具定义 + 多轮对话，首轮把这一切打包成附件上传）
//
// 用法：bun scripts/test-m4-real.mjs [模型]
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

const WORKDIR = "/Volumes/Tree/AI-related/coding/opencode-tabbit-auth";

// 系统提示词不自己编：直接取 DSH 实际注入的那两份规则文件（全局 + 项目），
// 它们真实存在于磁盘上，内容和真实请求里的 system 一致。
const readIf = (p) => {
  try {
    return readFileSync(p, "utf8");
  } catch {
    return "";
  }
};
const globalRules = readIf(os.homedir() + "/.dsh/AGENTS.md");
const projectRules = readIf(WORKDIR + "/AGENTS.md");
const SYS = [
  "# 全局规则（~/.dsh/AGENTS.md）",
  globalRules.trim(),
  "",
  "# 项目规则（AGENTS.md）",
  projectRules.trim(),
].join("\n");

console.log(
  `系统提示词取自真实文件：全局 ${Buffer.byteLength(globalRules)} 字节 + 项目 ${Buffer.byteLength(projectRules)} 字节 = ${Buffer.byteLength(SYS)} 字节`,
);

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

async function chat(messages) {
  const t0 = Date.now();
  const res = await loader.fetch(loader.baseURL + "/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + loader.apiKey },
    body: JSON.stringify({ model: MODEL, messages, tools: TOOLS, stream: true }),
  });
  const sse = await res.text();
  return { ...collect(sse), ms: Date.now() - t0, status: res.status };
}

const messages = [{ role: "system", content: SYS }];

console.log(`\n=== 真实会话实测  模型=${MODEL} ===\n`);

// ── 先看一眼：插件首轮会把什么塞进附件（和真正上传的是同一个函数、同一份内容）──
const preview = I.messagesToPrompt([...messages, { role: "user", content: "你好" }], TOOLS, Infinity);
const lines = preview.split("\n");
console.log(`首轮要上传的完整上下文：${preview.length} 字符 / ${Buffer.byteLength(preview)} 字节`);
console.log("┌─ 内容预览 ────────────────────────");
for (const l of lines.slice(0, 14)) console.log(`│ ${l}`.slice(0, 110));
if (lines.length > 14) console.log(`│ …（共 ${lines.length} 行，省略 ${lines.length - 14} 行）`);
console.log("└──────────────────────────────────\n");

// ── 第 1 轮：就是一句「你好」 ──
messages.push({ role: "user", content: "你好" });
const r1 = await chat(messages);
console.log(`[1] "你好"        ${r1.ms}ms`);
console.log(`    回复=${JSON.stringify(r1.text.slice(0, 200))}`);
console.log(`    工具调用=${r1.calls.map((c) => c.name).join("、") || "（无）"}`);
messages.push({ role: "assistant", content: r1.text });

// ── 第 2 轮：验证它记不记得第一句（复用房间 + 增量）──
messages.push({ role: "user", content: "我刚才第一句说的是什么？" });
const r2 = await chat(messages);
const ok2 = r2.text.includes("你好");
console.log(`\n[2] 问第一句      ${r2.ms}ms  ${ok2 ? "✅ 记得" : "❌ 忘了"}`);
console.log(`    回复=${JSON.stringify(r2.text.slice(0, 200))}`);
messages.push({ role: "assistant", content: r2.text });

// ── 第 3 轮：同一个房间里提个真任务，看它会不会调工具 ──
messages.push({ role: "user", content: "用 read_file 读一下 DESIGN.md 开头。" });
const r3 = await chat(messages);
const ok3 = r3.calls.some((c) => c.name === "read_file");
console.log(`\n[3] 调工具        ${r3.ms}ms  ${ok3 ? "✅ 调了 read_file" : "❌ 没调工具"}`);
console.log(`    工具调用=${r3.calls.map((c) => c.name).join("、") || "（无）"}`);
console.log(`    参数=${(r3.calls[0]?.args ?? "（无）").slice(0, 200)}`);
console.log(`    文本=${JSON.stringify(r3.text.slice(0, 200))}`);

// ── 汇总 ──
console.log("\n=== 结论 ===");
console.log(`① 首轮「你好」有回复：${r1.text ? "✅" : "❌ 空回复"}`);
console.log(`② 第二轮记得第一句：${ok2 ? "✅" : "❌"}`);
console.log(`③ 第三轮调工具：${ok3 ? "✅" : "❌"}`);
console.log(`④ 会话池：${I.sessionStore.size}`);