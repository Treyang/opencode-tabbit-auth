// 端到端验证：模型能否真的充当「工具调用后端」——两轮闭环（调用 → 真执行 → 结果回填 → 最终回答）
import { _internal as I } from "../index.mjs";
import { randomUUID } from "node:crypto";
import fs from "node:fs";

const cookie = fs.readFileSync("/tmp/tb_cookie.txt", "utf8").trim();
const c = new I.TabbitClient(cookie);

const MODEL = process.argv[2] || "Claude-Sonnet-5.5";

const tools = [{
  type: "function",
  function: {
    name: "read_file",
    description: "读取本机文件内容",
    parameters: { type: "object", properties: { path: { type: "string", description: "文件绝对路径" } }, required: ["path"] },
  },
}];

// 真正可执行的工具实现
function execTool(name, args) {
  if (name === "read_file") {
    try {
      const text = fs.readFileSync(args.path, "utf8");
      return { ok: true, content: text.slice(0, 3000) };
    } catch (e) {
      return { ok: false, error: String(e.message) };
    }
  }
  return { ok: false, error: "未知工具: " + name };
}

async function runTurn(roomId, content, label) {
  const ctrl = new AbortController();
  const out = { native: [], text: "", done: false };
  const stream = await c.join(roomId, ctrl.signal);
  const sse = I.readSSE(stream, (name, payload) => {
    const p = payload?.payload ?? {};
    if (p.chunk_type === "message_tool_calls") {
      for (const t of p.chunk_payload?.tool_calls ?? []) out.native.push(t.function?.name);
    }
    if (name === "assistant_message_delta" && p.delta) out.text += p.delta;
    if (name === "run_completed" || name === "run_failed") out.done = true;
  });

  const body = {
    client_run_id: "tab_" + randomUUID(),
    client_message_id: "tab_" + randomUUID(),
    agent_plan_mode_enabled: false,
    input_payload: {
      task_name: "chat",
      content,
      parent_message_id: null,
      selected_model: MODEL,
      references: [],
      metadatas: { html_content: "<p>" + content.slice(0, 200).replace(/[<>]/g, "") + "</p>" },
      page_info_list: [],
      is_mobile: false,
      agent_mode: false,
    },
  };

  const res = await fetch("https://web.tabbit.ai/api/v3/chat/rooms/" + roomId + "/runs", {
    method: "POST",
    headers: c.headers(),
    body: JSON.stringify(body),
  });
  const j = await res.json().catch(() => ({}));
  if (!j.run_id) {
    ctrl.abort();
    sse.stop();
    throw new Error(label + " 发消息被拒: " + res.status + " " + JSON.stringify(j).slice(0, 120));
  }
  // 等事件收敛：最多 40 秒，done 后多等 1.5 秒收尾
  for (let i = 0; i < 80 && !out.done; i++) await new Promise((r) => setTimeout(r, 500));
  await new Promise((r) => setTimeout(r, 1500));
  ctrl.abort();
  sse.stop();
  return out;
}

async function main() {
  console.log("=== 模型: " + MODEL + " ===");
  const room = await c.createRoom();
  console.log("房间: " + room);

  // ── 第一轮：让模型调工具 ──
  const q1 = "读一下 /etc/hosts 这个文件，然后用一句话告诉我里面有哪些主机名。";
  const content1 = I.messagesToPrompt([{ role: "user", content: q1 }], tools);
  const t1 = await runTurn(room, content1, "第1轮");

  const calls = I.parseToolCalls(t1.text) || [];
  console.log("第1轮 → 原生工具: " + JSON.stringify(t1.native) + " | 文本工具: " + JSON.stringify(calls.map((x) => x.name)));
  console.log("第1轮 → 文本原文前 200: " + JSON.stringify(t1.text.slice(0, 200)));

  if (!calls.length) {
    console.log("❌ 第一轮没有拿到属于我们的 tool_calls，闭环无法继续。");
    return;
  }

  // ── 执行工具 ──
  const call = calls[0];
  const result = execTool(call.name, call.arguments || {});
  console.log("执行 " + call.name + "(" + JSON.stringify(call.arguments) + ") → ok=" + result.ok + " 长度=" + (result.content || result.error || "").length);

  // ── 第二轮：把工具结果回填，看模型能否基于结果作答 ──
  const messages = [
    { role: "user", content: q1 },
    { role: "assistant", content: JSON.stringify({ tool_calls: calls }) },
    { role: "tool", content: JSON.stringify(result) },
  ];
  const content2 = I.messagesToPrompt(messages, tools);
  const t2 = await runTurn(room, content2, "第2轮");
  const finalText = (t2.text || "").trim();
  const calls2 = I.parseToolCalls(t2.text) || [];

  console.log("第2轮 → 文本: " + JSON.stringify(finalText.slice(0, 300)));
  console.log("第2轮 → 又调工具?: " + JSON.stringify(calls2.map((x) => x.name)));

  // ── 判定 ──
  const hosts = fs.readFileSync("/etc/hosts", "utf8");
  const hostnames = hosts.split("\n").filter((l) => l && !l.trim().startsWith("#")).join(" ");
  console.log("真实 /etc/hosts 有效行: " + JSON.stringify(hostnames.slice(0, 120)));

  const answered = finalText.length > 10 && !calls2.length;
  const leaked = /agent_v2_subagent|browser_task_tool/.test(finalText);
  console.log("");
  console.log("=== 结论 ===");
  console.log("① 模型按我们格式吐 tool_calls: " + (calls.length ? "✅" : "❌"));
  console.log("② 工具结果回填后能继续作答: " + (answered ? "✅" : "❌"));
  console.log("③ 答案里混入 Tabbit 内部工具痕迹: " + (leaked ? "⚠️ 有" : "✅ 无"));
  console.log("④ 整体可当工具后端: " + (calls.length && answered && !leaked ? "✅ 可行" : "❌ 不可行"));
}

main().catch((e) => {
  console.error("致命错误: " + (e && e.stack ? e.stack : e));
  process.exit(1);
});
