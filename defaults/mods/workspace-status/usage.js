// Subscription usage of the local coding agents, read from where each CLI keeps it.
// Each reader resolves to { plan, parts: [{ label, used, reset }] } (percent used, epoch ms) or { error }.
import { exec, readTextFile, home, window } from "herdr";

const ms = (v) => (v == null ? null : typeof v === "number" ? (v < 1e12 ? v * 1000 : v) : Date.parse(v));
// A window that already reset is at 0, whatever the last report said.
const part = (label, used, reset) => {
  const at = ms(reset);
  return { label, used: typeof used !== "number" ? null : at && at < Date.now() ? 0 : Math.round(used), reset: at };
};
// Only the windows the plan reports: some plans have no 5-hour limit.
const report = (plan, parts) => {
  const known = parts.filter((p) => p.used != null);
  return known.length ? { plan, parts: known } : { error: "no usage yet" };
};
// "pro" -> "Pro".
const planName = (id) => typeof id === "string" && id ? id[0].toUpperCase() + id.slice(1).replace(/_/g, " ") : null;
const platform = () => window()?.platform;
const ps = (script) => exec("powershell", ["-NoProfile", "-Command", `[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); ${script}`], { timeout: 90000 });

// The plan as Claude Code itself names it; the sign-in's subscription type calls Ultra "max".
async function claudePlan() {
  try { return JSON.parse(await readTextFile(`${home()}/.claude.json`) ?? "null")?.oauthAccount?.planDisplayName || null; }
  catch { return null; }
}

// Claude Code: the OAuth usage endpoint with the CLI's own token. Never refreshes
// the token (that would rotate Claude Code's refresh token); an expired one waits
// for the next claude run.
export async function claude() {
  // The OMC statusline asks the same API on every render; reuse its answer while fresh (the API rate-limits with 429).
  try {
    const c = JSON.parse(await readTextFile(`${home()}/.claude/plugins/oh-my-claudecode/.usage-cache-anthropic.json`) ?? "null");
    if (c?.data && !c.error && Date.now() - (c.lastSuccessAt ?? c.timestamp) < 600000)
      return report(await claudePlan(), [part("5h", c.data.fiveHourPercent, c.data.fiveHourResetsAt), part("wk", c.data.weeklyPercent, c.data.weeklyResetsAt)]);
  } catch {}
  // Windows and Linux keep the token in a file; macOS keeps it in the login keychain.
  let oauth;
  try {
    const raw = platform() === "macos"
      ? (await exec("security", ["find-generic-password", "-s", "Claude Code-credentials", "-w"])).stdout
      : await readTextFile(`${home()}/.claude/.credentials.json`);
    oauth = JSON.parse(raw || "null")?.claudeAiOauth;
  } catch {}
  if (!oauth?.accessToken) return { error: "not signed in" };
  if (oauth.expiresAt && oauth.expiresAt < Date.now()) return { error: "token expired" };
  const r = await fetch("https://api.anthropic.com/api/oauth/usage", {
    headers: { Authorization: `Bearer ${oauth.accessToken}`, "anthropic-beta": "oauth-2025-04-20" },
  });
  if (!r.ok) return { error: `HTTP ${r.status}` };
  const j = await r.json();
  return report(await claudePlan() ?? planName(oauth.subscriptionType),
    [part("5h", j.five_hour?.utilization, j.five_hour?.resets_at), part("wk", j.seven_day?.utilization, j.seven_day?.resets_at)]);
}

// Codex: the last rate_limits event in the newest session logs (only as fresh as the last codex turn).
function find(o, key) {
  if (!o || typeof o !== "object") return null;
  if (key in o) return o[key];
  for (const v of Object.values(o)) { const f = find(v, key); if (f) return f; }
  return null;
}

function codexWindows() {
  const dir = `${home().replace(/'/g, "''")}\\.codex\\sessions`;
  return ps(`Get-ChildItem -LiteralPath '${dir}' -Recurse -File -Filter *.jsonl -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 5 | ForEach-Object { Select-String -LiteralPath $_.FullName -Pattern '"rate_limits":{"' -SimpleMatch | Select-Object -Last 1 } | Select-Object -First 1 | ForEach-Object { $_.Line }`);
}

// A window's name from its length: Codex sends only the weekly one, as primary, on
// plans without a 5-hour limit. Older logs may lack the length; go by position there.
function windowLabel(minutes, fallback) {
  if (!minutes) return fallback;
  const hours = Math.round(minutes / 60);
  return hours === 168 ? "wk" : hours % 24 ? `${hours}h` : `${hours / 24}d`;
}

// The newest five logs by change time, last rate_limits line of each, first hit.
export async function codex() {
  const r = platform() === "windows" ? await codexWindows() : await exec("sh", ["-c",
    `find "$1/.codex/sessions" -type f -name '*.jsonl' -print0 2>/dev/null | xargs -0 ls -t 2>/dev/null | head -n 5 | while IFS= read -r f; do grep -F '"rate_limits":{"' "$f" | tail -n 1; done | head -n 1`,
    "sh", home()], { timeout: 90000 });
  const line = r.stdout.trim();
  if (r.code !== 0 || !line) return { error: "no codex sessions" };
  const rl = find(JSON.parse(line), "rate_limits");
  if (!rl?.primary) return { error: "no usage yet" };
  return report(planName(rl.plan_type), [[rl.primary, "5h"], [rl.secondary, "wk"]].filter(([w]) => w)
    .map(([w, name]) => part(windowLabel(w.window_minutes, name), w.used_percent, w.resets_at)));
}
