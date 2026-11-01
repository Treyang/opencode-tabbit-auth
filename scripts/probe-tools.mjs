// 多模型对照：谁能在 agent_plan_mode_enabled=false + 工具提示词下输出 tool_calls，以及选哪个工具名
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
const content = I.messagesToPrompt([{ role: "user", content: "读一下 /etc/hosts" }], tools);

async function test(model) {
  try {
    const room = await c.createRoom();
    const ctrl = new AbortController();
    const out = { tools: [], text: "" };
    const stream = await c.join(room, ctrl.signal);
    const sse = I.readSSE(stream, (name, payload) => {
      const p = payload?.payload ?? {};
      if (p.chunk_type === "message_tool_calls") {
        for (const t of p.chunk_payload?.tool_calls ?? []) out.tools.push(t.function?.name);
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
        selected_model: model,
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
      console.log("[" + model + "] 拒绝 " + res.status + ": " + JSON.stringify(j).slice(0, 120));
      ctrl.abort();
      sse.stop();
      return;
    }
    await new Promise((r) => setTimeout(r, 20000));
    ctrl.abort();
    sse.stop();
    console.log("[" + model + "] 工具=" + JSON.stringify(out.tools) + "  文本=" + JSON.stringify(out.text.slice(0, 70)));
  } catch (e) {
    console.log("[" + model + "] 异常: " + (e && e.message ? e.message : String(e)));
  }
}

for (const m of ["Default", "Claude-Sonnet-5.5", "Gemini-3.8-Flash"]) await test(m);
