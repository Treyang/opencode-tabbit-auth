// 验证一个**从未验证过**的前提：在已经建好的房间里「追加新附件」，模型读不读得到。
//
// 为什么重要：工具结果动辄几十 KB，塞不进 21,500 字符的单条消息上限，
// 导致每次都「增量对不上 → 降级重建 → 全量重传」。如果同房间能追加附件，
// 增量就能走附件绕开这个上限，房间也保住了。
//
// 用法：bun scripts/test-delta-attach.mjs [模型]
import { _internal as I } from "../index.mjs";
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

const client = new I.TabbitClient(cookie);

const A = "珊瑚-1001"; // 首条附件里的代号
const B = "翡翠-2002"; // 追加附件里的代号

/** 发一条消息，打印耗时 / 房间 / 文本 */
async function say(label, prompt, { roomId = null, references = [] } = {}) {
  const t0 = Date.now();
  let streamed = "";
  const r = await I.runOnce({
    client,
    model: MODEL,
    prompt,
    roomId,
    references,
    onDelta: (d) => {
      streamed += d;
    },
  });
  const ms = Date.now() - t0;
  const text = streamed || r.text || "";
  console.log(
    `[${label}] ${ms}ms  room=${(r.roomId ?? "").slice(0, 8)}  ` +
      `复用=${r.reused ? "是" : "否"}  文本=${JSON.stringify(text.slice(0, 140))}`
  );
  return { ...r, text, ms };
}

console.log(`\n=== 同房间追加附件验证  模型=${MODEL} ===\n`);

// ── ① 首条：新建房间 + 上传附件 A ──
const fileA = await client.uploadDocument(
  `这是一条测试记录。\n\n代号 A = ${A}\n`,
  "context-1.md"
);
console.log(`上传 A：${String(fileA.fileId).slice(0, 12)}…  ${fileA.size} 字节`);
const r1 = await say("① 首条  ", "@context-1.md 附件里有一条信息，请读一下并记住。", {
  references: [I.buildReference(fileA)],
});
const roomId = r1.roomId;
console.log(`  → 房间 ${String(roomId).slice(0, 8)}…`);

// ── ② 同房间 + 追加一个新附件 B（关键：不重建房间）──
const fileB = await client.uploadDocument(
  `这是后来补充的一条信息。\n\n代号 B = ${B}\n`,
  "context-2.md"
);
console.log(`上传 B：${String(fileB.fileId).slice(0, 12)}…  ${fileB.size} 字节`);
const r2 = await say("② 追加  ", "@context-2.md 这里还有一条补充信息，请一起记住。", {
  roomId,
  references: [I.buildReference(fileB)],
});

// ── ③ 同房间 + 不带任何附件，只问两个字 ──
const r3 = await say("③ 追问  ", "刚才让你记住的两个代号分别是什么？", { roomId });

const hasA = r3.text.includes(A) || r3.text.includes("1001");
const hasB = r3.text.includes(B) || r3.text.includes("2002");

console.log("\n=== 结论 ===");
console.log(`① 首条上传 + 建房：${r1.text ? "✅ 有回复" : "❌ 空回复"}`);
console.log(`② 同房间追加附件：${r2.text ? "✅ 有回复" : "❌ 空回复"}`);
console.log(`③ 两个代号：A=${hasA ? "✅ 记得" : "❌ 丢了"}  B=${hasB ? "✅ 记得" : "❌ 丢了"}`);

if (hasA && hasB) {
  console.log("\n✅ 同房间追加附件**可行** —— 增量走附件方案成立。");
} else if (hasB && !hasA) {
  console.log("\n⚠️ 只记得 B —— 新附件可能把旧附件顶掉了，得看服务端历史确认。");
} else if (hasA && !hasB) {
  console.log("\n❌ 新附件**没被读到** —— 增量走附件方案不成立。");
} else {
  console.log("\n❌ 两个都没答出来，需翻 magpie 日志看是哪一步挂了。");
}