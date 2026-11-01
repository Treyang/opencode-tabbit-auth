// 验证 runWithRetry 的重试保护是否生效
// 用法：bun test-retry.mjs [模型] [轮次]
import { _internal } from "../index.mjs";
import { readFileSync } from "node:fs";

const { TabbitClient, runWithRetry } = _internal;

const model = process.argv[2] ?? "Claude-Sonnet-5.5";
const rounds = Number(process.argv[3] ?? 3);

const cookie = readFileSync("/tmp/tb_cookie.txt", "utf8").trim();
const client = new TabbitClient(cookie);

const prompt = `你是工具调用助手。

【可用工具】
{"name":"read_file","description":"读取本机文件内容","parameters":{"type":"object","properties":{"path":{"type":"string","description":"文件绝对路径"}},"required":["path"]}}

【调用规则】
需要读文件时，只输出下面这一种 JSON，不要加任何解释、不要加围栏：
{"tool_calls":[{"name":"工具名","arguments":{...}}]}

用户：帮我读一下 /etc/hosts 的内容`;

let ok = 0;
for (let i = 1; i <= rounds; i++) {
  const t0 = Date.now();
  const r = await runWithRetry({ client, model, prompt }).catch((e) => ({
    text: "",
    nativeTools: [],
    error: String(e?.message ?? e),
  }));
  const ms = Date.now() - t0;
  const good = (r.text ?? "").includes("tool_calls") && (r.nativeTools ?? []).length === 0;
  if (good) ok++;
  const preview = (r.text ?? "").replace(/\s+/g, " ").slice(0, 70);
  console.log(
    `第 ${i} 次: ${good ? "✅" : "❌"} attempts=${r.attempts ?? "?"} ${ms}ms ${r.lastFailure ? "[" + r.lastFailure + "] " : ""}${preview}`,
  );
}
console.log(`\n${model}：成功 ${ok}/${rounds}`);
