/**
 * M4 离线单测：会话池、指纹分流、增量发送、附件上传。
 *
 * 全部不联网、不消耗额度：fetch 用 mock 顶替。
 * 跑法：bun scripts/test-session.mjs
 */
import { _internal as I, TabbitAuthPlugin } from "../index.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let pass = 0;
let fail = 0;
function ok(name, cond, extra) {
  if (cond) {
    pass++;
    console.log(`PASS ${name}`);
  } else {
    fail++;
    console.error(`FAIL ${name}${extra !== undefined ? ` —— ${extra}` : ""}`);
  }
}

// ───────────────────────────── A. 会话指纹 ─────────────────────────────

const base = [
  { role: "system", content: "你是助手" },
  { role: "user", content: "你好" },
];
const later = [
  ...base,
  { role: "assistant", content: "在" },
  { role: "user", content: "继续" },
];

const fp1 = await I.fingerprintOf(base);
const fp2 = await I.fingerprintOf(later);
ok("同一段对话不同轮次指纹相同", fp1 === fp2, `${fp1} vs ${fp2}`);
ok("指纹是 32 位小写 hex", /^[0-9a-f]{32}$/.test(fp1), fp1);

const fpSys = await I.fingerprintOf([
  { role: "system", content: "换个提示词" },
  { role: "user", content: "你好" },
]);
ok("系统提示词变了指纹就变", fp1 !== fpSys);

const fpFirst = await I.fingerprintOf([
  { role: "system", content: "你是助手" },
  { role: "user", content: "别的开场" },
]);
ok("首条消息变了指纹就变", fp1 !== fpFirst);

// ───────────────────────────── B. 增量发送 ─────────────────────────────

const inc = I.buildIncrementalPrompt(later, 2, []);
ok("增量只发新消息", inc !== null && inc.includes("继续") && !inc.includes("你好"), inc);
ok("增量带角色人称", inc !== null && inc.includes("用户：继续"), inc);

ok("历史变短返回 null", I.buildIncrementalPrompt(base, 5, []) === null);
ok("没有新消息返回 null", I.buildIncrementalPrompt(base, 2, []) === null);

const toolLoop = [
  { role: "user", content: "看看 /var/log" },
  {
    role: "assistant",
    content: null,
    tool_calls: [
      { id: "c1", type: "function", function: { name: "list_dir", arguments: '{"dir":"/var/log"}' } },
    ],
  },
  { role: "tool", content: "a.log b.log" },
];
const incTool = I.buildIncrementalPrompt(toolLoop, 1, []);
ok("工具循环：说明调了什么工具", incTool !== null && incTool.includes("调用工具 list_dir"), incTool);
ok("工具循环：带上工具结果", incTool !== null && incTool.includes("a.log b.log"), incTool);

const huge = [{ role: "user", content: "x".repeat(25_000) }];
// v0.9.5 起：超限**不再返回 null**（null 只留给「历史变短 / 没新消息」这种真没法增量的情况），
// 而是把完整文本交回去，由 prepare() 判定走「附件通道」—— 房间因此不用重建。
const hugeInc = I.buildIncrementalPrompt(huge, 0, []);
ok(
  "增量超 21.5K 仍返回完整文本（改走附件通道）",
  typeof hugeInc === "string" && hugeInc.length > I.MAX_PROMPT_CHARS,
  `len=${hugeInc?.length}`,
);

// 增量也要带工具定义，否则后续轮模型会忘了格式
const incWithTools = I.buildIncrementalPrompt(later, 2, [
  { type: "function", function: { name: "read_file", description: "读文件", parameters: {} } },
]);
ok("增量仍带工具定义", incWithTools !== null && incWithTools.includes("【任务说明】"), incWithTools?.slice(0, 40));

// ───────────────────── C. messagesToPrompt 的 limit 开关 ─────────────────────

const many = [];
for (let i = 0; i < 200; i++) many.push({ role: "user", content: `第 ${i} 条消息 `.repeat(20) });
const clipped = I.messagesToPrompt(many, [], 20_000);
const full = I.messagesToPrompt(many, [], Infinity);
ok("默认按 20000 截断", clipped.length <= 20_000, `len=${clipped.length}`);
ok("Infinity 不截断（首轮上传用）", full.length > 20_000, `len=${full.length}`);
ok("Infinity 保留最早内容", full.includes("第 0 条消息"));
ok("截断版丢掉最早内容", !clipped.includes("第 0 条消息"));

