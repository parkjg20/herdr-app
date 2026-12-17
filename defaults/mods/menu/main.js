// Context menus (Herdr's items). Opened as a popup with
// props { tab: "pane" | "tab" | "space" | "file" | "floorplan" | "global", target }.
// ↑/↓ move, Enter runs, Esc closes. An item is [label, command, args];
// a command "worktree" opens the worktree dialog instead.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { run, props, closeOverlay, openOverlay, theme, keys, terminals, spaces, panes, exec, notify, window, setShared } from "herdr";

// Where a space is now: its first terminal's live folder, else where it was made.
function place(s) {
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  return panes().find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder;
}

// A space's checkout: "main" (a repo's own), "linked" (a worktree), or null.
async function checkout(folder, on) {
  const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd: folder, on });
  const common = await exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: folder, on });
  if (top.code !== 0 || common.code !== 0) return null;
  return common.stdout.trim() === `${top.stdout.trim()}/.git` ? "main" : "linked";
}

// An address found in the right-clicked terminal's selection: a heading showing it,
// then what opens or copies it. The fourth field marks the group for its divider.
function linkItems(link) {
  const windows = window()?.platform === "windows";
  const group = (list) => [[link.text, "link.heading", link], ...list].map((it) => [...it, true]);
  if (link.kind === "url") return group([
    ["Open in browser", "link.browser", { url: link.url }],
    ["Copy address", "file.copy", { path: link.text }],
  ]);
  if (link.kind === "dir") return group([
    ["Open in VS Code", "file.vscode", { path: link.path }],
    ...(windows ? [["Open in File Explorer", "file.explorer", { path: link.path }]] : []),
    ["Copy path", "file.copy", { path: link.path }],
  ]);
  return group([
    ["Open file in VS Code", "file.vscode", { path: link.path }],
    ["Open file in Browser", "file.browser", { path: link.path }],
    ["Open file in " + (windows ? "Notepad" : "Text Editor"), "file.notepad", { path: link.path }],
    ["Copy path", "file.copy", { path: link.path }],
  ]);
}

function items(p, git) {
  p = p ?? {};
  const tg = p.target ?? {};
  switch (p.tab) {
    case "pane": {
      // A kept sub-agent can go back under its parent, still running.
      const all = terminals();
      const term = all.find((t) => t.address === tg.terminal);
      const parent = term?.parent && all.find((t) => t.address === term.parent);
      // Once they go to the program, Shift+right-click still opens this menu.
      const toProgram = term?.labels?.["herdr.right-click"] === "program";
      // A terminal shown outside a tab (a layout terminal block, a window) has
      // no pane to split, zoom or close: its pane is the block's id.
      const inTab = panes().some((pane) => pane.pane === tg.pane);
      return [
        ...(tg.links ?? []).flatMap(linkItems),
        ...(inTab
          ? [
              ["Rename", "pane.rename", { pane: tg.pane }],
              ["Split right", "pane.split", { direction: "right", pane: tg.pane }],
              ["Split down", "pane.split", { direction: "down", pane: tg.pane }],
              ["Zoom", "pane.zoom", { pane: tg.pane }],
            ]
          : []),
        ...(term
          ? [
              toProgram
                ? ["Use Herdr right-click menu", "terminal.right_click", { terminal: term.address, to: "menu" }]
                : ["Send right-clicks to pane", "terminal.right_click", { terminal: term.address, to: "program" }],
            ]
          : []),
        ...(parent ? [[`Send back to ${parent.name || parent.address}`, "terminal.park", { terminal: term.address }]] : []),
        ...(inTab ? [["Close pane", "pane.close", { pane: tg.pane }]] : []),
      ];
    }
    case "floorplan":
      // `pane` comes first so the hint isn't the split keys (shortcut() reads the first value).
      return ["right", "down"].map((direction) => [
        direction === "right" ? "Floorplan to the right" : "Floorplan below", "pane.split",
        { pane: tg.pane, direction, mod: "floorplan", props: { terminal: tg.terminal } },
      ]);
    case "tab":
      return [
        ["Rename", "tab.rename", { id: tg.id }],
        ["New tab", "tab.new", { space: tg.space }],
        ["Close", "tab.close", { id: tg.id }],
      ];
    case "file":
      return [
        ...(tg.dir && tg.refresh ? [["Refresh Directory", "file.refresh", { token: tg.refresh }]] : []),
        ...(!tg.on ? [["Open in VS Code", "file.vscode", { path: tg.path }]] : []),
        ...(!tg.on && tg.dir && window()?.platform === "windows" ? [["Open in File Explorer", "file.explorer", { path: tg.path }]] : []),
        ...(!tg.on && !tg.dir && window()?.platform === "windows" ? [["Open in default browser", "file.browser", { path: tg.path }]] : []),
        ["Copy path", "file.copy", { path: tg.path }],
      ];
    case "space":
      return [
        ["Rename", "space.rename", { id: tg.id }],
        ...(git ? [["New worktree", "worktree", { space: tg.id, action: "new" }], ["Open worktree", "worktree", { space: tg.id, action: "open" }]] : []),
        ...(git === "linked" ? [["Remove worktree", "worktree", { space: tg.id, action: "remove" }]] : []),
        ["Close", "space.close", { id: tg.id }],
      ];
    default:
      return [
        ["New space", "space.new", {}],
        ["Keybinds", "app.help", {}],
        ["Theme: graphite", "app.theme", { name: "graphite" }],
        ["Theme: ink", "app.theme", { name: "ink" }],
        ["Theme: moss", "app.theme", { name: "moss" }],
        ["Theme: atom one dark", "app.theme", { name: "atom-one-dark" }],
      ];
  }
}

