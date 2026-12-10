// The floorplan of the folder an agent works in, as a pane beside it. Reads
// floorplan/graph.json (written by the floorplan skill) from the agent's folder
// or the nearest one above it, and marks the files changed there right now.
// Opened from the tab bar (tabs mod) with props { terminal }: the agent's terminal.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { panes, spaces, focused, props, exec, readTextFile, theme } from "herdr";

const UP = 12; // folders to look up for floorplan/, from the agent's own
const BOX = 270, GAP = 10, PAD = 12;
const slash = (path) => path.replace(/\\/g, "/").replace(/\/+$/, "");
const above = (dir) => { const i = dir.lastIndexOf("/"); return i > 0 ? dir.slice(0, i) : null; };
const base = (path) => path.slice(path.lastIndexOf("/") + 1);

async function findMap(cwd, on) {
  for (let dir = slash(cwd), i = 0; dir && i < UP; dir = above(dir), i++) {
    const text = await readTextFile(`${dir}/floorplan/graph.json`, { on }).catch(() => null);
    if (text) return { root: dir, graph: JSON.parse(text) };
  }
  return null;
}

// Uncommitted and untracked files under root, keyed by their path from root: "A" | "D" | "U" | "M".
async function changes(root, on) {
  const git = (args) => exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", ...args], { cwd: root, on }).catch(() => null);
  // git status names paths from the repo's top; the map names them from its own folder.
  const prefix = await git(["rev-parse", "--show-prefix"]);
  if (prefix?.code !== 0) return {};
  const status = await git(["status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all", "--", "."]);
  if (status?.code !== 0) return {};
  const from = prefix.stdout.trim(), out = {};
  for (const entry of status.stdout.split("\0").filter(Boolean)) {
    const xy = entry.slice(0, 2), path = entry.slice(3);
    if (!path.startsWith(from)) continue;
    out[path.slice(from.length)] = xy === "??" || xy.includes("A") ? "A" : xy.includes("U") ? "U" : xy.includes("D") ? "D" : "M";
  }
  return out;
}

export default class Floorplan extends View {
  init(_props, cx) {
    this.map = null; this.changed = {}; this.error = null; this.loading = true;
    this.open = new Set(); this.width = 0;
    this.refresh(cx);
    // Files and git change under the agent; a timer, not a folder watch, keeps a busy build quiet.
    cx.timer.every(10000, (cx) => this.refresh(cx));
  }

  // The agent's terminal folder and machine; its pane may have closed, then the focused one.
  where() {
    const terminal = props()?.terminal;
    const pane = panes().find((p) => p.terminal && p.terminal === terminal);
    const f = focused();
    const tab = pane?.tab ?? f?.tab;
    const on = spaces().find((s) => s.tabs?.some((c) => c.id === tab))?.machine ?? null;
    return { cwd: pane?.cwd ?? f?.cwd ?? null, on };
  }

  refresh(cx) {
    if (this.busy) return;
    const { cwd, on } = this.where();
    this.busy = true;
    cx.spawn(async (cx) => {
      try {
        const map = cwd ? await findMap(cwd, on) : null;
        this.map = map;
        this.changed = map ? await changes(map.root, on) : {};
        this.error = null;
      } catch (e) {
        this.error = `Cannot read this floorplan: ${e}`;
      } finally {
        this.busy = false; this.loading = false;
        cx.notify();
      }
    });
  }

  fileRow(t, f) {
    const mark = this.changed[f.p];
    return h_flex().id(`fp-file-${f.p}`).h(22).pl(18).gap(6).items_center().text_size(12).tooltip(f.p)
      .child(div().w(10).flex_none().text_size(11).font_semibold()
        .text_color(mark === "A" ? t.ansi2 : mark === "D" || mark === "U" ? t.ansi1 : t.blocked).child(mark ?? ""))
      .child(div().flex_1().min_w(0).truncate().text_color(mark ? t.foreground : t.muted).child(f.name || base(f.p)));
  }

