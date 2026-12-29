// 로컬 WeKnora 일회성 초기 설정: 계정 → 임베딩 모델(bge-m3) → 지식베이스 → MCP 엔드포인트
// 결과(로그인 정보, KB id, MCP 토큰)는 같은 폴더의 config.json 에 저장한다. 다시 실행하면 있는 것은 건너뛴다.
import fs from "node:fs";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const CONFIG = path.join(DIR, "config.json");
const BASE = "http://127.0.0.1:8090/api/v1";
// 검색·읽기 도구만 연다. ask(LLM 필요)·wiki(위키 생성 안 함)·ingest(원본은 로컬 파일)는 제외.
const READ_TOOLS = ["list_knowledge_bases", "search_knowledge", "grep_chunks", "list_documents", "read_document"];

const cfg = fs.existsSync(CONFIG) ? JSON.parse(fs.readFileSync(CONFIG, "utf8")) : {};
const save = () => fs.writeFileSync(CONFIG, JSON.stringify(cfg, null, 2));

async function api(method, p, body, token) {
  const res = await fetch(BASE + p, {
    method,
    headers: { "Content-Type": "application/json", ...(token && { Authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${method} ${p} → ${res.status} ${JSON.stringify(json).slice(0, 300)}`);
  return json;
}

if (!cfg.email) {
  cfg.base = "http://127.0.0.1:8090";
  cfg.email = "me@example.com";
  cfg.password = "Wk" + crypto.randomBytes(9).toString("base64url") + "9";
  await api("POST", "/auth/register", { username: "me", email: cfg.email, password: cfg.password });
  save();
  console.log("계정 생성");
}
const { token } = await api("POST", "/auth/login", { email: cfg.email, password: cfg.password });

const models = (await api("GET", "/models", null, token)).data ?? [];
let emb = models.find((m) => m.type === "Embedding" && m.name === "bge-m3");
if (!emb) {
  emb = (await api("POST", "/models", {
    name: "bge-m3", display_name: "bge-m3 (로컬 Ollama)", type: "Embedding", source: "local",
    parameters: { embedding_parameters: { dimension: 1024 } },
  }, token)).data;
  console.log("임베딩 모델 등록");
}

const kbs = (await api("GET", "/knowledge-bases", null, token)).data ?? [];
async function ensureKb(name, description) {
  const found = kbs.find((k) => k.name === name);
  if (found) return found.id;
  const { data } = await api("POST", "/knowledge-bases", { name, type: "document", embedding_model_id: emb.id, description }, token);
  console.log("지식베이스 생성:", name);
  return data.id;
}
cfg.kb_id = await ensureKb("claude-memory", "Claude Code 메모리 파일(~/.claude/projects/*/memory)의 복제본. 원본은 로컬 파일이며 sync.mjs 로 맞춘다.");
cfg.artifact_kb_id = await ensureKb("claude-artifacts", "Claude 가 작성한 문서(산출물)의 검색용 복제본. 파일은 artifacts 화면에 있고 artifact.mjs 가 맞춘다.");
save();

if (!cfg.mcp_token) {
  const ep = (await api("POST", "/mcp-endpoints", {
    name: "claude-code", description: "로컬 Claude Code 용 읽기 전용 검색",
    knowledge_base_ids: [], rate_limit_per_minute: 600, tools: READ_TOOLS,
  }, token)).data;
  cfg.mcp_url = `${cfg.base}/mcp/${ep.id}`;
  cfg.mcp_token = ep.token;
  cfg.mcp_tools = ep.tools;
  save();
  console.log("MCP 엔드포인트 생성, 노출 도구:", ep.tools.join(", "));
}
console.log("완료: config.json 저장됨");