async function openInVSCode(path) {
  const platform = window()?.platform;
  try {
    const result = platform === "macos"
      ? await exec("open", ["-a", "Visual Studio Code", path])
      : await exec(platform === "windows" ? "code.cmd" : "code", ["--", path]);
    if (result.code !== 0) throw new Error(result.stderr.trim() || `Exit code ${result.code}`);
  } catch (error) {
    notify({ title: "Could not open VS Code", body: String(error), level: "error" });
  }
}

async function openInExplorer(path) {
  try {
    // explorer.exe exits 1 even after opening the folder, so only a failed start counts.
    await exec("explorer.exe", [path.replace(/\//g, "\\")]);
  } catch (error) {
    notify({ title: "Could not open File Explorer", body: String(error), level: "error" });
  }
}

// The https handler's program, not the file's own association (a .md would open an editor).
async function defaultBrowser() {
  // Newer Windows 11 builds keep the choice in UserChoiceLatest and leave UserChoice stale.
  const key = "HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https";
  const progIdIn = async (sub) => (await exec("reg", ["query", `${key}\\${sub}`, "/v", "ProgId"])).stdout.match(/ProgId\s+REG_SZ\s+(\S+)/)?.[1];
  const progId = (await progIdIn("UserChoiceLatest\\ProgId")) ?? (await progIdIn("UserChoice"));
  if (!progId) throw new Error("No default browser is set");
  const open = await exec("reg", ["query", `HKCR\\${progId}\\shell\\open\\command`, "/ve"]);
  const line = open.stdout.match(/REG_SZ\s+(.+)/)?.[1]?.trim() ?? "";
  const exe = line.match(/^"([^"]+)"/)?.[1] ?? line.split(/\s+/)[0];
  if (!exe) throw new Error(`No open command for ${progId}`);
  return exe;
}

async function openInBrowser(path) {
  try {
    const platform = window()?.platform;
    if (platform === "windows") return await startWindowsFile(await defaultBrowser(), path);
    const result = platform === "macos"
      ? await exec("open", ["-a", "Safari", path])
      : await openLinuxBrowser(path);
    if (result.code !== 0) throw new Error(result.stderr.trim() || `Exit code ${result.code}`);
  } catch (error) {
    notify({ title: "Could not open the browser", body: String(error), level: "error" });
  }
}

async function openUrl(url) {
  try {
    const platform = window()?.platform;
    if (platform === "windows") return await startWindowsFile(await defaultBrowser(), url);
    const result = await exec(platform === "macos" ? "open" : "xdg-open", [url]);
    if (result.code !== 0) throw new Error(result.stderr.trim() || `Exit code ${result.code}`);
  } catch (error) {
    notify({ title: "Could not open the browser", body: String(error), level: "error" });
  }
}

async function openLinuxBrowser(path) {
  const browser = await exec("xdg-settings", ["get", "default-web-browser"]);
  const desktop = browser.stdout.trim();
  if (browser.code !== 0 || !desktop.endsWith(".desktop")) throw new Error("No default browser is set");
  const uri = "file://" + path.split("/").map(encodeURIComponent).join("/");
  return exec("gtk-launch", ["--", desktop, uri]);
}

async function startWindowsFile(program, path) {
  // Pass filenames as UTF-16 code units so PowerShell only sees data.
  const literal = value => {
    const units = Array.from({ length: value.length }, (_, i) => value.charCodeAt(i));
    return `[string]::new([char[]](${units.join(",")}))`;
  };
  const file = literal(path.replace(/\//g, "\\"));
  const result = await exec("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
    `Start-Process -ErrorAction Stop -FilePath (${literal(program)}) -ArgumentList ([char]34 + ${file} + [char]34)`]);
  if (result.code !== 0) throw new Error(result.stderr.trim() || `Exit code ${result.code}`);
}

async function openInNotepad(path) {
  const platform = window()?.platform;
  const editor = platform === "windows" ? "Notepad" : platform === "macos" ? "TextEdit" : "Text Editor";
  try {
    if (platform === "windows") return await startWindowsFile("notepad.exe", path);
    const result = platform === "macos"
      ? await exec("open", ["-a", editor, path])
      : await exec("gtk-launch", ["--", "org.gnome.TextEditor.desktop", path]);
    if (result.code !== 0) throw new Error(result.stderr.trim() || `Exit code ${result.code}`);
  } catch (error) {
    notify({ title: `Could not open ${editor}`, body: String(error), level: "error" });
  }
}

function menuIcon(command, args) {
  if (command === "file.refresh") return "mods/files/refresh.svg";
  if (command === "link.heading") return `mods/workspace-chrome/${{ url: "monitor", dir: "folder" }[args.kind] ?? "file-text"}.svg`;
  const name = command.endsWith(".close") ? "x" : command.endsWith(".rename") ? "square-pen" : command.endsWith(".new") ? "plus" : command === "worktree" ? "git-branch" : command === "app.help" ? "terminal" : command === "app.theme" ? "settings" : command === "pane.split" ? (args?.direction === "down" ? "panel-bottom" : "panel-right") : command === "pane.zoom" ? "square" : "terminal";
  return `mods/workspace-chrome/${name}.svg`;
}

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

// The next item from `at` that runs something (an address heading only shows it).
function step(list, at, by) {
  for (let i = 1; i <= list.length; i++) {
    const next = (at + by * i + list.length * i) % list.length;
    if (list[next][1] !== "link.heading") return next;
  }
  return 0;
}

// The key bound to a command, for the hint on the right.
function shortcut(name, args) {
  // `pane.split:right` binds pane.split with { direction: "right" }.
  const value = args && Object.values(args)[0];
  const k = keys().find((b) => b.section === "global" && (b.action === name || b.action === `${name}:${value}`));
  return formatShortcut(k?.keys, window()?.platform === "macos");
}

export default class Menu extends View {
  init(_props, cx) {
    this.at = step(items(props(), null), -1, 1);
    this.git = null;
    this.handle = cx.focus_handle();
    this.handle.focus();
    const p = props();
    const space = p?.tab === "space" && spaces().find((s) => s.id === p.target?.id);
    const folder = space && place(space);
    if (folder)
      cx.spawn(async (cx) => {
        this.git = await checkout(folder, space.machine).catch(() => null);
        cx.notify();
      });
  }

  choose(i, cx) {
    const it = items(props(), this.git)[i];
    if (!it || it[1] === "link.heading") return;
    const overlay = props()?.overlay;
    // A closed overlay's pending exec never settles, so open first and close after.
    if (it[1] === "link.browser") return void openUrl(it[2].url).finally(() => closeOverlay(overlay));
    const open = { "file.vscode": openInVSCode, "file.explorer": openInExplorer, "file.browser": openInBrowser, "file.notepad": openInNotepad }[it[1]];
    if (open) return void open(it[2].path).finally(() => closeOverlay(overlay));
    closeOverlay(overlay);
    if (it[1] === "worktree") openOverlay({ mod: "worktree", kind: "dialog", ...(it[2].action === "open" ? { width: 560, height: 480 } : { width: 440, height: 260 }), props: it[2] });
    else if (it[1] === "file.copy") cx.write_to_clipboard(it[2].path);
    else if (it[1] === "file.refresh") setShared("files.refresh", it[2].token);
    else run(it[1], it[2]);
  }

  render(cx) {
    const t = theme();
    const list = items(props(), this.git);
    return v_flex()
      .id("menu")
      .track_focus(this.handle)
      .w_full()
      .min_h(0)
      .p(5)
      .bg(t.popover)
      .text_size(12.8)
      .on_key_down((e, cx) => {
        if (e.key === "down") this.at = step(list, this.at, 1);
        else if (e.key === "up") this.at = step(list, this.at, -1);
        else if (e.key === "enter") this.choose(this.at, cx);
        else if (e.key === "escape") closeOverlay(props().overlay);
        else return;
        cx.notify();
      })
      .children(
        list.map((it, i) =>
          v_flex()
            .when(i > 0 && (it[1].endsWith(".close") || it[1] === "app.help" || it[1] === "link.heading" || (list[i - 1][3] && !it[3]) || (it[1] === "app.theme" && list[i - 1][1] !== "app.theme")), el => el.child(div().mx(7).my(4).h(1).bg(t.border)))
            .when(it[1] === "link.heading", (el) => el.child(h_flex()
              .h(24)
              .px(8)
              .gap(9)
              .items_center()
              .text_size(11.5)
              .text_color(t.muted)
              .child(svg(menuIcon(it[1], it[2])).size(14).flex_none().text_color(t.dim))
              .child(div().flex_1().min_w(0).truncate().child(it[0]))))
            .when(it[1] !== "link.heading", (el) => el.child(h_flex()
            .id(`mi-${i}`)
            .h(31)
            .px(8)
            .gap(9)
            .rounded(7)
            .items_center()
            .justify_between()
            .text_color(t.foreground)
            .when(i === this.at, (el) => el.bg(t.selected))
            .hover((s) => s.bg(t.hover))
            .on_click((_e, cx) => this.choose(i, cx))
            .child(svg(menuIcon(it[1], it[2])).size(14).flex_none().text_color(t.muted))
            .child(div().flex_1().child(it[0]))
            .child(div().text_size(11).text_color(t.dim).child(shortcut(it[1], it[2]))))),
        ),
      );
  }
}
