// M4 联网补充测试：① 长上下文附件（首轮不截断）② 增量对不上时的降级重建
// 用法：bun scripts/test-m4-context.mjs [模型]
import { TabbitAuthPlugin, _internal as I } from "../index.mjs";
import { readFileSync } from "node:fs";
import os from "node:os";

const MODEL = process.argv[2] || "Default";
const authFile = os.homedir() + "/.config/magpie/plugin-auth.json";
const cookie = JSON.parse(readFileSync(authFile, "utf8")).tabbit?.access;

const plugin = await TabbitAuthPlugin();
const loader = await plugin.auth.loader(async () => ({ type: "oauth", access: cookie }));

function collectText(sse) {
  let out = "";
  for (const line of sse.split("\n")) {
    if (!line.startsWith("data:")) continue;
    const raw = line.slice(5).trim();
    if (!raw || raw === "[DONE]") continue;
    try {
      const d = JSON.parse(raw)?.choices?.[0]?.delta;
      if (d?.content) out += d.content;
    } catch {
      /* ignore */
    }
  }
  return out;
}

async function chat(messages) {
  const t0 = Date.now();
  const res = await loader.fetch(loader.baseURL + "/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + loader.apiKey },
    body: JSON.stringify({ model: MODEL, messages, stream: true }),
  });
  const sse = await res.text();
  return { text: collectText(sse), ms: Date.now() - t0, status: res.status };
}

const FILLER =
  "这一段是用于填充上下文长度的普通文本，内容本身没有意义，只是为了让整段对话足够长，从而检验附件上传通道能不能把完整内容送到模型那里。";
function fill(chars) {
  return FILLER.repeat(Math.ceil(chars / FILLER.length)).slice(0, chars);
}

// ══════════════════════════════════════════════════════════════
console.log(`\n========== ① 长上下文附件（模型=${MODEL}）==========\n`);

const MARK = "青柠-4826";
const sysText = "你是一个严谨的助手。回答要简短。\n" + fill(2000);
const history = [];
// 埋标记放在第一轮 user 消息里 —— 附件若能完整送达，模型必须读到这里
history.push({ role: "user", content: `【重要】请记住这个编号：${MARK}。\n${fill(3000)}` });
for (let i = 0; i < 8; i++) {
  history.push({ role: "assistant", content: `收到第 ${i + 1} 段。` });
  history.push({ role: "user", content: `第 ${i + 2} 段内容：\n${fill(4000)}` });
}
const totalChars = sysText.length + history.reduce((s, m) => s + m.content.length, 0);
history.push({ role: "user", content: "最开始那条消息里让你记住的编号是什么？只回答编号本身。" });

const withSys = [{ role: "system", content: sysText }, ...history];
console.log(`消息总长：${totalChars} 字符（约 ${(totalChars / 1024).toFixed(1)}K），其中系统提示词 ${sysText.length} 字符`);
console.log(`结构：system + ${history.length - 1} 条历史 + 1 条提问`);

const t0 = Date.now();
const r = await chat(withSys);
const ok = r.text.includes(MARK) || r.text.includes("4826");
console.log(`耗时 ${r.ms}ms  ${ok ? "✅ 读到了埋在第一轮的编号" : "❌ 没读到"}`);
console.log(`回复：${JSON.stringify(r.text.slice(0, 120))}`);
if (!ok) console.log(`（期望包含：${MARK}）`);

// ══════════════════════════════════════════════════════════════
console.log(`\n========== ② 增量对不上 → 降级重建 ==========\n`);

// 复用同一段对话的指纹，但把会话池里的 sentCount 改成远超实际条数，制造「历史对不上」
const msgs = [
  { role: "user", content: "我们玩个小游戏：我给你的暗号是「灯塔-5518」，请你记住它。" },
  { role: "assistant", content: "记下了。" },
  { role: "user", content: "刚才我告诉你的暗号是什么？只回答暗号本身。" },
];
console.log("第 1 次请求（首轮：上传 + 建房）…");
const a = await chat(msgs.slice(0, 1));
console.log(`  回复=${JSON.stringify(a.text.slice(0, 40))}  池大小=${I.sessionStore.size}`);

// 人为把 sentCount 顶到 99，下一轮必然触发「增量对不上」
const fp = await I.fingerprintOf([msgs[0]]);
const cached = I.sessionStore.get(fp);
if (cached) {
  I.sessionStore.set(fp, { ...cached, sentCount: 99 });
  console.log(`  已把 sentCount 改成 99（原 ${cached.sentCount}）`);
} else {
  console.log("  ⚠️ 没找到缓存（指纹计算口径可能有差异），改为直接观察日志");
}

console.log("第 2 次请求（应看到「增量对不上，降级重建」日志）…");
const b = await chat(msgs);
const ok2 = b.text.includes("5518");
console.log(`  回复=${JSON.stringify(b.text.slice(0, 60))}  ${ok2 ? "✅ 重建后仍答对（新房间一开始就带完整上下文）" : "❌ 答错"}`);

console.log("\n========== 汇总 ==========");
console.log(`① 长上下文附件（${(totalChars / 1024).toFixed(1)}K 字符）：${ok ? "✅ 通过" : "❌ 失败"}`);
console.log(`② 降级重建：${ok2 ? "✅ 通过" : "❌ 失败"}`);