// ───────────────────────────── D. 会话池 ─────────────────────────────

const store = new I.SessionStore({ max: 2, ttl: 10_000 });
store.set("a", { roomId: "r-a" });
await sleep(3);
store.set("b", { roomId: "r-b" });
await sleep(3);
ok("get 命中", store.get("a")?.roomId === "r-a");
await sleep(3);
store.set("c", { roomId: "r-c" }); // 超过 max=2，a 被 get 刷新过，该淘汰 b
ok("超过上限按最久未用淘汰", store.size === 2, `size=${store.size}`);
ok("被淘汰的是 b", store.get("b") === null && store.get("a") !== null && store.get("c") !== null);

const store2 = new I.SessionStore({ max: 5, ttl: 30 });
store2.set("x", { roomId: "r-x" });
ok("TTL 内可读", store2.get("x") !== null);
await sleep(60);
ok("TTL 过期后读不到", store2.get("x") === null && store2.size === 0);

// ───────────────────────── E. references 结构 ─────────────────────────

const ref = I.buildReference({
  fileId: "abc123",
  originalName: "context.md",
  uploadedName: "context.md.txt",
  size: 999,
});
ok("reference type 是 document", ref.type === "document");
ok("reference title 用原文件名", ref.title === "context.md");
ok("metadata.file_id 对上", ref.metadata?.file_id === "abc123");
ok("file_details 存在", Array.isArray(ref.metadata?.file_details));
ok("file_details 带原始名和上传名", ref.metadata.file_details[0].original_name === "context.md" && ref.metadata.file_details[0].uploaded_name === "context.md.txt");
ok("content_mode 是 raw_text", ref.metadata.file_details[0].content_mode === "raw_text");
ok("truncated 明确为 false", ref.metadata.file_details[0].truncated === false);

// ───────────────────── F. splitMessages / renderLine ─────────────────────

const { sys, convo } = I.splitMessages([
  { role: "system", content: "s" },
  { role: "developer", content: "d" },
  { role: "user", content: "u" },
  { role: "tool", content: "t" },
]);
ok("splitMessages 收 system + developer", sys.length === 2 && sys[0] === "s" && sys[1] === "d");
ok("splitMessages 保留 user/tool", convo.length === 2 && convo[0].role === "user" && convo[1].role === "tool");
ok("renderLine 三种人称", I.renderLine({ role: "user", content: "x" }) === "用户：x" && I.renderLine({ role: "tool", content: "y" }) === "工具结果：y");
ok(
  "renderLine 给纯 tool_calls 的 assistant 兜底",
  I.renderLine({
    role: "assistant",
    content: "",
    raw: { tool_calls: [{ function: { name: "read_file" } }] },
  }).includes("调用工具 read_file"),
);

// ─────────────── G. uploadDocument 三请求顺序与载荷（mock fetch） ───────────────

const calls = [];
const origFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  calls.push({ url: u, method: init.method ?? "GET", body: init.body });
  if (u.includes("presigned-upload-url")) {
    return Response.json({
      url: "https://cos.example/put/1",
      expires_in: 3600,
      file_id: "f".repeat(32),
      status: "ok",
    });
  }
  if (u.startsWith("https://cos.example")) return new Response("", { status: 200 });
  if (u.includes("complete-upload")) return Response.json({ status: "ok" });
  return new Response("{}", { status: 404 });
};

let uploaded = null;
let uploadErr = null;
try {
  uploaded = await new I.TabbitClient("token=xxx").uploadDocument("hello", "ctx.md");
} catch (e) {
  uploadErr = e;
}
globalThis.fetch = origFetch;

ok("uploadDocument 不抛错", uploadErr === null, uploadErr?.message);
ok("发了三次请求（presigned / PUT / complete）", calls.length === 3, `calls=${calls.length}`);
ok("第 1 步是 presigned", calls[0]?.url.includes("presigned-upload-url"));
const p1 = calls[0] ? JSON.parse(calls[0].body) : {};
ok("presigned 上传名带 .txt", p1.original_filename === "ctx.md.txt", p1.original_filename);
ok("presigned 文件类别是 document", p1.file_category === "document");
ok("presigned 尺寸按字节算", p1.file_size === 5, String(p1.file_size));
ok("第 2 步是 PUT 到签名地址", calls[1]?.method === "PUT" && calls[1]?.url === "https://cos.example/put/1");
ok("第 3 步 complete 带上 file_id", calls[2] && JSON.parse(calls[2].body).file_id === "f".repeat(32));
ok("返回 fileId", uploaded?.fileId === "f".repeat(32));
ok("返回 size", uploaded?.size === 5);

