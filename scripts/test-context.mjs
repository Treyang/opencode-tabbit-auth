// 测 Tabbit 真实上下文上限：发 N 字符填充 + 末尾埋标记，看模型能否答出标记里的数字。
// 用法：bun test-context.mjs "<模型>" "10000,30000,60000"
import { _internal } from "../index.mjs";
import { readFileSync } from "node:fs";

const { TabbitClient, runWithRetry } = _internal;

const model = process.argv[2] ?? "Default";
const sizes = (process.argv[3] ?? "10000,30000,60000").split(",").map(Number);

const cookie = readFileSync("/tmp/tb_cookie.txt", "utf8").trim();
const client = new TabbitClient(cookie);

console.log(`模型: ${model}  档位: ${sizes.join(", ")} 字符\n`);

for (const n of sizes) {
  const filler = "这是一段用于测试上下文长度的填充文本。".repeat(Math.ceil(n / 20)).slice(0, n);
  const prompt = `${filler}\n\n【定位标记-${n}】\n\n上面这段文字最后一行有一个方括号标记，请只输出方括号里面的数字，不要任何解释。`;

  const t0 = Date.now();
  try {
    const r = await runWithRetry({ client, model, prompt, maxAttempts: 1, signal: AbortSignal.timeout(180_000) });
    const ms = Date.now() - t0;
    const reply = (r.text ?? "").trim();
    const ok = reply.includes(String(n));
    console.log(
      `${n} 字符: ${ok ? "✅ 读到了" : "❌ 没读到/被截断"}  ${ms}ms  原生工具=${(r.nativeTools ?? []).join(",") || "无"}  回复="${reply.slice(0, 50)}"`,
    );
  } catch (e) {
    console.log(`${n} 字符: 💥 ${String(e?.message ?? e).slice(0, 120)}`);
  }
}
