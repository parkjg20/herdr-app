// Claude 가 만든 문서 → WeKnora 산출물(artifacts) 화면 + 검색용 지식베이스 "claude-artifacts".
// 사용: node artifact.mjs add <파일...>   지정한 파일을 등록
//       node artifact.mjs hook            Stop 훅. stdin 의 transcript_path 에서 이번 세션이 쓴 문서를 등록
//       node artifact.mjs backfill [--dry] 모든 세션 기록에서 Claude 가 썼고 아직 남아 있는 문서를 등록
// 같은 파일의 내용이 바뀌면 새 버전이 되고, 내용이 같으면 건너뛴다. 로컬 원본을 지워도 산출물은 남는다.
//       node artifact.mjs rename <파일> <이름>  산출물 이름을 직접 정한다
//       node artifact.mjs rename --all    모든 산출물 이름을 naming.mjs 규칙으로 다시 정한다(직접 정한 이름도 바뀐다)
// 산출물 이름은 [이슈번호]_(목적)_파일명 이다(naming.mjs). 로컬 파일 이름은 바꾸지 않는다.
//
// WeKnora v0.9.1 에는 산출물 업로드 API 가 없다(자체 에이전트의 답변에만 붙는다). 그래서 세션은 API 로 만들고,
// 메시지와 산출물 행은 DB 에, 파일은 저장소 볼륨에 직접 넣는다. WeKnora 버전을 올리면 이 부분을 다시 확인한다.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { artifactName } from "./naming.mjs";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const HOME = os.homedir();
const WORKSPACE = path.join(HOME, "workspace");
const PROJECTS = path.join(HOME, ".claude", "projects");
const STATE = path.join(DIR, "artifact-state.json");
const LOCK = path.join(DIR, "artifact.lock");
const cfg = JSON.parse(fs.readFileSync(path.join(DIR, "config.json"), "utf8"));

const DOC = /\.(md|html?|pdf|docx|pptx|xlsx|csv|txt)$/i;
const TEXT = /\.(md|html?|csv|txt)$/i; // 검색용으로도 넣는 형식
// 자동 수집에서 뺄 곳: 에이전트 설정·메모리(따로 동기화), 임시 폴더, 저장소에 커밋되는 변경 기록 조각
const SKIP = /[\\/](\.claude[\\/](?!worktrees)|\.codex[\\/]|\.weknora[\\/]|node_modules[\\/]|changelog\.d[\\/]|Temp[\\/]|tmp[\\/])/i;

const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");
const sql = (s) => `'${String(s).replaceAll("'", "''")}'`;
const key = (f) => (process.platform === "linux" ? f : f.toLowerCase());

