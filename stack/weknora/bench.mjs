// 산출물 지식베이스를 쓰기 전(claude-memory 만)과 후(claude-memory + claude-artifacts)의 검색 성능을 비교한다.
// Claude 가 실제로 쓰는 MCP search_knowledge 를 그대로 부른다. 전·후는 검색 범위만 다르므로 언제든 다시 잴 수 있다.
// 사용: node bench.mjs [질문.json]   (기본: bench-queries.json)
// 질문 형식: [{ "group": "문서", "q": "질문", "answer": "검색 결과에 있어야 할 문구(정규식)" }]
// 결과: bench-report.md(최근 결과), bench-history.jsonl(누적)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const cfg = JSON.parse(fs.readFileSync(path.join(DIR, "config.json"), "utf8"));
const queries = JSON.parse(fs.readFileSync(process.argv[2] ?? path.join(DIR, "bench-queries.json"), "utf8"));
const SCOPES = { 전: [cfg.kb_id], 후: [cfg.kb_id, cfg.artifact_kb_id] };
const LIMIT = 10;

async function mcp(name, args) {
  const res = await fetch(cfg.mcp_url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${cfg.mcp_token}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const { result, error } = await res.json();
  if (error || result.isError) throw new Error(JSON.stringify(error ?? result.content).slice(0, 300));
  return result.content.map((c) => c.text).join("\n");
}

async function ask(q, scope) {
  const t = performance.now();
  const text = await mcp("search_knowledge", { query: q.q, knowledge_base_ids: scope, limit: LIMIT });
  const ms = performance.now() - t;
  const chunks = text.split(/(?=<chunk rank=)/).slice(1);
  const re = new RegExp(q.answer, "i");
  return { ms, chars: text.length, rank: chunks.findIndex((c) => re.test(c)) + 1 }; // 0 = 못 찾음
}

const median = (a) => a.toSorted((x, y) => x - y)[Math.floor(a.length / 2)];
const summary = (rows) => ({
  n: rows.length,
  hit1: rows.filter((r) => r.rank === 1).length,
  hit5: rows.filter((r) => r.rank > 0 && r.rank <= 5).length,
  mrr: +(rows.reduce((s, r) => s + (r.rank ? 1 / r.rank : 0), 0) / rows.length).toFixed(3),
  ms: Math.round(median(rows.map((r) => r.ms))),
  chars: median(rows.map((r) => r.chars)),
});

await mcp("search_knowledge", { query: "준비", limit: 1 }); // 임베딩 모델을 메모리에 올려 첫 질문만 느려지지 않게 한다
const got = { 전: [], 후: [] };
for (const [i, q] of queries.entries()) {
  // 같은 질문의 두 번째 호출이 유리할 수 있어 순서를 번갈아 잰다
  for (const s of i % 2 ? ["후", "전"] : ["전", "후"]) got[s].push(await ask(q, SCOPES[s]));
}

const groups = ["전체", ...new Set(queries.map((q) => q.group))];
const table = groups.flatMap((g) => Object.keys(SCOPES).map((s) => {
  const r = summary(got[s].filter((_, i) => g === "전체" || queries[i].group === g));
  return { group: g, scope: s, ...r };
}));
const rank = (r) => (r.rank ? `${r.rank}위` : "못 찾음");
const at = new Date().toLocaleString("sv-SE");
const report = `# WeKnora 산출물 저장소 사용 전후 검색 비교

측정: ${at}, 질문 ${queries.length}개, 결과 ${LIMIT}개씩. 전 = 메모리만, 후 = 메모리 + 산출물.

| 질문 묶음 | 범위 | 질문 수 | 1위 적중 | 5위 안 적중 | MRR | 응답 시간(중앙값) | 결과 글자 수(중앙값) |
|---|---|---|---|---|---|---|---|
${table.map((r) => `| ${r.group} | ${r.scope} | ${r.n} | ${r.hit1} | ${r.hit5} | ${r.mrr} | ${r.ms}ms | ${r.chars} |`).join("\n")}

- 적중: 답이 되는 문구가 검색 결과에 들어 있음. MRR: 답이 나온 순위의 역수 평균(1이면 모두 1위).
- 검색 단계만 잰다. Claude 가 내는 최종 답의 정확도는 재지 않는다.

## 질문별 순위

| 묶음 | 질문 | 전 | 후 |
|---|---|---|---|
${queries.map((q, i) => `| ${q.group} | ${q.q} | ${rank(got.전[i])} | ${rank(got.후[i])} |`).join("\n")}
`;
fs.writeFileSync(path.join(DIR, "bench-report.md"), report);
fs.appendFileSync(path.join(DIR, "bench-history.jsonl"), JSON.stringify({ at, table }) + "\n");
console.log(report);
