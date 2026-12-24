import { agents, exec, hc, home, notify, openOverlay, panes, terminals, window } from "herdr";

// Whether a file holds the text, searched by the system: readTextFile stops at 1 MiB, and a
// Claude conversation is often far bigger. Windows has findstr, not grep.
async function holds(path, text, win) {
  const r = await (win ? exec("findstr", ["/M", `/C:${text}`, path]) : exec("grep", ["-qF", text, path])).catch(() => null);
  return r?.code === 0;
}

export class BackgroundSessions {
  constructor() {
    // Sessions by the agent that started them, and that link per session id.
    this.kids = new Map();
    this.links = new Map();
  }

  // Claude Code's background sessions (`claude --bg`) run in Claude's own daemon, not in a
  // terminal, so the core never sees them: `claude agents --json` lists them. This computer only.
  poll(cx) {
    if (this.polling) return;
    const claudes = agents().filter((a) => a.app === "claude-code" && !a.address.includes("/"));
    if (!claudes.length) {
      if (this.kids.size) { this.kids = new Map(); cx.notify(); }
      return;
    }
    this.polling = true;
    cx.spawn(async (cx) => {
      try {
        // Claude missing or too old for --json: no rows, as before.
        let sessions = [];
        try { sessions = JSON.parse((await exec("claude", ["agents", "--json"], { timeout: 15000 })).stdout); } catch {}
        if (!Array.isArray(sessions)) sessions = [];
        const kids = new Map();
        for (const s of sessions) {
          if (s?.kind !== "background" || !s.id) continue;
          const parent = await this.parentOf(s, sessions, claudes);
          if (parent) kids.set(parent, [...(kids.get(parent) ?? []), s]);
        }
        this.kids = kids;
      } finally {
        this.polling = false;
      }
      cx.notify();
    });
  }

  // The agent that started a background session: the Claude agent working in its folder or
  // the nearest one above it. When several are, the one whose conversation holds
  // `claude attach <id>` (`claude --bg` prints it); its session is the one with that agent's pid.
  // A tie no conversation settles stays out of the list, and is tried again next time.
  async parentOf(s, sessions, claudes) {
    const known = this.links.get(s.id);
    if (known && claudes.some((a) => a.address === known)) return known;
    const all = terminals();
    const folders = new Map(panes().map((p) => [p.pane, p.cwd]));
    // Windows folders compare without case and with either slash.
    const win = window()?.platform === "windows";
    const norm = (p) => {
      const n = (p ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
      return win ? n.toLowerCase() : n;
    };
    const target = norm(s.cwd);
    const under = claudes
      .map((a) => [a, norm(folders.get(a.pane) ?? all.find((t) => t.address === a.address)?.cwd)])
      .filter(([, c]) => c && (target === c || target.startsWith(`${c}/`)));
    if (!under.length) return null;
    const depth = Math.max(...under.map(([, c]) => c.length));
    const near = under.filter(([, c]) => c.length === depth).map(([a]) => a);
    let parent = near.length === 1 ? near[0].address : null;
    for (const a of near.length > 1 ? near : []) {
      const pid = all.find((t) => t.address === a.address)?.foreground?.pid;
      const own = sessions.find((x) => pid != null && x?.pid === pid && x.sessionId && x.cwd);
      if (!own) continue;
      // Claude keeps a conversation in ~/.claude/projects/<its folder, every other character a dash>/.
      if (await holds(`${home()}/.claude/projects/${own.cwd.replace(/[^A-Za-z0-9]/g, "-")}/${own.sessionId}.jsonl`, `claude attach ${s.id}`, win)) {
        parent = a.address;
        break;
      }
    }
    if (parent) this.links.set(s.id, parent);
    return parent;
  }

  // Attaches to a background session in a terminal of its own, over the tab. Closing the
  // overlay ends only that `claude attach`: the session goes on in Claude's daemon.
  attach(s, cx) {
    cx.spawn(async () => {
      const r = await hc(["run", "--bg", "--json", "--no-parent", "--rm", "--cwd", s.cwd, "--", "claude", "attach", s.id]).catch((e) => ({ code: 1, stderr: String(e) }));
      let address = null;
      try { address = JSON.parse(r.stdout).address; } catch {}
      if (r.code !== 0 || !address) {
        notify({ title: "Couldn't attach to the session", body: (r.stderr || r.stdout || "").trim().slice(0, 300), level: "error" });
        return;
      }
      openOverlay({ kind: "dialog", width: 0.8, height: 0.8, layout: { type: "column", children: [
        { type: "block", size: { px: 34 }, content: { mod: "agents", props: { attachBar: { terminal: address, name: s.name || s.id } } } },
        { type: "block", content: { terminal: address } },
      ] } });
    });
  }
}