// ────── H. 端到端：首轮建档上传，第二轮必须复用房间发增量（mock 全链路） ──────

const e2e = [];
let roomSeq = 0;
let runSeq = 0;
const seenRuns = [];
let failNextJoin = false; // 置 true 后，下一次 join 返回错误事件，用来逼出「重试降级重建」
const uploadedMds = []; // 每次 PUT 到云盘的附件正文

function sseStream(events) {
  const enc = new TextEncoder();
  return new ReadableStream({
    start(c) {
      for (const [name, data] of events) {
        c.enqueue(enc.encode(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`));
      }
      c.close();
    },
  });
}

const e2eFetch = async (url, init = {}) => {
  const u = String(url);
  let body = null;
  try {
    body = init.body ? JSON.parse(init.body) : null;
  } catch {
    body = null;
  }
  e2e.push({ url: u, method: init.method ?? "GET", body });

  if (u.includes("presigned-upload-url")) {
    return Response.json({ url: "https://cos.example/put/x", file_id: "e".repeat(32), status: "ok" });
  }
  if (u.startsWith("https://cos.example")) {
    // PUT 的 body 是 Uint8Array，直接 String() 会变成「227,128,144,...」的字节列表
    const b = init.body;
    uploadedMds.push(typeof b === "string" ? b : new TextDecoder().decode(b ?? new Uint8Array()));
    return new Response("", { status: 200 });
  }
  if (u.includes("complete-upload")) return Response.json({ status: "ok" });
  if (u.endsWith("/panel/session")) return Response.json({ chat_session_id: `room-${++roomSeq}` });
  if (u.includes("/join")) {
    if (failNextJoin) {
      failNextJoin = false;
      return new Response(
        sseStream([
          ["message_history", { payload: { messages: [] } }],
          ["run_failed", { payload: { message: "mock 故意失败" } }],
        ]),
        { status: 200 },
      );
    }
    return new Response(
      sseStream([
        ["message_history", { payload: { messages: [] } }],
        ["assistant_message_delta", { payload: { delta: "好的" } }],
        ["run_completed", { payload: {} }],
      ]),
      { status: 200 },
    );
  }
  if (u.includes("/runs")) {
    seenRuns.push({ room: u.match(/rooms\/([^/]+)\/runs/)?.[1], content: body?.input_payload?.content ?? "" });
    return Response.json({ run_id: `run-${++runSeq}` });
  }
  return new Response("{}", { status: 404 });
};

I.sessionStore.clear();
const origE2EFetch = globalThis.fetch;
globalThis.fetch = e2eFetch;

let e2eErr = null;
try {
  const hooks = await TabbitAuthPlugin();
  const loaded = await hooks.auth.loader(async () => ({ type: "oauth", access: "token=xxx" }));
  const call = (messages) =>
    loaded.fetch("http://127.0.0.1:3425/v1/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model: "Default", messages, stream: false }),
    });

  const sys = { role: "system", content: "你是助手" };
  const turn1 = [sys, { role: "user", content: "记住代号是蓝色鲸鱼" }];
  const turn2 = [
    ...turn1,
    { role: "assistant", content: "记住了" },
    { role: "user", content: "代号是什么" },
  ];

  const r1 = await call(turn1);
  const j1 = await r1.json();
  const r2 = await call(turn2);
  const j2 = await r2.json();

  const firstSessionCreates = e2e.filter((c) => c.url.endsWith("/panel/session")).length;
  const uploads = e2e.filter((c) => c.url.includes("presigned-upload-url")).length;

  ok("端到端：第一轮返回了内容", (j1.choices?.[0]?.message?.content ?? "").includes("好的"), JSON.stringify(j1).slice(0, 120));
  ok("端到端：第一轮建了 1 个房间", firstSessionCreates === 1, `creates=${firstSessionCreates}`);
  ok("端到端：第一轮上传了上下文文件", uploads === 1, `uploads=${uploads}`);
  ok("端到端：第二轮没有再建房（复用房间）", firstSessionCreates === 1, `creates=${firstSessionCreates}`);
  ok("端到端：第二轮没有再上传（复用 file_id）", uploads === 1, `uploads=${uploads}`);
  ok("端到端：两轮发进了同一个房间", seenRuns.length === 2 && seenRuns[0].room === seenRuns[1].room, JSON.stringify(seenRuns.map((x) => x.room)));
  ok("端到端：第一轮 content 是 @文件 引导语", seenRuns[0]?.content?.startsWith("@tabbit-context.md"), seenRuns[0]?.content);
  ok("端到端：第二轮只发增量（有新问题）", seenRuns[1]?.content?.includes("代号是什么"), seenRuns[1]?.content);
  ok("端到端：第二轮不带首轮原文", !seenRuns[1]?.content?.includes("记住代号是蓝色鲸鱼"), seenRuns[1]?.content);
  ok("端到端：第二轮返回了内容", (j2.choices?.[0]?.message?.content ?? "").includes("好的"));
  ok("端到端：会话池记了 1 条", I.sessionStore.size === 1, `size=${I.sessionStore.size}`);

  const cachedEntry = [...I.sessionStore.map.values()][0];
  ok("端到端：sentCount 记到 4 条", cachedEntry?.sentCount === 4, String(cachedEntry?.sentCount));

  // ── 第三轮：复用房间的第一次尝试被故意打挂 → 应降级重建，并**重新上传**完整上下文 ──
  // 回归保护：曾经这里是坑 —— 重试时继承了跨请求的旧附件，导致新消息整段漏掉。
  failNextJoin = true;
  const turn3 = [
    ...turn2,
    { role: "assistant", content: "好的" },
    { role: "user", content: "再说一遍代号" },
  ];
  await call(turn3);

  const uploads3 = e2e.filter((c) => c.url.includes("presigned-upload-url")).length;
  const creates3 = e2e.filter((c) => c.url.endsWith("/panel/session")).length;
  ok("端到端：失败重试后重新上传了附件", uploads3 === 2, `uploads=${uploads3}`);
  ok("端到端：重试时新建了房间", creates3 === 2, `creates=${creates3}`);
  ok(
    "端到端：重传的附件含最新一轮的问题",
    uploadedMds.at(-1)?.includes("再说一遍代号") === true,
    JSON.stringify(uploadedMds.at(-1)?.slice(0, 120)),
  );

  // ── 独立场景：增量超 21.5K → 走附件通道，房间不换 ──
  // 这是 v0.9.5 的新行为：超限不再「降级重建」，而是把增量打包成 delta-N.md 从附件通道发。
  // 判据：只建 1 个房间、上传 2 个附件（上下文 + 增量）、两轮同房间、第二轮正文以 @delta- 开头。
  I.sessionStore.clear();
  const baseCre = e2e.filter((c) => c.url.endsWith("/panel/session")).length;
  const baseUp = e2e.filter((c) => c.url.includes("presigned-upload-url")).length;
  const baseRun = seenRuns.length;

  const big1 = [sys, { role: "user", content: "记住：这是大文件对话" }];
  await call(big1);
  const big2 = [
    ...big1,
    { role: "assistant", content: "好" },
    { role: "user", content: "x".repeat(25_000) },
  ];
  await call(big2);

  const bigCre = e2e.filter((c) => c.url.endsWith("/panel/session")).length - baseCre;
  const bigUp = e2e.filter((c) => c.url.includes("presigned-upload-url")).length - baseUp;
  const bigRuns = seenRuns.slice(baseRun);

  ok("超限增量：只建 1 个房间（没重建）", bigCre === 1, `creates=${bigCre}`);
  ok("超限增量：上传了 2 个附件（上下文 + 增量）", bigUp === 2, `uploads=${bigUp}`);
  ok(
    "超限增量：两轮进的是同一个房间",
    bigRuns.length === 2 && bigRuns[0].room === bigRuns[1].room,
    JSON.stringify(bigRuns.map((x) => x.room)),
  );
  ok("超限增量：第二轮正文是 @delta 引导语", bigRuns[1]?.content?.startsWith("@delta-"), bigRuns[1]?.content);
  ok(
    "超限增量：增量附件里是那段超长内容",
    uploadedMds.at(-1)?.includes("xxxx") === true,
    `len=${uploadedMds.at(-1)?.length}`,
  );
} catch (e) {
  e2eErr = e;
} finally {
  globalThis.fetch = origE2EFetch;
  I.sessionStore.clear();
}
ok("端到端：整体不抛错", e2eErr === null, e2eErr?.message);

// ───────────────────────────── 汇总 ─────────────────────────────

console.log(`\n${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exit(1);