  // A part of the map and its files: the changed ones always, all of them when opened.
  section(t, node, files) {
    const changed = files.filter((f) => this.changed[f.p]);
    const open = this.open.has(node.id);
    return v_flex()
      .child(h_flex().id(`fp-node-${node.id}`).h(24).gap(6).items_center().rounded(5).cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => { open ? this.open.delete(node.id) : this.open.add(node.id); cx.notify(); })
        .child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(11).flex_none().text_color(t.dim))
        .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(t.foreground).child(node.label || node.id))
        .child(div().flex_none().text_size(11).text_color(changed.length ? t.accent : t.dim)
          .child(changed.length ? `${changed.length}/${files.length}` : String(files.length))))
      .children((open ? files : changed).map((f) => this.fileRow(t, f)));
  }

  box(t, top, width) {
    const { graph } = this.map;
    const parts = [top, ...graph.nodes.filter((n) => n.parent === top.id)];
    const filesOf = (n) => (graph.files ?? []).filter((f) => f.n === n.id);
    const changed = parts.reduce((sum, n) => sum + filesOf(n).filter((f) => this.changed[f.p]).length, 0);
    return v_flex().id(`fp-box-${top.id}`).w(width).flex_none().p(10).gap(4).rounded(8)
      .border_1().border_color(changed ? t.accent : t.border).bg(t.surface)
      .child(h_flex().gap(6).items_center()
        .child(div().flex_1().min_w(0).truncate().font_semibold().text_color(t.foreground).child(top.label || top.id))
        .child(div().flex_none().text_size(10.5).text_color(t.dim).child(top.kind ?? ""))
        .when(changed > 0, (el) => el.child(div().flex_none().px(6).rounded(5).bg(t.accent + "26").text_size(10.5).text_color(t.accent).child(`${changed} changed`))))
      .when(Boolean(top.summary), (el) => el.child(div().text_size(11.5).text_color(t.muted).child(top.summary)))
      .children(parts.filter((n) => filesOf(n).length).map((n) => this.section(t, n, filesOf(n))));
  }

  render(cx) {
    const t = theme();
    const graph = this.map?.graph;
    const total = Object.keys(this.changed).length;
    const cols = Math.max(1, Math.floor((this.width - 2 * PAD + GAP) / (BOX + GAP)));
    const width = this.width ? Math.max(200, (this.width - 2 * PAD - GAP * (cols - 1)) / cols) : BOX;
    const mapped = new Set((graph?.files ?? []).map((f) => f.p));
    const unmapped = Object.keys(this.changed).filter((p) => !mapped.has(p)).sort();
    const message = this.error ?? (this.loading ? "Loading floorplan…"
      : "No floorplan here. Ask the agent to draw one: the floorplan skill writes floorplan/ in the project folder.");
    return v_flex().id("floorplan").size_full().min_h(0).bg(t.background).text_color(t.foreground).text_size(13)
      .on_size_change((size, cx) => { this.width = size.width; cx.notify(); })
      .child(h_flex().h(36).flex_none().px(PAD).gap(8).items_center().border_b(1).border_color(t.border)
        .child(svg("mods/floorplan/floorplan.svg").size(14).flex_none().text_color(t.muted))
        .child(div().flex_none().font_semibold().child("Floorplan"))
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(graph?.project?.name ?? ""))
        .when(total > 0, (el) => el.child(div().flex_none().text_size(11.5).text_color(t.accent).child(`${total} changed`)))
        .child(h_flex().id("fp-refresh").size(24).flex_none().items_center().justify_center().rounded(6).cursor_pointer()
          .tooltip("Refresh").text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => this.refresh(cx))
          .child(svg("mods/files/refresh.svg").size(14))))
      .child(!graph
        ? div().p(PAD).text_size(12).text_color(t.dim).child(message)
        : v_flex().id("fp-body").flex_1().min_h(0).overflow_y_scrollbar().p(PAD).gap(GAP)
          .when(Boolean(graph.project?.summary), (el) => el.child(div().text_size(12).text_color(t.muted).child(graph.project.summary)))
          .child(h_flex().flex_wrap().gap(GAP).items_start()
            .children((graph.nodes ?? []).filter((n) => !n.parent).map((n) => this.box(t, n, width))))
          .when(unmapped.length > 0, (el) => el.child(v_flex().gap(2)
            .child(div().pt(4).text_size(11.5).text_color(t.dim).child(`Changed, not on the map (${unmapped.length})`))
            .children(unmapped.map((p) => this.fileRow(t, { p, name: p }))))));
  }
}
