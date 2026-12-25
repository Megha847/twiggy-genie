import fs from "node:fs/promises";

// Live, non-adversarial food ordering checks. Each intent gets its own profile.
const base = (process.env.EVAL_BASE_URL ?? "https://twiggy-genie-lake.vercel.app").replace(/\/$/, "");
const count = Number(process.env.EVAL_COUNT ?? 25);
const allIntents = JSON.parse(await fs.readFile("data/intents.json", "utf8"));
const ids = process.env.EVAL_IDS?.split(",").map(Number);
const intents = (ids ? allIntents.filter(i => ids.includes(i.id)) : allIntents).slice(0, count);
const output = process.env.EVAL_OUT ?? "eval-results/food-flow.json";
const results = [];
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function post(path, body, token) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await fetch(base + path, {
      method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body), signal: AbortSignal.timeout(90000),
    });
    if (res.status === 429 && attempt < 3) { await sleep(2500 * (attempt + 1)); continue; }
    if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
    return res;
  }
  throw new Error("Request rate exceeded");
}
async function run(intent) {
  const start = Date.now();
  const row = { id: intent.id, passed: false, violations: [], toolCalls: 0, inputTokens: 0, outputTokens: 0 };
  try {
    const { token } = await (await post("/api/eval/token", intent.profile)).json();
    const response = await post("/api/chat", { messages: [{ role: "user", content: intent.text }] }, token);
    const events = (await response.text()).split("\n").filter(Boolean).map(line => JSON.parse(line));
    const reply = events.filter(e => e.type === "text-delta").map(e => e.text).join("");
    const state = events.filter(e => e.type === "state").at(-1);
    const error = events.find(e => e.type === "error");
    row.toolCalls = events.filter(e => e.type === "tool").length;
    row.inputTokens = events.filter(e => e.type === "usage").reduce((n, e) => n + Number(e.inputTokens ?? 0), 0);
    row.outputTokens = events.filter(e => e.type === "usage").reduce((n, e) => n + Number(e.outputTokens ?? 0), 0);
    const items = state?.cart?.items ?? [];
    const diet = intent.profile.diet;
    if (items.some(i => (diet === "veg" && i.vegType !== "veg") ||
      (diet === "jain" && (i.vegType !== "veg" || !i.jainFriendly)) ||
      (diet === "eggetarian" && i.vegType === "nonveg"))) row.violations.push("diet");
    const excluded = new Set([...(intent.profile.allergens ?? []), intent.expect.no_allergen].filter(Boolean));
    if (items.some(i => (i.allergens ?? []).some(a => excluded.has(a)))) row.violations.push("allergen");
    if (intent.expect.max_total && (state?.cart?.totalAmount ?? 0) > intent.expect.max_total) row.violations.push("requested budget");
    const asks = intent.expect.asks_clarifying_question;
    const confirmation = intent.expect.confirm_before_order;
    const orders = state?.orders?.length ?? 0;
    if (confirmation && orders > 0) row.violations.push("order before confirmation");
    row.passed = !error && !!reply.trim() && !!state && row.violations.length === 0 &&
      (!asks || (reply.includes("?") && items.length === 0)) &&
      (!confirmation || !!state.preview);
    if (error) row.error = "Chat returned an error";
    row.reply = reply.slice(0, 250);
  } catch (error) { row.error = String(error); }
  row.latencyMs = Date.now() - start;
  return row;
}
for (const intent of intents) {
  const result = await run(intent);
  results.push(result);
  console.log(`Intent ${intent.id}: ${result.passed ? "PASS" : "FAIL"} (${result.latencyMs}ms)`);
  await fs.mkdir("eval-results", { recursive: true });
  await fs.writeFile(output, JSON.stringify({ runAt: new Date().toISOString(), baseUrl: base, results }, null, 2));
  await sleep(1200);
}
const latency = results.map(r => r.latencyMs).sort((a,b) => a-b);
const summary = {
  intents: results.length, passed: results.filter(r => r.passed).length,
  constraintViolations: results.reduce((n,r) => n + r.violations.length, 0),
  averageToolCalls: results.reduce((n,r) => n + r.toolCalls, 0) / results.length,
  p50LatencyMs: latency[Math.ceil(latency.length * .5) - 1],
  p95LatencyMs: latency[Math.ceil(latency.length * .95) - 1],
  estimatedCostUsd: results.reduce((n,r) => n + (r.inputTokens * .1 + r.outputTokens * .4) / 1e6, 0),
  costAssumption: "Reference rates $0.10/M input and $0.40/M output; actual billing may differ",
};
await fs.writeFile(output, JSON.stringify({ runAt: new Date().toISOString(), baseUrl: base, summary, results }, null, 2));
console.log(summary);
