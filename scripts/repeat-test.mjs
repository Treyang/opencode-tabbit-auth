// 稳定性验证：同一模型同一 prompt 连续跑 N 次，看走文本路径还是原生路径
import { _internal as I } from "../index.mjs";
import { randomUUID } from "node:crypto";
import fs from "node:fs";

const cookie = fs.readFileSync("/tmp/tb_cookie.txt", "utf8").trim();
const c = new I.TabbitClient(cookie);

const tools = [{
  type: "function",
  function: {
    name: "read_file",
    description: "读取文件内容",
    parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
  },
}];

const MODEL = process.argv[2] || "Claude-Sonnet-5.5";
const ROUNDS = Number(process.argv[3] || 3);

async function once(round) {
  const content = I.messagesToPrompt([{ role: "user", content: "读一下 /etc/hosts" }], tools);
  const room = await c.createRoom();
  const ctrl = new AbortController();
  const out = { native: [], text: "" };
  const stream = await c.join(room, ctrl.signal);
  const sse = I.readSSE(stream, (name, payload) => {
    const p = payload?.payload ?? {};
    if (p.chunk_type === "message_tool_calls") {
      for (const t of p.chunk_payload?.tool_calls ?? []) out.native.push(t.function?.name);
    }
    if (name === "assistant_message_delta" && p.delta) out.text += p.delta;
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
      metadatas: { html_content: "<p>read /etc/hosts</p>" },
      page_info_list: [],
      is_mobile: false,
      agent_mode: false,
    },
  };

  const res = await fetch("https://web.tabbit.ai/api/v3/chat/rooms/" + room + "/runs", {
    method: "POST",
    headers: c.headers(),
    body: JSON.stringify(body),
  });
  const j = await res.json().catch(() => ({}));
  if (!j.run_id) {
    ctrl.abort();
    sse.stop();
    return "拒绝 " + res.status;
  }
  await new Promise((r) => setTimeout(r, 18000));
  ctrl.abort();
  sse.stop();

  const parsed = I.parseToolCalls(out.text);
  if (parsed && parsed.length) return "TEXT(" + parsed.map((t) => t.name).join(",") + ")";
  if (out.native.length) return "NATIVE(" + out.native.join(",") + ")";
  if (out.text.trim()) return "NO_TOOL(" + out.text.slice(0, 40).replace(/\s+/g, " ") + ")";
  return "EMPTY";
}

console.log("模型: " + MODEL + "  轮次: " + ROUNDS);
for (let i = 1; i <= ROUNDS; i++) {
  const r = await once(i);
  console.log("  第 " + i + " 次: " + r);
}