function docker(args, input) {
  const r = spawnSync("docker", args, { input, windowsHide: true, maxBuffer: 1 << 26 });
  if (r.status !== 0) throw new Error(`docker ${args.slice(0, 4).join(" ")}: ${r.stderr ?? r.error}`);
  return r.stdout.toString();
}
const psql = (q) =>
  docker(["exec", "-i", "WeKnora-postgres", "sh", "-c", 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -qAt'], q).trim();

let token;
async function api(method, p, body) {
  const res = await fetch(`${cfg.base}/api/v1${p}`, {
    method,
    headers: { "Content-Type": "application/json", ...(token && { Authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(`${method} ${p} → ${res.status} ${JSON.stringify(json).slice(0, 200)}`), { status: res.status });
  return json;
}

// 세션 기록에서 Write·Edit 로 만진 문서 경로를 모은다.
function docsIn(transcripts) {
  const found = new Map();
  for (const t of transcripts) {
    for (const line of fs.readFileSync(t, "utf8").split("\n")) {
      if (!line.includes('"file_path"')) continue;
      let content;
      try { content = JSON.parse(line).message?.content; } catch { continue; }
      if (!Array.isArray(content)) continue;
      for (const b of content) {
        if (b.type !== "tool_use" || !/^(Write|Edit|MultiEdit)$/.test(b.name)) continue;
        const f = b.input?.file_path;
        if (!f || !DOC.test(f) || SKIP.test(f)) continue;
        const abs = path.resolve(f);
        // Edit 만 한 파일은 원래 있던 문서일 수 있어 기존 문서 일괄 등록에서는 Write 한 것만 센다.
        const wrote = b.name === "Write" || found.get(key(abs))?.wrote;
        found.set(key(abs), { abs, wrote });
      }
    }
  }
  return [...found.values()];
}
function jsonlUnder(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { recursive: true }).filter((f) => f.endsWith(".jsonl")).map((f) => path.join(dir, f));
}

const projectOf = (abs) => {
  const rel = path.relative(WORKSPACE, abs);
  return rel.startsWith("..") || path.isAbsolute(rel) ? "home" : rel.includes(path.sep) ? rel.split(path.sep)[0] : "workspace";
};
// 이름은 처음 등록할 때 정하고, 새 버전도 같은 이름을 쓴다. 겹치면 -2, -3 을 붙인다.
function nameFor(state, abs, buf) {
  const title = TEXT.test(abs) ? buf.toString("utf8").match(/^#{1,3} (.*)$/m)?.[1] ?? "" : "";
  const name = artifactName(abs, title, projectOf(abs), WORKSPACE);
  const taken = new Set(Object.entries(state.files).filter(([k]) => k !== key(abs)).map(([, v]) => v.name));
  const ext = path.extname(name), stem = name.slice(0, -ext.length);
  for (let i = 2, n = name; ; n = `${stem}${stem.endsWith("_") ? "" : "-"}${i++}${ext}`) if (!taken.has(n)) return n;
}
const textOf = (abs, buf) => {
  const s = buf.toString("utf8");
  if (!/\.html?$/i.test(abs)) return s;
  return s.replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/[ \t]+/g, " ").replace(/\s*\n\s*/g, "\n");
};

// 산출물 화면은 md 옆의 이미지 파일을 찾지 못한다. 올리는 사본에만 로컬 이미지를 data URI 로 심고, 원본과 검색용 본문은 그대로 둔다.
const IMG = { png: "png", jpg: "jpeg", jpeg: "jpeg", gif: "gif", webp: "webp", svg: "svg+xml" };
function embedImages(abs, buf) {
  if (!/\.md$/i.test(abs)) return buf;
  const dataUri = (href) => {
    if (/^([a-z][a-z\d+.-]+:|\/\/)/i.test(href)) return null; // 웹 주소, 이미 심은 이미지
    let rel = href;
    try { rel = decodeURIComponent(href); } catch {}
    const file = path.resolve(path.dirname(abs), rel), type = IMG[path.extname(file).slice(1).toLowerCase()];
    return type && fs.existsSync(file) ? `data:image/${type};base64,${fs.readFileSync(file, "base64")}` : null;
  };
  const text = buf.toString("utf8");
  // 앞의 두 갈래는 코드 블록과 인라인 코드다. 예시로 적은 이미지 문법은 건드리지 않는다.
  const out = text.replace(
    /^ {0,3}(`{3,}|~{3,})[\s\S]*?(?:^ {0,3}\1|$(?![\s\S]))|(`+)(?!`)[^\n]*?[^`\n]\2(?!`)|(!\[[^\]\n]*\]\(\s*)(?:<([^>\n]+)>|((?:[^\s()]|\([^\s()]*\))+))|(<img\b[^>]*?\ssrc\s*=\s*)(["'])(.*?)\7/gim,
    (all, _fence, _code, md, angled, plain, tag, q, src) => {
      const uri = md ? dataUri(angled ?? plain) : tag ? dataUri(src) : null;
      if (!uri) return all;
      return md ? md + uri : tag + q + uri + q;
    },
  );
  return out === text ? buf : Buffer.from(out);
}

async function sessionFor(state, project) {
  const id = state.sessions[project];
  if (id) {
    try { await api("GET", `/sessions/${id}`); return id; } catch (e) { if (e.status !== 404) throw e; }
  }
  const { data } = await api("POST", "/sessions", { title: `산출물 · ${project}`, description: "Claude 가 만든 문서" });
  return (state.sessions[project] = data.id);
}

// 산출물 화면에 한 버전을 추가한다.
async function putArtifact(state, abs, buf, hash, name, first) {
  const sid = await sessionFor(state, projectOf(abs));
  const tenant = psql(`select tenant_id from sessions where id=${sql(sid)};`);
  const ext = path.extname(abs).toLowerCase();
  const url = `${tenant}/exports/artifact_${crypto.randomUUID()}${ext}`;
  docker(["exec", "-i", "-u", "appuser", "WeKnora-app", "sh", "-c", `mkdir -p /data/files/${tenant}/exports && cat > /data/files/${url}`], buf);
  const mtime = fs.statSync(abs).mtime;
  const created = first ? sql(mtime.toISOString()) : "now()"; // 처음 등록은 파일 날짜, 새 버전은 지금
  const mid = crypto.randomUUID();
  psql(`begin;
insert into messages (id, request_id, session_id, role, content, is_completed, created_at, updated_at)
values (${sql(mid)}, ${sql(crypto.randomUUID())}, ${sql(sid)}, 'assistant', ${sql(`문서 등록: ${abs}`)}, true, ${created}, ${created});
insert into message_artifacts (session_id, message_id, position, url, file_name, file_type, file_size, content_hash, source_path, mod_time, created_at)
values (${sql(sid)}, ${sql(mid)}, 0, ${sql(`local://${url}`)}, ${sql(name)}, ${sql(ext)}, ${buf.length}, ${sql(hash)}, ${sql(abs)}, ${sql(mtime.toISOString())}, ${created});
commit;`);
}

// 검색용 지식베이스에는 최신 내용만 둔다.
async function putKnowledge(entry, abs, buf) {
  const title = `${projectOf(abs)}/${entry.name}`;
  const body = { title, content: `> 원본: ${abs}\n\n${textOf(abs, buf)}`, status: "publish" };
  if (entry.kid) {
    try { await api("PUT", `/knowledge/manual/${entry.kid}`, body); return; } catch (e) { if (e.status !== 404) throw e; }
  }
  entry.kid = (await api("POST", `/knowledge-bases/${cfg.artifact_kb_id}/knowledge/manual`, body)).data.id;
}

const loadState = () => (fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, "utf8")) : { sessions: {}, files: {} });

async function lock() {
  for (let i = 0; i < 120; i++) {
    try { fs.writeFileSync(LOCK, String(process.pid), { flag: "wx" }); return; } catch {}
    try { if (Date.now() - fs.statSync(LOCK).mtimeMs > 5 * 60_000) fs.rmSync(LOCK, { force: true }); } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error("다른 등록 작업이 끝나지 않았습니다.");
}

async function publish(files) {
  const change = (state, abs) => {
    if (!fs.existsSync(abs)) return null;
    const buf = fs.readFileSync(abs), kbHash = sha(buf), old = state.files[key(abs)];
    const art = embedImages(abs, buf), hash = sha(art); // 이미지만 바뀌어도 새 버전이 된다
    const x = { buf, kbHash, artBuf: art, hash, art: old?.hash !== hash, kb: TEXT.test(abs) && old?.kbHash !== kbHash };
    return buf.length && (x.art || x.kb) ? x : null;
  };
  const n = { added: 0, failed: 0 };
  const before = loadState();
  const todo = files.filter((f) => change(before, f));
  if (!todo.length) return n;
  ({ token } = await api("POST", "/auth/login", { email: cfg.email, password: cfg.password }));
  for (const abs of todo) {
    // 파일마다 잠가, 여러 개를 등록하는 동안에도 다른 세션이 끼어들 수 있게 한다.
    await lock();
    try {
      const state = loadState();
      const x = change(state, abs);
      if (!x) continue;
      const entry = (state.files[key(abs)] ??= {});
      entry.name ??= nameFor(state, abs, x.buf);
      try {
        if (x.art) {
          await putArtifact(state, abs, x.artBuf, x.hash, entry.name, !entry.hash);
          entry.hash = x.hash;
          n.added++;
        }
        if (x.kb) {
          await putKnowledge(entry, abs, x.buf);
          entry.kbHash = x.kbHash;
        }
      } catch (e) {
        n.failed++;
        console.error("실패:", abs, e.message);
      }
      fs.writeFileSync(STATE, JSON.stringify(state, null, 2));
    } finally {
      fs.rmSync(LOCK, { force: true });
    }
  }
  return n;
}

// 이미 등록한 산출물의 이름을 바꾼다(모든 버전과 검색용 제목). 로컬 파일 이름은 그대로다.
async function rename(state, abs, name) {
  const entry = state.files[key(abs)];
  psql(`update message_artifacts set file_name=${sql(name)} where source_path=${sql(abs)};`);
  if (entry.kid) await api("PUT", `/knowledge/${entry.kid}`, { title: `${projectOf(abs)}/${name}` });
  entry.name = name;
}
async function renameAll(pick) {
  await lock();
  try {
    const state = loadState();
    ({ token } = await api("POST", "/auth/login", { email: cfg.email, password: cfg.password }));
    const n = await pick(state);
    fs.writeFileSync(STATE, JSON.stringify(state, null, 2));
    return n;
  } finally {
    fs.rmSync(LOCK, { force: true });
  }
}

const [cmd, ...args] = process.argv.slice(2);
if (cmd === "add") {
  const files = args.map((f) => path.resolve(f));
  const missing = files.filter((f) => !fs.existsSync(f));
  if (missing.length) console.error("없는 파일:", missing.join(", "));
  const n = await publish(files);
  console.log(`산출물 등록 ${n.added}, 실패 ${n.failed}, 변경 없음 ${files.length - missing.length - n.added - n.failed}`);
  if (missing.length || n.failed) process.exitCode = 1;
} else if (cmd === "hook") {
  // 스택이 꺼져 있어도 Claude 를 막지 않는다. 등록하지 못한 문서는 같은 세션의 다음 Stop 에서 다시 시도한다.
  const { transcript_path: t } = JSON.parse(fs.readFileSync(0, "utf8") || "{}");
  if (t && fs.existsSync(t)) {
    try { await publish(docsIn([t, ...jsonlUnder(t.replace(/\.jsonl$/, ""))]).map((d) => d.abs)); }
    catch (e) { fs.appendFileSync(path.join(DIR, "artifact.log"), `${new Date().toISOString()} ${e.message}\n`); }
  }
} else if (cmd === "backfill") {
  const files = docsIn(jsonlUnder(PROJECTS)).filter((d) => d.wrote && fs.existsSync(d.abs)).map((d) => d.abs);
  if (args.includes("--dry")) {
    console.log(files.sort().join("\n"));
    console.log(`대상 ${files.length}개`);
  } else {
    const n = await publish(files);
    console.log(`산출물 등록 ${n.added}, 실패 ${n.failed} (대상 ${files.length}개)`);
  }
} else if (cmd === "rename" && args.length === 2) {
  const abs = path.resolve(args[0]);
  await renameAll(async (state) => {
    if (!state.files[key(abs)]) throw new Error(`등록되지 않은 파일: ${abs}`);
    await rename(state, abs, args[1]);
  });
  console.log("이름 변경:", args[1]);
} else if (cmd === "rename" && args[0] === "--all") {
  const n = await renameAll(async (state) => {
    let changed = 0;
    for (const v of Object.values(state.files)) v.name = undefined;
    for (const abs of psql("select distinct source_path from message_artifacts where deleted_at is null order by 1;").split("\n")) {
      if (!state.files[key(abs)] || !fs.existsSync(abs)) continue;
      await rename(state, abs, nameFor(state, abs, fs.readFileSync(abs)));
      changed++;
    }
    return changed;
  });
  console.log(`이름 정리 ${n}개`);
} else {
  console.error("사용: node artifact.mjs add <파일...> | hook | backfill [--dry] | rename <파일> <이름> | rename --all");
  process.exitCode = 2;
}
