// Claude Code 메모리 파일 → WeKnora "claude-memory" 지식베이스 단방향 동기화.
// 원본은 ~/.claude/projects/*/memory/*.md (MEMORY.md 색인 제외). WeKnora 쪽은 복제본이다.
// 새 파일은 추가, 내용이 바뀐 파일은 교체, 원본에서 사라진 파일은 삭제한다.
// 사용: node sync.mjs [--quiet]   (--quiet: 변경이 없거나 서버가 꺼져 있으면 아무것도 출력하지 않음)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const QUIET = process.argv.includes("--quiet");
const cfg = JSON.parse(fs.readFileSync(path.join(DIR, "config.json"), "utf8"));
const B = cfg.base + "/api/v1";
const PROJECTS = path.join(os.homedir(), ".claude", "projects");
const STATE = path.join(DIR, "state.json");
const LOCK = path.join(DIR, "sync.lock");

// 여러 세션이 동시에 시작해도 한 번만 돌도록 잠금. 10분 넘은 잠금은 죽은 것으로 보고 지운다.
try {
  if (fs.existsSync(LOCK) && Date.now() - fs.statSync(LOCK).mtimeMs > 10 * 60_000) fs.unlinkSync(LOCK);
  fs.writeFileSync(LOCK, String(process.pid), { flag: "wx" });
} catch {
  process.exit(0);
}
const unlock = () => fs.rmSync(LOCK, { force: true });

let token;
async function api(method, p, body) {
  const res = await fetch(B + p, {
    method,
    headers: { "Content-Type": "application/json", ...(token && { Authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(`${method} ${p} → ${res.status} ${JSON.stringify(json).slice(0, 200)}`), { status: res.status });
  return json;
}

// 로컬 원본 수집: 제목은 "<프로젝트>/<파일명>" (예: workspace-app/feedback_x.md)
function collectLocal() {
  const out = new Map();
  for (const proj of fs.readdirSync(PROJECTS)) {
    const memDir = path.join(PROJECTS, proj, "memory");
    if (!fs.existsSync(memDir)) continue;
    const label = proj.replace(/^(C--Users|-Users|-home)-[^-]+-?/, "") || "home";
    for (const f of fs.readdirSync(memDir)) {
      if (!f.endsWith(".md") || f === "MEMORY.md") continue;
      const abs = path.join(memDir, f);
      const body = fs.readFileSync(abs, "utf8");
      const content = `> 원본: ${abs}\n> 프로젝트: ${label}\n\n${body}`;
      out.set(`${label}/${f}`, { content, hash: crypto.createHash("sha256").update(content).digest("hex") });
    }
  }
  return out;
}

async function listRemote() {
  const map = new Map();
  for (let page = 1; ; page++) {
    const r = await api("GET", `/knowledge-bases/${cfg.kb_id}/knowledge?page=${page}&page_size=100`);
    for (const k of r.data ?? []) map.set(k.title || k.file_name, k.id);
    if (!r.data?.length || page * 100 >= r.total) break;
  }
  return map;
}

try {
  try {
    ({ token } = await api("POST", "/auth/login", { email: cfg.email, password: cfg.password }));
  } catch (e) {
    if (!QUIET) console.error("WeKnora 에 연결하지 못했습니다 (스택이 꺼져 있나요?):", e.message);
    process.exit(0);
  }
  const state = fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, "utf8")) : {};
  const local = collectLocal();
  const remote = await listRemote();
  const n = { added: 0, updated: 0, deleted: 0, failed: 0 };

  for (const [title, { content, hash }] of local) {
    const id = remote.get(title);
    if (id && state[title] === hash) continue;
    try {
      if (id) {
        await api("PUT", `/knowledge/manual/${id}`, { title, content, status: "publish" });
        n.updated++;
      } else {
        await api("POST", `/knowledge-bases/${cfg.kb_id}/knowledge/manual`, { title, content, status: "publish" });
        n.added++;
      }
      state[title] = hash;
    } catch (e) {
      n.failed++;
      console.error("실패:", title, e.message);
    }
  }
  for (const [title, id] of remote) {
    if (local.has(title)) continue;
    try {
      await api("DELETE", `/knowledge/${id}`);
      delete state[title];
      n.deleted++;
    } catch (e) {
      n.failed++;
      console.error("삭제 실패:", title, e.message);
    }
  }
  fs.writeFileSync(STATE, JSON.stringify(state, null, 2));
  const changed = n.added + n.updated + n.deleted + n.failed;
  if (!QUIET || changed) console.log(`WeKnora 메모리 동기화: 추가 ${n.added}, 수정 ${n.updated}, 삭제 ${n.deleted}, 실패 ${n.failed} (원본 ${local.size}개)`);
} finally {
  unlock();
}
