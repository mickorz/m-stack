// 本地 OpenAI completions SSE mock server
// 按 scenario 序列返回 deterministic 响应，用于 P0 动态验证与性能基线（不打真实 API）
// 支持场景: text 单轮纯文本流 | tool_call 工具调用轮 | error 直接返回 HTTP 错误
import http from "node:http";

// 构造 OpenAI chat.completions chunk 的 SSE 响应体
// seq: [{ type: "role" } | { type: "content", text } | { type: "reasoning", text }
//       | { type: "tool_call", id, name, args } | { type: "finish", reason, usage }]
function buildSseChunks(seq, modelId) {
  const chunks = [];
  const base = { id: "chatcmpl-fixture", object: "chat.completion.chunk", model: modelId };
  let tcIdx = 0;
  for (const step of seq) {
    if (step.type === "role") {
      chunks.push({ ...base, choices: [{ index: 0, delta: { role: "assistant", content: "" }, finish_reason: null }] });
    } else if (step.type === "content") {
      // 按词切分模拟流式输出，每块之间由调用方控制时序
      for (const piece of step.text.match(/.{1,8}/gs) || []) {
        chunks.push({ ...base, choices: [{ index: 0, delta: { content: piece }, finish_reason: null }] });
      }
    } else if (step.type === "reasoning") {
      for (const piece of step.text.match(/.{1,8}/gs) || []) {
        chunks.push({ ...base, choices: [{ index: 0, delta: { reasoning_content: piece }, finish_reason: null }] });
      }
    } else if (step.type === "tool_call") {
      chunks.push({ ...base, choices: [{ index: 0, delta: { tool_calls: [{ index: tcIdx, id: step.id, type: "function", function: { name: step.name, arguments: "" } }] }, finish_reason: null }] });
      chunks.push({ ...base, choices: [{ index: 0, delta: { tool_calls: [{ index: tcIdx, function: { arguments: step.args } }] }, finish_reason: null }] });
      tcIdx += 1;
    } else if (step.type === "finish") {
      chunks.push({ ...base, choices: [{ index: 0, delta: {}, finish_reason: step.reason }], usage: step.usage });
    }
  }
  return chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n";
}

// scenarios: 名称 -> 响应序列数组（按请求次数依序消费，循环取末尾）
// 延迟: firstTokenMs 首块前等待, chunkGapMs 块间隔 —— 用于 TTFT 与流式时序控制
export function startMockServer({ port = 0, scenarios, defaultDelay = { firstTokenMs: 20, chunkGapMs: 2 }, failAfter = null }) {
  const state = { requests: [], errorMode: null, failAfter, scenario: null };
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const record = { ts: Date.now(), path: req.url, auth: req.headers.authorization ? "present" : "missing" };
      try { record.body = JSON.parse(body); } catch { record.body = null; }
      state.requests.push(record);

      // failAfter: 第 N 个请求之后全部返回 500(用于子任务失败注入, 按请求序触发, 不受时序竞争影响)
      const shouldFail = state.errorMode || (state.failAfter != null && state.requests.length > state.failAfter);
      if (shouldFail) {
        const msg = state.errorMode?.message || "fixture failAfter error";
        res.writeHead(state.errorMode?.status || 500, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: msg, type: "fixture_error" } }));
        return;
      }

      const scenario = state.scenario && scenarios[state.scenario];
      if (!scenario) {
        res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: "no active scenario" } }));
        return;
      }
      const seq = scenario.responses[Math.min(state.requests.length - 1, scenario.responses.length - 1)];
      const delay = { ...defaultDelay, ...(scenario.delay || {}) };
      const sse = buildSseChunks(seq, "fixture-model");
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
      const chunks = sse.split("\n\n").filter(Boolean);
      let i = 0;
      const tick = () => {
        if (res.writableEnded) return;
        if (i === 0) {
          // 首块前等待 firstTokenMs，用于 TTFT 可测性验证
          setTimeout(() => { res.write(chunks[0] + "\n\n"); i = 1; tick(); }, delay.firstTokenMs);
          return;
        }
        if (i < chunks.length) {
          setTimeout(() => { res.write(chunks[i] + "\n\n"); i += 1; tick(); }, delay.chunkGapMs);
          return;
        }
        res.end();
      };
      tick();
    });
  });
  return new Promise((resolve) => {
    server.listen(port, "127.0.0.1", () => {
      resolve({
        baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
        close: () => new Promise((r) => server.close(r)),
        state,
        setScenario: (name) => { state.scenario = name; state.requests = []; },
        setErrorMode: (status, message) => { state.errorMode = status ? { status, message } : null; },
      });
    });
  });
}

// 预置场景库
export const SCENARIOS = {
  // 场景1: 第一轮工具调用，第二轮带 thinking 的文本回复（含 usage）
  tool_then_text: {
    delay: { firstTokenMs: 30, chunkGapMs: 3 },
    responses: [
      [
        { type: "role" },
        { type: "tool_call", id: "call_fixture_1", name: "fixture_read", args: '{"path":"sample.txt"}' },
        { type: "finish", reason: "tool_calls", usage: { prompt_tokens: 120, completion_tokens: 18, total_tokens: 138 } },
      ],
      [
        { type: "role" },
        { type: "reasoning", text: "分析工具返回内容并组织答案" },
        { type: "content", text: "工具已执行，文件内容已确认。" },
        { type: "finish", reason: "stop", usage: { prompt_tokens: 210, completion_tokens: 42, total_tokens: 252 } },
      ],
    ],
  },
  // 场景2: 异常路径 - HTTP 错误（用 setErrorMode 激活）
  // 场景3: 基线 - 单轮短文本（性能基线用）
  baseline_short: {
    delay: { firstTokenMs: 5, chunkGapMs: 0 },
    responses: [
      [
        { type: "role" },
        { type: "content", text: "确认。" },
        { type: "finish", reason: "stop", usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } },
      ],
    ],
  },
  // 场景4: 归因专项 - 大工具结果后压缩 + 恢复（响应体大，促使上下文增长）
  attribution: {
    delay: { firstTokenMs: 10, chunkGapMs: 0 },
    responses: [
      [
        { type: "role" },
        { type: "tool_call", id: "call_attr_1", name: "fixture_read_big", args: '{"path":"big.txt"}' },
        { type: "finish", reason: "tool_calls", usage: { prompt_tokens: 150, completion_tokens: 15, total_tokens: 165 } },
      ],
      [
        { type: "role" },
        { type: "content", text: "已读取大文件。" },
        { type: "finish", reason: "stop", usage: { prompt_tokens: 3200, completion_tokens: 10, total_tokens: 3210 } },
      ],
    ],
  },
};
