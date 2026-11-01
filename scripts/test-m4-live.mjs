// M4 联网实测：固定 room 复用 + 附件上传，走插件自己的 loader.fetch（完整链路）
// 用法：bun scripts/test-m4-live.mjs [模型] [轮数]
import { TabbitAuthPlugin, _internal as I } from "../index.mjs";
import { readFileSync } from "node:fs";
import os from "node:os";

const RAW = process.argv.slice(2);
const LOOSE = RAW.includes("--loose");
const POS = RAW.filter((a) => !a.startsWith("--"));
const MODEL = POS[0] || "Default";
const ROUNDS = Number(POS[1] || 10);

// 从 magpie 凭证文件读登录态（用完即丢，不落盘）
const authFile = os.homedir() + "/.config/magpie/plugin-auth.json";
const cookie = JSON.parse(readFileSync(authFile, "utf8")).tabbit?.access;
if (!cookie) {
  console.error("❌ 读不到 tabbit 登录态");
  process.exit(1);
}

const plugin = await TabbitAuthPlugin();
const loader = await plugin.auth.loader(async () => ({ type: "oauth", access: cookie }));

/** 把插件输出的 OpenAI chunk 流拼回整段文本 */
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
      /* 忽略非 JSON 行 */
    }
  }
  return out;
}

async function chat(messages, label) {
  const t0 = Date.now();
  const res = await loader.fetch(loader.baseURL + "/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + loader.apiKey },
    body: JSON.stringify({ model: MODEL, messages, stream: true }),
  });
  const sse = await res.text();
  const text = collectText(sse);
  return { text, ms: Date.now() - t0, status: res.status, label };
}

// ── 额度先看一眼 ──
const client = new I.TabbitClient(cookie);
try {
  const q = await client.quota();
  console.log(`额度：可用=${q.available}  等级=${q.member_level ?? q.memberLevel ?? "?"}`);
} catch (e) {
  console.log("额度查询失败（不阻断）：" + String(e?.message ?? e).slice(0, 80));
}

console.log(`\n=== M4 实测  模型=${MODEL}  轮数=${ROUNDS}  提示词=${LOOSE ? "宽松（不限回复格式）" : "严格"} ===\n`);

const CODE = "紫色海豚-7391";
// --loose：不给回复加任何格式限制（有的模型会把「只回三个字」当可疑请求直接拒答）
const q1 = LOOSE
  ? `请记住这个代号：${CODE}。`
  : `请记住这个代号：${CODE}。只需要回复「记住了」三个字，不要说别的。`;

const history = [];
const rows = [];

// ── 第 1 轮：埋代号（这一轮会走「上传附件 + 新建房间」）──
history.push({ role: "user", content: q1 });
const t1 = await chat(history, "埋代号");
history.push({ role: "assistant", content: t1.text });
rows.push({ round: 1, ms: t1.ms, text: t1.text, ok: null, note: "埋代号（首轮：上传附件 + 建房）" });
console.log(`[1] ${t1.ms}ms  回复=${JSON.stringify(t1.text.slice(0, 60))}`);

// ── 第 2~N 轮：每轮都问代号（后续轮应复用房间、只发增量）──
for (let i = 2; i <= ROUNDS; i++) {
  const ask = LOOSE ? "刚才让你记的代号是什么？" : "刚才让你记的代号是什么？只回答代号本身。";
  history.push({ role: "user", content: ask });
  const t = await chat(history, `第${i}轮`);
  history.push({ role: "assistant", content: t.text });

  const ok = t.text.includes(CODE) || t.text.includes("7391");
  rows.push({ round: i, ms: t.ms, text: t.text, ok, note: ok ? "✅ 记得" : "❌ 忘了" });
  console.log(`[${i}] ${t.ms}ms  ${ok ? "✅ 记得" : "❌ 忘了"}  回复=${JSON.stringify(t.text.slice(0, 60))}`);
}

// ── 汇总 ──
const recalled = rows.filter((r) => r.ok === true).length;
const tested = rows.filter((r) => r.ok !== null).length;

console.log("\n=== 结论 ===");
console.log(`① 首轮埋代号：${rows[0].text ? "✅ 有回复" : "❌ 空回复"}`);
console.log(`② 后续 ${tested} 轮回忆：${recalled}/${tested} ${recalled === tested ? "✅ 全部记得（房间复用在起作用）" : "⚠️ 有丢失"}`);
console.log(`③ 会话池大小：${I.sessionStore.size}`);
console.log(`④ 平均耗时：${Math.round(rows.slice(1).reduce((s, r) => s + r.ms, 0) / Math.max(1, rows.length - 1))}ms/轮（后续轮）`);

if (recalled < tested) {
  console.log("\n失败轮次明细：");
  for (const r of rows.filter((x) => x.ok === false)) {
    console.log(`  第${r.round}轮 → ${JSON.stringify(r.text.slice(0, 150))}`);
  }
}