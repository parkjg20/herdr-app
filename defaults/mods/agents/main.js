// Agents in grouped or priority views; parents take their most urgent sub-agent's place.

import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { agents, terminals, panes, focused, spaces, run, theme, shared, setShared, setAgentOrder, openOverlay, closeOverlay, props, window, layout, exec, hc, home, checking, notify } from "herdr";
import { readFile } from "fs/promises";
import { nextFrom, tailOf, transcriptOf } from "./next.js";

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// The sidebar's rail goes by its width, not a flag: dragging its edge narrows it too.
const narrow = () => (find(layout(), "sidebar")?.size?.px ?? Infinity) < 160;

// To the rail (on macOS wide enough for the traffic lights), or back to the width it had.
function toggleSidebar() {
  const width = find(layout(), "sidebar")?.size?.px;
  if (!narrow()) setShared("sidebar.width", width);
  // Mods edited before the rail went by width still read the flag.
  setShared("sidebar.collapsed", !narrow());
  run("layout.resize", { id: "sidebar", px: narrow() ? (shared("sidebar.width") ?? 268) : window()?.platform === "macos" ? 76 : 44 });
}

// Drops what an agent puts before its title: a status glyph or spinner and the separator
// after it ("✦  Working", "⠋ - Thinking"), and Codex's blinking "[ ! ] " / "[ . ] " mark.
// Stops at an opening bracket or quote, so a title that starts with one ("[web] login") keeps it,
// and at an emoji ("🔴 login", "❤️ deploy"), except for known status marks.
const clean = (s) => (s ?? "").replace(/^(?:\[ [!.] \] |[✋⏳]\uFE0F?(?=\s)|(?!(?:\p{Emoji}\uFE0F|[#*]\u20E3))[^\p{L}\p{N}\p{Ps}\p{Pi}\p{Emoji_Presentation}])+/u, "").trim();

function leadPanes(all) {
  const leads = new Map();
  for (const p of all) {
    if (!p.terminal) continue;
    const current = leads.get(p.tab);
    // First agent, else first focused terminal, else first terminal in the tab.
    if (!current || (!current.program?.agent && (p.program?.agent || (!current.focused && p.focused)))) leads.set(p.tab, p);
  }
  return leads;
}

function title(tab, l) {
  const prog = l?.program?.name;
  const live = clean(l?.title);
  // clean() would strip a path's leading ~ or /: test the title with only its status glyph gone.
  const path = /^[~/]|^[A-Za-z]:\\/.test((l?.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling = live && live !== (l?.terminal ?? l?.address) && live !== prog && !path && !live.includes("@") && live.toLowerCase() !== l?.program?.key;
  return (tab.name === prog || !tab.named) && telling ? live : tab.name;
}
const RANK = { blocked: 4, done: 3, working: 2, idle: 1 };
// A sub-agent without a pane isn't in agents(): its raw word, error counting as
// blocked. It's never done: it reports to its parent, and the parent's done is the news.
// A kept sub-agent (one with a pane) is in agents() too: it keeps its own status, done included.
// A Claude Code background session (`claude --bg`) says working or blocked; anything else is idle.
const kidStatus = ({ t, rec, bg }, listed) => {
  if (bg) return bg.state === "working" || bg.state === "blocked" ? bg.state : "idle";
  if (!rec && listed.has(t.address)) return listed.get(t.address);
  const s = rec ? rec.state : t.status;
  if (rec && !Object.hasOwn(RANK, s) && s !== "error") return "idle";
  return s === "error" ? "blocked" : s === "done" ? "idle" : s;
};
const SORTS = [
  { id: "priority", label: "Priority", icon: "clock" },
  { id: "grouped", label: "Grouped by space", icon: "layers" },
];
const sortOf = () => SORTS.find((s) => s.id === shared("agents.sort")) ?? SORTS[0];
const SECTION = { 4: "Needs you", 3: "Done", 2: "Working", 1: "Idle" };
const SECTION_STATUS = { 4: "blocked", 3: "done", 2: "working" };

function duration(ms) {
  const m = Math.floor(ms / 60000);
  if (m < 1) return "<1m";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

// The agent's icon from the app's program table: a one-color glyph or a picture.
function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}

// Whether a file holds the text, searched by the system: readTextFile stops at 1 MiB, and a
// Claude conversation is often far bigger. Windows has findstr, not grep.
async function holds(path, text, win) {
  const r = await (win ? exec("findstr", ["/M", `/C:${text}`, path]) : exec("grep", ["-qF", text, path])).catch(() => null);
  return r?.code === 0;
}

// The names people gave rows. Shared, so the default layout's agents list shows them too.
function summaries() {
  const names = shared("agents.summaries");
  return names && typeof names === "object" && !Array.isArray(names) ? names : {};
}

// They used to be this mod's own: copy them once, and leave the originals for an older Herdr.
function shareSummaries() {
  if (localStorage.getItem("summaries.shared")) return;
  const own = {};
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key.startsWith("summary/")) own[key] = localStorage.getItem(key);
  }
  if (Object.keys(own).length) setShared("agents.summaries", { ...own, ...summaries() });
  localStorage.setItem("summaries.shared", "true");
}

export default class Agents extends View {
  init(_props, cx) {
    if (props()?.sortMenu || props()?.agentMenu) return;
    // The bar over an attached background session: it owns the `claude attach` terminal.
    this.attached = props()?.attachBar?.terminal ?? null;
    if (this.attached) return;
    this.folded = new Set();
    // Claude Code's background sessions by the agent that started them, and that link per session id.
    this.bgKids = new Map();
    this.bgLinks = new Map();
    if (!checking()) {
      shareSummaries();
      cx.timer.every(10000, (cx) => this.pollBg(cx));
      this.pollBg(cx);
      cx.timer.every(60000, (cx) => this.pollNext(cx));
      this.pollNext(cx);
    }
    this.editing = null;
    // Each agent's last state and when it changed (ms), kept across restarts.
    try { this.changed = JSON.parse(localStorage.getItem("changed") ?? "{}"); } catch { this.changed = {}; }
    if (!this.changed || typeof this.changed !== "object" || Array.isArray(this.changed)) this.changed = {};
    try { this.pendingPins = JSON.parse(localStorage.getItem("pins") ?? "[]"); } catch { this.pendingPins = []; }
    if (!Array.isArray(this.pendingPins)) this.pendingPins = [];
    if (!this.pendingPins.length) localStorage.removeItem("pins");
    this.migratingPins = new Set();
    cx.timer.every(30000, (cx) => cx.notify());
  }

  // Stamps agents whose state changed. Done and idle count as one: looking at a
  // finished agent turns done into idle, and looking isn't the agent doing anything.
  track(list, now) {
    let dirty = false;
    for (const a of list) {
      const s = a.status === "done" ? "idle" : a.status;
      if (this.changed[a.address]?.s === s) continue;
      this.changed[a.address] = { s, at: now };
      dirty = true;
    }
    if (!dirty) return;
    // Gone and old: the list alone is empty right after a start.
    const listed = new Set(list.map((a) => a.address));
    for (const [k, c] of Object.entries(this.changed)) if (!listed.has(k) && now - c.at > 30 * 86400000) delete this.changed[k];
    localStorage.setItem("changed", JSON.stringify(this.changed));
  }

  // Keep offline pins until their terminal returns, and keep each pending until
  // core echoes the label so a failed write doesn't erase the old pin.
  migratePins(all) {
    const listed = new Map(all.filter((t) => t.state === "live").map((t) => [t.address, t]));
    const pending = this.pendingPins.filter((address) => {
      const terminal = listed.get(address);
      if (!terminal) return true;
      if (terminal.labels?.["herdr.pinned"]) return false;
      if (!this.migratingPins.has(address)) {
        this.migratingPins.add(address);
        run("terminal.pin", { terminal: address, pinned: true });
      }
      return true;
    });
    if (pending.length === this.pendingPins.length) return;
    this.pendingPins = pending;
    if (pending.length) localStorage.setItem("pins", JSON.stringify(pending));
    else localStorage.removeItem("pins");
  }

  since(a) {
    return this.changed[a.address]?.at ?? 0;
  }

  rank(a) {
    return RANK[a.status] ?? 0;
  }

  sortMenu(t) {
    const on = sortOf().id;
    return v_flex()
      .w_full()
      .p(5)
      .bg(t.popover)
      .text_size(12.8)
      .child(div().px(8).pt(4).pb(6).text_size(11).text_color(t.dim).child("Sort agents"))
      .children(SORTS.map((s) => h_flex()
        .id(`sort-${s.id}`)
        .h(31)
        .px(8)
        .gap(9)
        .rounded(7)
        .items_center()
        .text_color(t.foreground)
        .hover((el) => el.bg(t.hover))
        .on_click(() => {
          setShared("agents.sort", s.id);
          closeOverlay(props().overlay);
        })
        .child(svg(`mods/workspace-chrome/${s.icon}.svg`).size(14).flex_none().text_color(t.muted))
        .child(div().flex_1().child(s.label))
        .when(s.id === on, (el) => el.child(svg("mods/workspace-chrome/check.svg").size(14).flex_none().text_color(t.foreground)))));
  }

  peek(addr) {
    run("terminal.peek", { terminal: addr });
  }

  // What each waiting Claude said to do next (next.js), by address, for the rows' tags and
  // the pane headers: `{text, context, tag, session, turn}`. A new turn or another session
  // (/clear, /resume) in the terminal ends one. This computer only: the files are here.
  pollNext(cx) {
    if (this.readingNext) return;
    this.readingNext = true;
    cx.spawn(async () => {
      const old = shared("agents.next") ?? {};
      const all = terminals();
      const next = {};
      for (const a of agents()) {
        if (a.app !== "claude-code" || a.address.includes("/")) continue;
        const known = old[a.address];
        if (a.status === "working" || a.status === "blocked") continue;
        const terminal = all.find((t) => t.address === a.address);
        try {
          const s = JSON.parse(await readFile(`${home()}/.claude/sessions/${terminal.foreground.pid}.json`, "utf8"));
          if (known?.session === s.sessionId && known.turn === terminal.turn) { next[a.address] = known; continue; }
          const [command, args] = tailOf(transcriptOf(home(), s.cwd, s.sessionId), window()?.platform === "windows");
          const found = nextFrom((await exec(command, args)).stdout);
          if (found) next[a.address] = { ...found, session: s.sessionId, turn: terminal.turn };
        } catch {} // no such session or conversation (yet)
      }
      this.readingNext = false;
      if (JSON.stringify(next) !== JSON.stringify(old)) setShared("agents.next", next);
    });
  }

  // `[확인필요]` before a waiting Claude's name.
  tag(t, a) {
    if (a.status === "working" || a.status === "blocked") return null;
    const next = shared("agents.next")?.[a.address];
    if (!next || terminals().find((x) => x.address === a.address)?.turn !== next.turn) return null;
    const color = { 확인필요: t.blocked, 리뷰: t.accent, 완료: t.done }[next.tag] ?? t.dim;
    return div().flex_none().text_size(11).font_medium().text_color(color).child(`[${next.tag}]`);
  }

  // Claude Code's background sessions (`claude --bg`) run in Claude's own daemon, not in a
  // terminal, so the core never sees them: `claude agents --json` lists them. This computer only.
  pollBg(cx) {
    if (this.polling) return;
    const claudes = agents().filter((a) => a.app === "claude-code" && !a.address.includes("/"));
    if (!claudes.length) {
      if (this.bgKids.size) { this.bgKids = new Map(); cx.notify(); }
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
          const parent = await this.bgParent(s, sessions, claudes);
          if (parent) kids.set(parent, [...(kids.get(parent) ?? []), s]);
        }
        this.bgKids = kids;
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
  async bgParent(s, sessions, claudes) {
    const known = this.bgLinks.get(s.id);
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
    if (parent) this.bgLinks.set(s.id, parent);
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

  attachBar(t) {
    const { name } = props().attachBar;
    return h_flex().size_full().px(12).gap(8).items_center().bg(t.surface).border_b(1).border_color(t.border).text_size(12)
      .child(div().truncate().font_semibold().text_color(t.foreground).child(name))
      .child(div().flex_1().truncate().text_color(t.dim).child("background session · keeps running when closed"))
      .child(div().id("attach-close").px(8).py(2).rounded(5).text_color(t.muted).cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click(() => closeOverlay(props().overlay))
        .child("✕"));
  }

  // However the overlay goes (✕, a click beside it), the attach ends with it; the session doesn't.
  close() {
    if (this.attached && terminals().some((x) => x.address === this.attached && x.state === "live")) {
      run("terminal.kill", { terminal: this.attached });
    }
  }

  // Live sub-agents of `addr`, depth first, each with the tree lines in front of it.
  tree(all, addr, lead = []) {
    const kids = all.filter((k) => k.parent === addr && k.state === "live");
    const records = Object.entries(all.find((k) => k.address === addr)?.records ?? {});
    // Leaves after the terminals: background sessions it started, then in-process records.
    const leaves = [
      ...(this.bgKids?.get(addr) ?? []).map((s) => ({ bg: s, parent: addr })),
      ...records.map(([id, rec]) => ({ rec: { id, title: rec.title, state: rec.state }, parent: addr })),
    ];
    const nodes = kids.flatMap((k, i) => {
      const last = i === kids.length - 1 && leaves.length === 0;
      return [
        { t: k, lines: [...lead, last ? "└" : "├"] },
        ...this.tree(all, k.address, [...lead, last ? "" : "│"]),
      ];
    });
    return nodes.concat(leaves.map((n, i) => ({ ...n, lines: [...lead, i === leaves.length - 1 ? "└" : "├"] })));
  }

  finishSummary(save, cx) {
    if (!this.editing) return;
    const { key, input } = this.editing;
    if (save) {
      const value = input.value().trim();
      const { [key]: _old, ...names } = summaries();
      setShared("agents.summaries", value ? { ...names, [key]: value } : names);
    }
    this.editing = null;
    cx.notify();
  }

  startSummary(key, value) {
    const input = InputState.new({ value, placeholder: "Task summary" });
    input.set_selected_range({ start: 0, end: value.length });
    input.on("submit", (_e, cx) => this.finishSummary(true, cx));
    this.editing = { key, input };
    input.focus();
  }

  // A row's right-click menu: this mod again as a popup. Its Rename comes back
  // through shared state, answered only by the copy holding the same token.
  // `pinned` undefined: no Pin item; no `terminal`: no Pin or Delete.
  openMenu(target) {
    const token = Math.random().toString(36);
    this.menu = { token, key: target.key, value: target.value };
    const count = 1 + (target.terminal && target.pinned !== undefined ? 1 : 0) + (target.terminal ? 1 : 0);
    openOverlay({ mod: "agents", kind: "popup", width: 200, height: count * 31 + 10,
      props: { agentMenu: { token, terminal: target.terminal ?? null, pinned: target.pinned } } });
  }

  agentMenu(t) {
    const { token, terminal, pinned } = props().agentMenu;
    const items = [
      { id: "rename", label: "Rename", icon: "square-pen", act: () => setShared("agents.rename", token) },
      ...(terminal && pinned !== undefined ? [{ id: "pin", label: pinned ? "Unpin" : "Pin to the top", icon: pinned ? "pin-off" : "pin",
        act: () => run("terminal.pin", { terminal, pinned: !pinned }) }] : []),
      // Ending an agent can't be undone: ask first, as closing a space does.
      ...(terminal ? [{ id: "delete", label: "Delete", icon: "x", danger: true, act: () => openOverlay({ mod: "confirm", kind: "dialog", width: 380,
        props: { title: "Delete agent?", detail: "This ends the agent and closes its terminal. It can't be undone.", command: { name: "terminal.kill", args: { terminal } } } }) }] : []),
    ];
    const red = t.ansi1;
    return v_flex().w_full().p(5).bg(t.popover).text_size(12.8)
      .children(items.map((it) => h_flex()
        .id(`agent-menu-${it.id}`)
        .h(31).px(8).gap(9).rounded(7).items_center()
        .text_color(it.danger ? red : t.foreground)
        .hover((el) => el.bg(it.danger ? red + "26" : t.hover))
        .on_click(() => {
          closeOverlay(props().overlay);
          it.act();
        })
        .child(svg(`mods/workspace-chrome/${it.icon}.svg`).size(14).flex_none().text_color(it.danger ? red : t.muted))
        .child(div().flex_1().child(it.label))));
  }

  summaryInput(t, key) {
    return h_flex().id(`input-${key}`).flex_1().min_w(0).gap(4).items_center()
      .on_click((_e, cx) => cx.stop_propagation())
      .on_key_down((e, cx) => {
        if (e.key !== "escape") return;
        cx.stop_propagation();
        this.finishSummary(false, cx);
      })
      .child(div().flex_1().min_w(0).child(Input.new(this.editing.input).h(24).w_full()
        .px(4).rounded(4).border_1().border_color(t.accent).bg(t.background)))
      .child(div().id(`save-${key}`).flex_none().cursor_pointer().text_color(t.accent)
        .tooltip("Save task summary").on_click((_e, cx) => {
          cx.stop_propagation();
          this.finishSummary(true, cx);
        }).child("Save"));
  }

  subRow(t, s, shown, compact) {
    const { t: k, rec, bg } = s;
    const st = kidStatus(s, this.listed);
    const pic = k && icon(k.program, 14, t.foreground);
    const on = k && k.address === shown;
    const title = bg ? bg.name || bg.id : rec ? rec.title || rec.id : k.name || k.template || k.program?.name || k.address;
    const key = bg ? `summary/bg/${bg.id}` : rec ? `summary/${s.parent}/record/${rec.id}` : `summary/${k.address}`;
    const summary = summaries()[key] ?? title;
    const editing = this.editing?.key === key;
    return h_flex()
      .id(bg ? `bg-${bg.id}` : rec ? `rec-${s.parent}-${rec.id}` : `sub-${k.address}`)
      .pl(39)
      .pr(8)
      .rounded(8)
      .h(26)
      .flex_none()
      .gap(0)
      .items_center()
      .text_size(12.5)
      .when(on, (el) => el.bg(t.raised))
      .when(Boolean(k), el => el.hover((s) => s.bg(t.hover))
        .on_click(() => (this.listed.has(k.address) ? run("pane.focus", { terminal: k.address }) : this.peek(k.address))))
      .when(Boolean(bg), el => el.hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.attach(bg, cx)))
      .on_mouse_down("right", (_e, cx) => {
        cx.stop_propagation();
        this.openMenu({ key, value: summary, terminal: k?.address });
      })
      .children(s.lines.map(l => div().self_start().mt(-4).w(9).h(17).mr(4).flex_none()
        .when(Boolean(l), el => el.border_l(1.5).border_color(t.input))
        .when(l === "└" || l === "├", el => el.border_b(1.5).rounded_bl(6))))
      .when(Boolean(pic), el => el.child(div().mr(8).child(pic)))
      .child(editing ? this.summaryInput(t, key) : div().flex_1().truncate().text_color(on ? t.foreground : t.muted).child(summary))
      .child(this.status(t, { status: st }, compact));
  }

  // compact: a ! for blocked where a header already says "Needs you".
  status(t, a, compact = false) {
    const color = t[a.status] ?? t.dim;
    if (a.status === "working") return svg("mods/workspace-chrome/spinner.svg").size(12).mx(1).flex_none().text_color(t.working).spin(900);
    if (a.status === "blocked" && compact) return div().size(14).flex_none().rounded(4).bg(t.blocked + "26").text_size(10.5).font_bold().text_color(t.blocked).flex().items_center().justify_center().child("!");
    if (a.status === "blocked") return div().flex_none().px(6).h(18).rounded(5).bg(t.blocked + "26").text_size(10.5).font_semibold().text_color(t.blocked).flex().items_center().child("Needs you");
    // Idle: a ring; done: a dot.
    if (a.status === "idle") return div().size(7).mx(3).flex_none().rounded(4).border(1.5).border_color(t.idle ?? t.dim);
    return div().size(7).mx(3).flex_none().rounded(4).bg(a.status === "done" ? color : t.dim + "00");
  }

  render(cx) {
    const t = theme();
    if (props()?.sortMenu) return this.sortMenu(t);
    if (props()?.agentMenu) return this.agentMenu(t);
    if (props()?.attachBar) return this.attachBar(t);
    if (this.menu && shared("agents.rename") === this.menu.token) {
      const { key, value } = this.menu;
      this.menu = null;
      // Input state can't be created or focused during render: start editing just after it.
      cx.timer.after(0, (cx) => { this.startSummary(key, value); cx.notify(); });
    }
    const collapsed = narrow();
    const sort = sortOf();
    let list = agents();
    this.listed = new Map(list.map((a) => [a.address, a.status]));
    const all = terminals();
    this.migratePins(all);
    const shown = focused()?.agent;
    const now = Date.now();
    this.track(list, now);
    // A kept sub-agent (one with a pane) is in agents() too: where a tree shows
    // it, it gets no row of its own, unless it's pinned.
    const nested = new Set(collapsed ? [] : list.flatMap((a) => this.tree(all, a.address).flatMap((s) => s.t ? [s.t.address] : [])));
    list = list.filter((a) => a.pinned || !nested.has(a.address));
    const tabCounts = new Map();
    for (const a of list) tabCounts.set(a.tab, (tabCounts.get(a.tab) ?? 0) + 1);
    const byPriority = sort.id === "priority";
    // A helper's done is its own row's news: it doesn't pull a working parent out of Working.
    const kidRank = (k) => { const s = kidStatus(k, this.listed); return RANK[s === "done" ? "idle" : s] ?? 0; };
    const urgency = new Map(list.map((a) => [a.address, Math.max(this.rank(a), ...this.tree(all, a.address).map((s) => kidRank(s)))]));
    const rankOf = (a) => urgency.get(a.address);
    if (byPriority) list = [...list].sort((x, y) => rankOf(y) - rankOf(x) || this.since(y) - this.since(x) || y.seq - x.seq);
    const pinned = list.filter((a) => a.pinned);
    const rest = list.filter((a) => !a.pinned);
    list = [...pinned, ...rest];
    // Priority: spaces in sidebar order on top, then Pinned and the urgency sections inside each.
    if (byPriority) {
      const order = new Map(spaces().map((s, i) => [s.id, i]));
      const at = (a) => order.get(a.space) ?? order.size;
      list = [...list].sort((x, y) => at(x) - at(y) || String(x.space).localeCompare(String(y.space)));
    }
    setAgentOrder(list.map((a) => a.address));

    const withKids = (a, i) => {
      const subs = collapsed ? [] : this.tree(all, a.address);
      const r = row(a, i, subs);
      if (this.folded.has(a.address)) return [r];
      return [r, ...subs.map((s) => this.subRow(t, s, shown, byPriority))];
    };

    // The fold chevron; folded, the count too, colored by the most urgent one.
    const fold = (a, subs) => {
      const sts = subs.map((s) => kidStatus(s, this.listed));
      const top = sts.reduce((m, s) => ((RANK[s] ?? 0) > (RANK[m] ?? 0) ? s : m), null);
      const open = !this.folded.has(a.address);
      return div()
        .id(`fold-${a.address}`)
        .h(18)
        .px(3)
        .gap(3)
        .flex()
        .items_center()
        .rounded(4)
        .text_size(11)
        .text_color(open ? t.dim : (t[top] ?? t.dim))
        .cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => {
          cx.stop_propagation();
          open ? this.folded.add(a.address) : this.folded.delete(a.address);
          cx.notify();
        })
        .child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(11).flex_none())
        .when(!open, (el) => el.child(String(subs.length)));
    };

    // A row reads "space \u00b7 detail": the detail is a tab someone named or the
    // agent's own title, never an automatic tab number unless two rows would
    // otherwise read the same.
    // Read the pane snapshot once: every host read copies the whole list into JS.
    const leads = leadPanes(panes());
    const tabs = new Map(spaces().flatMap(s => s.tabs).map(tab => [tab.id, tab]));
    const labels = new Map(list.map(a => {
      const tab = tabs.get(a.tab);
      const many = tabCounts.get(a.tab) > 1;
      return [a.address, tab ? title(many ? { ...tab, named: false } : tab, many ? a : leads.get(a.tab)) : (a.title || a.program?.name || "")];
    }));
    const label = (a) => labels.get(a.address);
    const detail = new Map(list.map(a => [a.address, /^\d+$/.test(label(a)) ? null : label(a)]));
    const seen = {};
    for (const a of list) { const k = `${a.space_name}\u0000${detail.get(a.address) ?? ""}`; seen[k] = (seen[k] ?? 0) + 1; }
    for (const a of list) {
      if (detail.get(a.address) == null && seen[`${a.space_name}\u0000`] > 1) detail.set(a.address, label(a));
    }

    const row = (a, i, subs = []) => {
      const pic = icon(a.program, 16, t.foreground);
      const key = `summary/${a.address}`;
      const summary = summaries()[key];
      const more = summary ?? detail.get(a.address);
      const editing = this.editing?.key === key;
      // An agent on another machine (`vps/t7`) says which.
      const machine = a.address.includes("/") ? a.address.split("/")[0] : null;
      if (collapsed) {
        return h_flex()
          .id(`ag-${a.address}`)
          .h(26)
          .mx(6)
          .px(2)
          .rounded(6)
          .flex_none()
          .items_center()
          .gap(4)
          .when(a.focused, (el) => el.bg(t.selected))
          .hover((s) => s.bg(t.hover))
          .on_click(() => run("pane.focus", { pane: a.pane }))
          .child(div().flex_1().min_w(0).whitespace_nowrap().text_right().text_color(a.focused ? t.foreground : t.muted).child(String(i + 1)))
          .child(h_flex().w(14).flex_none().items_center().justify_center().child(this.status(t, a, true)));
      }
      const when = this.since(a);
      const idle = a.status === "idle" && !a.focused;
      const isPinned = a.pinned;
      // Under a space header the space goes without saying; an automatic tab number says nothing.
      // Without a space header above (grouped view's Pinned) the row names its space.
      const full = !byPriority && isPinned;
      const tag = this.tag(t, a);
      const name = full ? a.space_name || label(a) : more ?? (/^\d+$/.test(label(a)) ? a.program?.name || label(a) : label(a));
      return h_flex()
        .id(`ag-${a.address}`)
        .px(8)
        .h(30)
        .flex_none()
        .rounded(8)
        .items_center()
        .gap(9)
        .when(a.focused, (el) => el.bg(t.selected))
        .cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .on_click(() => run("pane.focus", { pane: a.pane }))
        .on_mouse_down("right", (_e, cx) => {
          cx.stop_propagation();
          this.openMenu({ key, value: more ?? label(a) ?? "", terminal: a.address, pinned: isPinned });
        })
        .when(Boolean(pic), el => el.child(div().id(`agent-fold-${a.address}`)
          .when(subs.length > 0, el => el.on_click((_e, cx) => {
            cx.stop_propagation();
            this.folded.has(a.address) ? this.folded.delete(a.address) : this.folded.add(a.address);
            cx.notify();
          })).child(pic)))
        .child(editing ? this.summaryInput(t, key) : h_flex().flex_1().min_w(0).gap(5).items_center()
          .when(Boolean(tag), el => el.child(tag))
          .child(div().min_w(0).max_w(full && more ? 120 : 200).truncate().text_color(idle ? t.muted : t.foreground).when(!full, (el) => el.font_semibold()).child(name))
          .when(full && Boolean(more), el => el.child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(`\u00b7 ${more}`))))
        .when(Boolean(machine), el => el.child(div().text_size(10).text_color(t.dim).child(machine)))
        .when(subs.length > 0, el => el.child(fold(a, subs)))
        .when(!editing && Boolean(when), el => el.child(div().flex_none().text_size(11).text_color(t.dim).child(duration(now - when))))
        .child(this.status(t, a, byPriority && !isPinned));
    };

    // Groups in list order: spaces. Agents of a space are next to each other in
    // the list, so neighbours make a group. Grouped: Pinned first, across spaces.
    // Priority: each space holds its own Pinned and urgency sections.
    const groups = !byPriority && pinned.length ? [{ id: "pinned", label: "Pinned", status: null, members: pinned }] : [];
    for (const a of byPriority ? list : rest) {
      const id = `sp-${a.space}`;
      if (groups.at(-1)?.id === id) groups.at(-1).members.push(a);
      else groups.push({ id, label: a.space_name || "", status: null, members: [a], sections: byPriority ? [] : null });
      if (!byPriority) continue;
      const sections = groups.at(-1).sections, r = rankOf(a) || RANK.idle;
      const sec = a.pinned ? `${id}-pinned` : `${id}-sec-${r}`;
      if (sections.at(-1)?.id === sec) sections.at(-1).members.push(a);
      else sections.push({ id: sec, label: a.pinned ? "Pinned" : SECTION[r], status: a.pinned ? null : SECTION_STATUS[r], members: [a] });
    }

    // A group's header; it folds the group. Folded, it says how many and the most urgent state.
    const header = (g) => {
      const open = !this.folded.has(g.id);
      const top = g.members.reduce((m, a) => ((RANK[a.status] ?? 0) > (RANK[m] ?? 0) ? a.status : m), null);
      return h_flex()
        .id(g.id)
        .px(8)
        .pt(8)
        .h(30)
        .flex_none()
        .gap(6)
        .items_center()
        .text_size(11)
        .font_medium()
        .cursor_pointer()
        .hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => {
          open ? this.folded.add(g.id) : this.folded.delete(g.id);
          cx.notify();
        })
        .when(Boolean(g.sections), (el) => el.text_size(12).font_semibold())
        .child(div().truncate().text_color(g.sections ? t.muted : t[g.status] ?? t.dim).child(g.label))
        .when((byPriority && !g.sections) || !open, (el) => el.child(div().text_color(t.dim).child(String(g.members.length))))
        .child(div().flex_1())
        .when(!open, (el) => el
          .when((!byPriority || Boolean(g.sections)) && top && top !== "idle", (el) => el.child(this.status(t, { status: top }, true)))
          .child(svg("mods/workspace-chrome/chevron-right.svg").size(11).flex_none().text_color(t.dim)));
    };
    const rows = collapsed
      ? list.flatMap(withKids)
      : groups.flatMap((g) => [header(g), ...(this.folded.has(g.id) ? []
        : g.sections ? g.sections.flatMap((s) => [header(s), ...(this.folded.has(s.id) ? [] : s.members.flatMap(withKids))])
        : g.members.flatMap(withKids))]);

    return v_flex()
      .size_full()
      .min_h(0)
      .bg(t.chrome)
      .border_t(1)
      .border_color(t.border)
      .text_size(13)
      .when(!collapsed, (el) =>
        el.child(
          h_flex()
            .px(16)
            .h(41)
            .pt(14)
            .pb(5)
            .flex_none()
            .items_center()
            .justify_between()
            .child(div().text_size(11.5).font_medium().text_color(t.dim).child("Agents"))
            .child(
              div()
                .id("ag-sort")
                .text_size(11)
                .text_color(t.dim)
                .hover((s) => s.text_color(t.foreground))
                .on_click(() => openOverlay({ mod: "agents", kind: "popup", width: 200, height: 140, props: { sortMenu: true } }))
                .tooltip(`Sort agents: ${sort.label}`)
                .child(svg(`mods/workspace-chrome/${sort.icon}.svg`).size(14)),
            ),
        ),
      )
      .when(list.length === 0 && !collapsed, (el) =>
        el.child(div().px(12).text_size(12).text_color(t.dim).child("No agent status yet. Agents show up here when they report their status. Older versions and agents inside tmux may not.")),
      )
      .child(v_flex().id("ag-list").flex_1().min_h(0).px(collapsed ? 0 : 8).overflow_y_scrollbar().mode("always").children(rows))
      .when(collapsed, (el) =>
        el.child(
          h_flex()
            .h(28)
            .items_center()
            .justify_center()
            .child(
              div()
                .id("collapse")
                .text_size(13)
                .text_color(t.dim)
                .hover((s) => s.text_color(t.foreground))
                .on_click(toggleSidebar)
                .child("»"),
            ),
        ),
      );
  }
}
