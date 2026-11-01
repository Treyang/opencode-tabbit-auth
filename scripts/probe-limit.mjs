// 直接发一次 /runs，打印原始响应，用来分辨「长度超限」和「真的额度不足」
// 用法：bun probe-limit.mjs "<模型>" <字符数>
import { _internal } from "../index.mjs";
import { readFileSync } from "node:fs";

const { TabbitClient } = _internal;
const model = process.argv[2] ?? "Default";
const n = Number(process.argv[3] ?? 30000);

const cookie = readFileSync("/tmp/tb_cookie.txt", "utf8").trim();
const client = new TabbitClient(cookie);

const filler = "这是一段用于测试上下文长度的填充文本。".repeat(Math.ceil(n / 20)).slice(0, n);
const prompt = `${filler}\n\n【定位标记-${n}】`;

console.log(`模型=${model} 字符数=${n}（约 ${Math.round(n / 1.5)} token 估计）`);

const roomId = await client.createRoom();
console.log(`房间: ${roomId}`);

const res = await fetch(`https://web.tabbit.ai/api/v3/chat/rooms/${roomId}/runs`, {
  method: "POST",
  headers: client.headers(),
  body: JSON.stringify({
    client_run_id: `tab_${crypto.randomUUID()}`,
    client_message_id: `tab_${crypto.randomUUID()}`,
    agent_plan_mode_enabled: true,
    input_payload: {
      task_name: "chat",
      content: prompt,
      parent_message_id: null,
      selected_model: model,
      references: [],
      metadatas: { html_content: `<p>${prompt.slice(0, 200)}</p>` },
      page_info_list: [],
      is_mobile: false,
      agent_mode: false,
    },
  }),
});

console.log(`HTTP ${res.status}`);
const text = await res.text();
console.log("响应体:", text.slice(0, 600));
