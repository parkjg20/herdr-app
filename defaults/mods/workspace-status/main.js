import { View, div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { spaces, agents, theme, run, window, keys, checking } from "herdr";
import * as usage from "./usage.js";

// How often each source is asked: Claude is a web API, Codex a local log scan.
const POLL = { claude: 300000, codex: 60000 };
const NAMES = { claude: "Claude", codex: "Codex" };

const left = (at) => {
  const m = Math.max(0, Math.round((at - Date.now()) / 60000));
  return m >= 1440 ? `${Math.floor(m / 1440)}d ${Math.floor((m % 1440) / 60)}h` : m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`;
};

export default class WorkspaceStatus extends View {
  init(_props, cx) {
    this.usage = {};
    if (checking()) return;
    for (const [name, every] of Object.entries(POLL)) {
      const load = (cx) => cx.spawn(async (cx) => {
        let next;
        try { next = await usage[name](); }
        catch (e) { next = { error: String(e?.message ?? e) }; }
        // A failed ask keeps the last numbers rather than replacing them with an error.
        this.usage[name] = next.error && this.usage[name]?.parts ? this.usage[name] : next;
        cx.notify();
      });
      load(cx);
      cx.timer.every(every, load);
    }
  }

  // "Claude 5h 56% · wk 8%"; hovered, when each window resets.
  meter(t, name) {
    const u = this.usage[name];
    const worst = Math.max(0, ...(u?.parts ?? []).map((p) => p.used ?? 0));
    const color = u?.error ? t.dim : worst >= 90 ? t.blocked : worst >= 70 ? t.working : t.muted;
    const hovered = this.hovered === name;
    const text = !u ? "…" : u.error ? u.error
      : u.parts.map((p) => `${p.label} ${p.used ?? "?"}%${hovered && p.reset ? ` (${left(p.reset)})` : ""}`).join(" · ");
    return h_flex().id(`usage-${name}`).gap(5).items_center().text_color(color)
      .on_hover((h, cx) => { this.hovered = h ? name : null; cx.notify(); })
      .child(div().text_color(t.foreground).child(NAMES[name])).child(text);
  }

  // The palette key as actually bound, not a hardcoded one; without a
  // binding the hint stays useful ("commands") instead of lying.
  hint(t) {
    const mac = window()?.platform === "macos";
    const mod = { cmd: mac ? "⌘" : "Ctrl+", ctrl: mac ? "⌃" : "Ctrl+", shift: mac ? "⇧" : "Shift+", alt: mac ? "⌥" : "Alt+", option: mac ? "⌥" : "Alt+" };
    const b = keys().find((k) => k.section === "global" && k.action === "app.palette");
    const parts = b && b.keys.endsWith("--") ? [...b.keys.slice(0, -2).split("-"), "-"] : b?.keys.split("-");
    const key = parts && parts.map((p) => mod[p.toLowerCase()] ?? p.toUpperCase()).join("");
    return key ? `${key}  commands` : "commands";
  }

  render() {
    const t = theme();
    const space = spaces().find(s => s.active);
    const list = agents();
    const needs = list.filter(a => a.status === "blocked").length;
    const label = (icon, text) => h_flex().gap(6).items_center().child(svg(`mods/workspace-chrome/${icon}.svg`).size(13)).child(text);
    return h_flex().size_full().px(14).gap(16).items_center().bg(t.chrome).border_t(1).border_color(t.border).text_size(11.8).text_color(t.muted)
      .child(label(space?.machine ? "server" : "monitor", space?.machine ?? "This computer"))
      .when(Boolean(space?.branch), el => el.child(label("branch", space.branch)))
      .child(h_flex().gap(6).items_center().child(div().size(6).rounded(3).bg(t.dim)).child(`${list.length} ${list.length === 1 ? "agent" : "agents"}`)
        .when(needs > 0, el => el.child(div().text_color(t.blocked).child(`· ${needs} ${needs === 1 ? "needs" : "need"} you`))))
      .child(div().flex_1())
      .children(Object.keys(POLL).map((name) => this.meter(t, name)))
      .child(div().id("palette").text_color(t.dim).on_click(() => run("app.palette")).child(this.hint(t)));
  }
}
