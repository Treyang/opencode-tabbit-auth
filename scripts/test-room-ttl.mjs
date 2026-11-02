// 测 **Tabbit 服务端**的 room 能活多久。
//
// 背景：本地 `SESSION_TTL_MS = 30 分钟` 只是内存假设，进程一重启就全空，
// 跟服务端记多久完全是两码事。这个脚本直接拿一个「活了很多小时」的 roomId 去撞：
//   ① join 读 message_history —— 零模型调用，只看服务端认不认这个房间
//   ② 加 --send 才发一句话 —— 验证模型在这个老房间里还能不能正常对话
//
// 用法：
//   bun scripts/test-room-ttl.mjs <roomId>            只查历史，不花额度
//   bun scripts/test-room-ttl.mjs <roomId> --send     再发一句（会调一次模型）
//   bun scripts/test-room-ttl.mjs <roomId> --send <模型>
import { _internal as I } from "../index.mjs";
import { readFileSync } from "node:fs";
import os from "node:os";

const ROOM = process.argv[2];
const send = process.argv.includes("--send");
const modelArg = process.argv.slice(3).find((a) => !a.startsWith("--"));
const MODEL = modelArg || "Default";

if (!ROOM || ROOM.startsWith("--")) {
  console.error("用法: bun scripts/test-room-ttl.mjs <roomId> [--send] [模型]");
  process.exit(1);
}

const authFile = os.homedir() + "/.config/magpie/plugin-auth.json";
const cookie = JSON.parse(readFileSync(authFile, "utf8")).tabbit?.access;
if (!cookie) {
  console.error("❌ 读不到 tabbit 登录态");
  process.exit(1);
}

const client = new I.TabbitClient(cookie);

console.log("\n=== Tabbit 服务端 room 存活测试 ===");
console.log(`房间：${ROOM}`);
console.log(`现在：${new Date().toLocaleString("zh-CN")}\n`);

// ── ① join 读历史（零模型调用）──
const t0 = Date.now();
let msgs = null;
let gotHistory = false;

const body = await client.join(ROOM);
const pump = I.readSSE(body, (name, parsed) => {
  if (name === "message_history") {
    gotHistory = true;
    const p = parsed?.payload ?? parsed;
    msgs = p?.messages ?? p?.history ?? null;
    if (!msgs) {
      console.log("  [原始结构]", JSON.stringify(parsed).slice(0, 400));
    }
  }
});

// 等最多 10 秒拿历史，拿不到就算了（room 可能已经不存在）
await Promise.race([pump, new Promise((r) => setTimeout(r, 10_000))]);
const ms = Date.now() - t0;

console.log(`[① join] ${ms}ms  收到 message_history=${gotHistory ? "是" : "否"}`);

if (!gotHistory) {
  console.log("\n❌ 房间已经查不到历史 —— 服务端大概率把这个 room 回收了。");
  process.exit(0);
}

const list = Array.isArray(msgs) ? msgs : [];
console.log(`  → 历史 ${list.length} 条`);
if (list.length) {
  const first = list[0];
  const last = list[list.length - 1];
  console.log(`  → 最早一条 role=${first?.role ?? "?"} 时间=${first?.created_at ?? "?"}`);
  console.log(`  → 最新一条 role=${last?.role ?? "?"} 时间=${last?.created_at ?? "?"}`);
  const preview = String(last?.content ?? "").slice(0, 80).replace(/\n/g, " ");
  console.log(`  → 最新内容: ${JSON.stringify(preview)}`);
}

// ── ② 可选：在这个老房间里发一句话 ──
if (send && list.length) {
  console.log(`\n=== ② 在老房间里发一句话（模型=${MODEL}）===`);
  const t1 = Date.now();
  let streamed = "";
  try {
    const r = await I.runOnce({
      client,
      model: MODEL,
      prompt: "我们之前聊过这个项目的版本号，你还记得是多少吗？只回答版本号就行。",
      roomId: ROOM,
      onDelta: (d) => {
        streamed += d;
      },
    });
    const text = streamed || r.text || "";
    console.log(`[② 发送] ${Date.now() - t1}ms  文本=${JSON.stringify(text.slice(0, 200))}`);
    console.log(`\n${text.includes("0.9") ? "✅ 记得上下文" : "⚠️ 没答出版本号（可能已失忆或被回收）"}`);
  } catch (e) {
    console.log(`[② 发送] ❌ 失败: ${e?.message ?? e}`);
  }
} else if (!send) {
  console.log("\n（加 --send 可以再发一句话，验证模型还能不能在这个房间正常对话）");
}

console.log("");