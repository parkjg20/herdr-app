// A lazy file browser for the focused pane's folder, with bounded read-only previews.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState, TextView } from "gpui-base";
import { spaces, panes, focused, exec, readTextFile, watchFolder, theme, settings, window, openOverlay, shared } from "herdr";

function location() {
  const space = spaces().find(s => s.active), f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  return { cwd: pane?.cwd || f?.cwd || space?.folder, on, space: space?.id };
}
const key = () => JSON.stringify(location());
const LANG = { ts: "js", tsx: "js", mts: "js", cts: "js", jsx: "js", mjs: "js", toml: "yaml", jsonc: "json", svelte: "html", vue: "html" };
const PER_FOLDER = 500, TOTAL = 5000;
const parentOf = path => path.slice(0, Math.max(0, path.lastIndexOf("/")));
const within = (path, folder) => !folder || path === folder || path.startsWith(folder + "/");
const isMarkdown = path => /\.(md|markdown|mdx)$/i.test(path ?? "");

async function directory(path, on) {
  const windowsDirectory = async () => {
    // Windows PowerShell otherwise uses the console code page; exec decodes UTF-8.
    // Links keep directory attributes even when dangling; check their target.
    // Other reparse points (OneDrive's folders) have no LinkType and are folders.
    // PowerShell reads curly single quotes as quotes too, so they're doubled like '.
    const r = await exec("powershell", ["-NoProfile", "-Command", "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); & { param($p) try { if (-not (Get-Item -LiteralPath $p -Force -ErrorAction Stop).PSIsContainer) { exit 3 }; @(Get-ChildItem -LiteralPath $p -Force -ErrorAction Stop | Where-Object Name -ne '.git' | Select-Object -First 501 | ForEach-Object { @{ name=$_.Name; dir=($_.PSIsContainer -and (-not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -or -not $_.LinkType -or ($_.Target -and [IO.Directory]::Exists(([IO.Path]::Combine([IO.Path]::GetDirectoryName($_.FullName), $_.Target[0])))))) } }) | ConvertTo-Json -Compress } catch { if ($_.CategoryInfo.Category -eq 'ObjectNotFound' -or $_.Exception -is [IO.DirectoryNotFoundException]) { exit 3 }; throw } } '" + path.replace(/['‘’‚‛]/g, "$&$&") + "'"], { on });
    if (r.code === 3) return null;
    if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
    const result = JSON.parse(r.stdout || "[]");
    return Array.isArray(result) ? result : [result];
  };
  if (!on && window()?.platform === "windows") return windowsDirectory();
  // A missing directory is distinct from one we cannot search or read.
  const script = 'check() { if [ -d "$1" ]; then [ -r "$1" ] && [ -x "$1" ] || exit 1; else p="$1"; while [ "${p%/*}" != "$p" ]; do p=${p%/*}; if [ -d "${p:-/}" ]; then [ -x "${p:-/}" ] || exit 1; exit 3; fi; done; exit 3; fi; }; check "$1"; n=0; for p in "$1"/* "$1"/.[!.]* "$1"/..?*; do [ -e "$p" ] || [ -L "$p" ] || continue; name=${p##*/}; [ "$name" = .git ] && continue; if [ -d "$p" ]; then kind=d; else kind=f; fi; printf "%s\\0%s\\0" "$kind" "$name"; n=$((n+1)); [ "$n" -gt 500 ] && break; done; check "$1"';
  let r;
  try { r = await exec("sh", ["-c", script, "files", path], { on }); }
  catch (e) {
    if (on && String(e).includes("cannot start sh: program not found")) return windowsDirectory();
    throw e;
  }
  if (r.code === 3) return null;
  if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
  const fields = r.stdout.split("\0"), out = [];
  for (let i = 0; i + 1 < fields.length; i += 2) out.push({ name: fields[i + 1], dir: fields[i] === "d" });
  return out;
}

export default class Files extends View {
  init(_props, cx) {
    this.saved = new Map();
    this.entries = new Map(); this.folders = new Set(); this.queued = new Set(); this.marks = {};
    this.mdSource = false; // markdown files open rendered until toggled
    this.refresh(cx);
    cx.timer.every(10000, cx => this.refresh(cx));
  }

  watch(root, cx) {
    if (this.on || this.watched === root) return;
    this.watched = root;
    const context = this.context;
    cx.spawn(async cx => {
      try { while (this.context === context) { await watchFolder(root); if (this.current(context)) this.refresh(cx); } }
      catch { if (this.context === context) this.watched = null; }
    });
  }

  current(context) {
    return this.context === context && key() === context.key;
  }

  discard(path) {
    for (const folder of this.folders) if (within(folder, path)) this.folders.delete(folder);
    for (const folder of this.entries.keys()) if (within(folder, path)) this.entries.delete(folder);
    if (this.file && within(this.file, path)) this.show(null);
  }

  async loadFolder(path, context, cx) {
    if (!this.current(context)) return;
    const { on, cwd: root } = context;
    const entries = await directory(path ? `${root}/${path}` : root, on);
    if (!this.current(context)) return;
    if (entries === null) {
      this.discard(path);
      if (path) {
        const parent = parentOf(path), siblings = this.entries.get(parent);
        if (siblings) this.entries.set(parent, siblings.filter(entry => entry.name !== path.split("/").pop()));
      }
      return;
    }
    if (path && !this.folders.has(path)) return;

    const prefix = path ? path + "/" : "";
    const children = new Set([...this.folders].filter(folder => parentOf(folder) === path));
    if (this.file?.startsWith(prefix)) children.add(prefix + this.file.slice(prefix.length).split("/")[0]);
    const byName = new Map(entries.map(entry => [entry.name, entry]));
    for (const child of children) {
      const name = child.slice(prefix.length), entry = byName.get(name);
      const dir = this.folders.has(child) || !!this.file?.startsWith(child + "/");
      if (entry?.dir === dir || (!entry && entries.length > PER_FOLDER)) continue;
      // Keep state across an unambiguous case-only rename, using the spelling from disk.
      const sameName = candidate => candidate.name.toLowerCase() === name.toLowerCase();
      const matches = !entry && entries.filter(sameName);
      const previous = this.entries.get(path)?.filter(sameName) ?? [];
      if (matches?.length === 1 && matches[0].dir === dir &&
          (previous.length === 0 || (previous.length === 1 && previous[0].name === name))) {
        const renamed = prefix + matches[0].name;
        for (const folder of [...this.folders]) if (within(folder, child)) {
          this.folders.delete(folder);
          this.folders.add(renamed + folder.slice(child.length));
          if (this.entries.has(folder)) {
            this.entries.set(renamed + folder.slice(child.length), this.entries.get(folder));
            this.entries.delete(folder);
          }
        }
        if (this.file && within(this.file, child)) this.show(renamed + this.file.slice(child.length), cx);
      } else this.discard(child);
    }
    const used = [...this.entries.entries()].filter(([p]) => p !== path).reduce((n, [, e]) => n + e.length, 0);
    this.entries.set(path, entries.slice(0, Math.max(0, Math.min(PER_FOLDER, TOTAL - used))).sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name)));
    if (entries.length > PER_FOLDER || used + entries.length > TOTAL) this.limited = true;
    for (const folder of [...this.folders]) {
      if (parentOf(folder) !== path || !this.folders.has(folder)) continue;
      try { await this.loadFolder(folder, context, cx); }
      catch (e) { if (this.current(context)) this.error ??= String(e); }
      if (!this.current(context)) return;
    }
  }

  refresh(cx) {
    const { cwd, on } = location(), next = key();
    if (next !== this.context?.key) {
      if (this.context) this.saved.set(this.context.key, { folders: this.folders, file: this.file });
      const saved = this.saved.get(next);
      this.context = { key: next, cwd, on }; this.root = cwd; this.on = on; this.entries = new Map(); this.folders = new Set(saved?.folders);
      this.queued = new Set(); this.marks = {}; this.show(null); this.watched = null; this.error = null; this.limited = false;
      this.loading = false;
      if (saved?.file) this.show(saved.file, cx);
    }
    if (cwd && !this.loading) this.requestRefresh("", cx);
  }

  requestRefresh(path, cx) {
    const context = this.context;
    if (!this.current(context) || !context.cwd) return;
    this.queued.add(path);
    if (this.loading) return;
    this.loading = true;
    cx.spawn(async cx => {
      try {
        while (this.current(context) && this.queued.size) {
          const path = this.queued.values().next().value;
          this.queued.delete(path);
          this.error = null;
          if (!path) this.limited = false;
          try { await this.loadFolder(path, context, cx); }
          catch (e) { if (this.current(context)) this.error = String(e); }
          if (!this.current(context)) return;
          if (!path) await this.refreshMarks(context, cx);
          cx.notify();
        }
      } finally { if (this.context === context) this.loading = false; cx.notify(); }
    });
  }

  async refreshMarks(context, cx) {
    const { cwd, on } = context;
    const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on }).catch(() => null);
    const marks = {};
    if (top?.code === 0) {
      // Writes nothing under .git (index lock, fsmonitor cookie): the folder watch would refresh again.
      const status = await exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"], { cwd, on }).catch(() => null);
      if (status?.code === 0) for (const entry of status.stdout.split("\0").filter(Boolean).slice(0, TOTAL)) {
        const xy = entry.slice(0, 2);
        marks[`${top.stdout.trim()}/${entry.slice(3)}`] = xy === "??" || xy.includes("A") ? "A" : xy.includes("U") ? "U" : xy.includes("D") ? "D" : "M";
      }
    }
    if (!this.current(context)) return;
    this.marks = marks;
    if (this.entries.has("")) this.watch(cwd, cx);
  }

  toggle(path, cx) {
    if (this.folders.has(path)) {
      for (const folder of this.folders) if (within(folder, path)) {
        this.folders.delete(folder);
        this.entries.delete(folder);
      }
    } else {
      this.folders.add(path);
      this.requestRefresh(path, cx);
    }
    cx.notify();
  }

  show(path, cx) {
    this.code?.release(); this.code = null; this.text = null; this.file = path; this.fileError = null;
    if (!path || !cx) return;
    const context = this.context, root = this.root, on = this.on;
    cx.spawn(async cx => {
      try {
        const text = await readTextFile(`${root}/${path}`, { on });
        if (this.file !== path || !this.current(context)) return;
        if (text === null) { this.fileError = "This file is no longer available"; return; }
        if (text.includes("\0")) { this.fileError = "Binary file · no text preview"; return; }
        const t = theme(), ext = path.includes(".") ? path.split(".").pop() : "txt";
        this.text = text.length > 400000 ? text.slice(0, 400000) + "\n… (file truncated)" : text;
        this.code = EditorState.new({ language: LANG[ext] ?? ext, readonly: true,
          value: this.text,
          font_family: settings().font_family, font_size: settings().font_size,
          syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6 } });
      } catch { if (this.file === path && this.current(context)) this.fileError = "Cannot preview this file (binary, too large, or unreadable)"; }
      finally { cx.notify(); }
    });
  }

  openMenu(path, dir) {
    // The popup replies to the specific Files copy and location that opened it.
    const refresh = dir ? Math.random().toString(36) : null;
    this.menu = { refresh, path, context: this.context };
    openOverlay({ mod: "menu", kind: "popup", width: 200, props: { tab: "file", target: {
      path: path ? `${this.root}/${path}` : this.root, on: this.on, dir, refresh,
    } } });
  }

  rows(prefix, depth, out, t) {
    if (out.length >= TOTAL || depth > 40) return out;
    for (const entry of this.entries.get(prefix) ?? []) {
      if (out.length >= TOTAL) break;
      const path = prefix ? `${prefix}/${entry.name}` : entry.name, open = this.folders.has(path), mark = this.marks[`${this.root}/${path}`];
      out.push(h_flex().id(`file-${path}`).h(28).flex_none().pl(8 + depth * 18).pr(8).gap(7).items_center().rounded(7).cursor_pointer().hover(s => s.bg(t.hover))
        .on_click((_e, cx) => entry.dir ? this.toggle(path, cx) : this.show(path, cx))
        .on_mouse_down("right", (_e, cx) => {
          cx.stop_propagation();
          this.openMenu(path, entry.dir);
        })
        .child(entry.dir ? svg(`mods/files/chevron-${open ? "down" : "right"}.svg`).size(12).flex_none().text_color(t.dim) : div().w(12).flex_none())
        .child(svg(`mods/files/${entry.dir ? "folder" : "file"}.svg`).size(14).flex_none().text_color(t.muted))
        .child(div().flex_1().min_w(0).truncate().child(entry.name))
        .when(Boolean(mark), el => el.child(div().text_size(11).text_color(mark === "A" ? t.ansi2 : mark === "D" || mark === "U" ? t.ansi1 : t.blocked).child(mark))));
      if (entry.dir && open) this.rows(path, depth + 1, out, t);
    }
    return out;
  }

  render(cx) {
    if (key() !== this.context?.key) this.refresh(cx);
    const refresh = shared("files.refresh");
    if (refresh && this.menu?.refresh === refresh) {
      const { path, context } = this.menu;
      this.menu = null;
      if (this.current(context)) this.requestRefresh(path, cx);
    }
    const t = theme();
    return v_flex().id("files").size_full().min_h(0).rounded(10).overflow_hidden().bg(t.background).border_1().border_color(t.border).text_color(t.foreground).text_size(13)
      .child(h_flex().h(42).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border)
        .when(Boolean(this.file), el => el.child(div().id("files-back").w(20).cursor_pointer().text_color(t.muted).on_click((_e, cx) => { this.show(null); cx.notify(); }).child("←")))
        .child(div().font_semibold().child("Files"))
        .child(div().flex_1().min_w(0).truncate().text_right().text_size(12).text_color(t.dim).child(this.file ?? this.root?.split(/[\\/]/).pop() ?? ""))
        .when(Boolean(this.root), el => el.child(h_flex().id("files-refresh").size(24).flex_none().items_center().justify_center().rounded(6)
          .cursor_pointer().tooltip("Refresh Files").text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => this.requestRefresh("", cx))
          .child(svg("mods/files/refresh.svg").size(14))))
        .when(isMarkdown(this.file), el => el.child(div().id("files-md-mode").flex_none().px(8).py(2).rounded(6).border_1().border_color(t.border)
          .cursor_pointer().text_size(11.5).text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => { this.mdSource = !this.mdSource; cx.notify(); })
          .child(this.mdSource ? "Preview" : "Source"))))
      .when(!this.file, el => el.child(v_flex().id("files-tree").flex_1().min_h(0).overflow_y_scrollbar().p(6).children(this.rows("", 0, [], t))
        .on_mouse_down("right", () => {
          if (this.root) this.openMenu("", true);
        })
        .when(Boolean(this.error) || !this.entries.get("")?.length, el => el.child(div().p(8).text_size(12).text_color(t.dim).child(this.error || (this.loading ? "Loading files…" : this.root ? "No files" : "No folder"))))
        .when(this.limited, el => el.child(div().p(8).text_size(11).text_color(t.dim).child("File list limited to 500 entries per folder and 5,000 total")))))
      .when(Boolean(this.file), el => el.child(!this.code ? div().p(12).text_color(t.dim).child(this.fileError || "Loading file…")
        : isMarkdown(this.file) && !this.mdSource
          ? v_flex().id("files-md").flex_1().min_h(0).overflow_y_scrollbar().px(18).py(14).text_size(14)
              .child(TextView.markdown(`files-md-${this.file}`, this.text).selectable(true))
          : Editor.new(this.code).flex_1().min_h(0)));
  }
}
