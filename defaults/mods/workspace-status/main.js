import { View, div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { spaces, agents, theme, run, window, keys, checking, props, exec, home, readTextFile } from "herdr";
import * as usage from "./usage.js";

// How often each source is asked: Claude is a web API, Codex a local log scan.
const POLL = { claude: 300000, codex: 60000 };
const NAMES = { claude: "Claude", codex: "Codex" };

// The local WeKnora stack (docs/agent-setup.md) comes up with the app. Only where it was
// installed; safe to repeat, since a running stack stays as it is.
export async function startWeknora() {
  const script = `${home()}/.weknora/up.mjs`;
  if (await readTextFile(script) == null) return;
  const { code, stderr } = await exec("node", [script], { timeout: 600000 });
  if (code) throw new Error(stderr);
}

const left = (at) => {
  const m = Math.max(0, Math.round((at - Date.now()) / 60000));
  return m >= 1440 ? `${Math.floor(m / 1440)}d ${Math.floor((m % 1440) / 60)}h` : m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`;
};

function formatShortcut(keys, mac) {
  const labels = mac
    ? { control: "⌃", alt: "⌥", shift: "⇧", platform: "⌘", function: "Fn" }
    : { control: "Ctrl", alt: "Alt", shift: "⇧", platform: "Super", function: "Fn" };
  const modifier = new Map([
    ["ctrl", "control"], ["alt", "alt"], ["shift", "shift"], ["fn", "function"],
    ["cmd", "platform"], ["super", "platform"], ["win", "platform"],
    ["secondary", mac ? "platform" : "control"],
  ]);
  const keyLabels = new Map([...Object.entries(labels), ["escape", "Esc"], ["pageup", "Page Up"], ["pagedown", "Page Down"]]);
  const lowerAscii = text => text.replace(/[A-Z]/g, letter => letter.toLowerCase());

  return (keys ?? "").split(/\p{White_Space}+/u).filter(Boolean).map(stroke => {
    const parts = stroke.split("-");
    const held = new Set();
    let key;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const lower = lowerAscii(part);
      const mod = modifier.get(lower);
      if (mod) {
        held.add(mod);
      } else if (i === parts.length - 1) {
        if (/^[A-Z]$/.test(part)) held.add("shift");
        key = lower;
      } else if (parts[i + 1] === "" && stroke.endsWith("-")) {
        key = "-";
        break;
      } else if (parts[i + 1].length > 1 && parts[i + 1].startsWith(">")) {
        key = part;
        i++;
      } else {
        return stroke;
      }
    }
    // A modifier-only stroke presses the first held key in GPUI's priority order.
    if (key === undefined) {
      key = ["shift", "control", "alt", "platform", "function"].find(mod => held.has(mod));
      if (key === undefined) return stroke;
      held.delete(key);
    }
    const first = [...key][0] ?? "";
    const label = keyLabels.get(key) ?? first.toUpperCase() + key.slice(first.length);
    return [...Object.keys(labels).filter(mod => held.has(mod)).map(mod => labels[mod]), label].join(mac ? "" : " ");
  }).join(", ");
}

export default class WorkspaceStatus extends View {
  init(_props, cx) {
    this.usage = {};
    if (checking()) return;
    startWeknora().catch((e) => console.error("weknora:", e));
    cx.timer.every(60000, (cx) => cx.notify());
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

  // "Claude(Pro) 5h 56% (2h 15m) · wk 8% (2d 3h)".
  meter(t, name) {
    const u = this.usage[name];
    const worst = Math.max(0, ...(u?.parts ?? []).map((p) => p.used));
    const color = u?.error ? t.dim : worst >= 90 ? t.blocked : worst >= 70 ? t.working : t.muted;
    const text = !u ? "…" : u.error ? u.error
      : u.parts.map((p) => `${p.label} ${p.used}%${Number.isFinite(p.reset) ? ` (${left(p.reset)})` : ""}`).join(" · ");
    return h_flex().id(`usage-${name}`).gap(5).items_center().text_color(color)
      .child(div().text_color(t.foreground).child(u?.plan ? `${NAMES[name]}(${u.plan})` : NAMES[name])).child(text);
  }

  // The palette key as actually bound, not a hardcoded one; without a
  // binding the hint stays useful ("commands") instead of lying.
  hint(t) {
    const b = keys().find((k) => k.section === "global" && k.action === "app.palette");
    const key = formatShortcut(b?.keys, window()?.platform === "macos");
    return key ? `${key}  commands` : "commands";
  }

  render() {
    const t = theme();
    const space = spaces().find(s => s.active);
    // Bare, for a layout whose sidebar footer already names the machine.
    const bare = Boolean(props()?.bare);
    const list = agents();
    const needs = list.filter(a => a.status === "blocked").length;
    const label = (icon, text) => h_flex().gap(6).items_center().child(svg(`mods/workspace-chrome/${icon}.svg`).size(13)).child(text);
    return h_flex().size_full().px(14).gap(16).items_center().bg(t.chrome).when(!bare, el => el.border_t(1).border_color(t.border)).text_size(11.8).text_color(t.muted)
      .when(!bare, el => el.child(label(space?.machine ? "server" : "monitor", space?.machine ?? "This computer")))
      .when(Boolean(space?.branch), el => el.child(label("branch", space.branch)))
      .child(h_flex().gap(6).items_center().child(div().size(6).rounded(3).bg(t.dim)).child(`${list.length} ${list.length === 1 ? "agent" : "agents"}`)
        .when(needs > 0, el => el.child(div().text_color(t.blocked).child(`· ${needs} ${needs === 1 ? "needs" : "need"} you`))))
      .child(div().flex_1())
      .children(Object.keys(POLL).map((name) => this.meter(t, name)))
      .child(div().id("palette").text_color(t.dim).on_click(() => run("app.palette")).child(this.hint(t)));
  }
}
