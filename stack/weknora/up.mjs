// WeKnora 스택을 올린다. Herdr 가 켜질 때마다 workspace-status 모드가 부른다(이미 떠 있으면 바뀌는 것이 없다).
// 사용: node up.mjs             스택 기동. 도커가 꺼져 있으면 Docker Desktop 부터 켠다
//       node up.mjs --install   처음 설치: WeKnora 내려받기, 비밀값 생성, 기동, 임베딩 모델·계정·지식베이스 준비
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const VERSION = "v0.9.1"; // artifact.mjs 가 DB 구조에 기대므로 올릴 때 함께 확인한다
const SRC = path.dirname(fileURLToPath(import.meta.url));
const HOME = path.join(os.homedir(), ".weknora");
const STACK = process.env.WEKNORA_STACK_DIR ?? path.join(os.homedir(), "workspace", "weknora");
const INSTALL = process.argv.includes("--install");

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { stdio: INSTALL ? "inherit" : "ignore", windowsHide: true, ...opts });
  if (r.status !== 0) throw new Error(`실패: ${cmd} ${args.join(" ")}`);
}
const dockerReady = () => spawnSync("docker", ["info"], { stdio: "ignore", windowsHide: true, timeout: 20_000 }).status === 0;

if (!INSTALL && !fs.existsSync(path.join(STACK, ".env"))) process.exit(0); // 설치하지 않은 컴퓨터

if (!dockerReady()) {
  if (process.platform === "linux") throw new Error("도커가 꺼져 있습니다.");
  run("docker", ["desktop", "start"], { timeout: 180_000 });
}

if (INSTALL) {
  if (!fs.existsSync(STACK)) run("git", ["-c", "core.longpaths=true", "clone", "--depth", "1", "--branch", VERSION, "https://github.com/Tencent/WeKnora.git", STACK]);
  const env = path.join(STACK, ".env");
  if (!fs.existsSync(env)) {
    const hex = (n) => crypto.randomBytes(n).toString("hex");
    const set = {
      WEKNORA_VERSION: VERSION, APK_MIRROR_ARG: "", TZ: "Asia/Seoul", WEKNORA_LANGUAGE: "ko-KR", DEFAULT_LOCALE: "ko-KR",
      OLLAMA_BASE_URL: "http://ollama:11434", WEKNORA_SANDBOX_ALLOW_PRIVATE_ENDPOINTS: "false",
      DB_PASSWORD: hex(16), REDIS_PASSWORD: hex(16), JWT_SECRET: hex(32), SYSTEM_AES_KEY: hex(16), SYSTEM_SIGNING_KEY: hex(32),
    };
    let text = fs.readFileSync(path.join(STACK, ".env.example"), "utf8");
    for (const [k, v] of Object.entries(set)) {
      const line = new RegExp(`^${k}=.*$`, "m");
      text = line.test(text) ? text.replace(line, `${k}=${v}`) : `${text.trimEnd()}\n${k}=${v}\n`;
    }
    fs.writeFileSync(env, text, { mode: 0o600 });
  }
  fs.copyFileSync(path.join(SRC, "docker-compose.override.yml"), path.join(STACK, "docker-compose.override.yml"));
  fs.mkdirSync(HOME, { recursive: true });
  if (SRC !== HOME) for (const f of ["up.mjs", "setup.mjs", "sync.mjs", "artifact.mjs", "naming.mjs", "bench.mjs"]) fs.copyFileSync(path.join(SRC, f), path.join(HOME, f));
}

run("docker", ["compose", "up", "-d"], { cwd: STACK });

if (INSTALL) {
  run("docker", ["exec", "weknora-ollama", "ollama", "pull", "bge-m3"]);
  for (let i = 0; ; i++) {
    try { if ((await fetch("http://127.0.0.1:8090/api/v1/auth/config")).ok) break; } catch {}
    if (i === 90) throw new Error("WeKnora 가 3분 안에 뜨지 않았습니다: docker compose logs app");
    await new Promise((r) => setTimeout(r, 2000));
  }
  run("node", [path.join(HOME, "setup.mjs")]);
  run("node", [path.join(HOME, "sync.mjs")]);
}
