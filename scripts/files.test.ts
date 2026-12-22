import { test, expect } from "bun:test";
import { readFile, mkdtemp, mkdir, writeFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const source = await readFile(new URL("../defaults/mods/files/main.js", import.meta.url), "utf8");
const directorySource = source.slice(source.indexOf("async function directory("), source.indexOf("\nexport default class"));
const loadDirectory = (exec: Function, platform: string, settings = {}) => new Function("exec", "window", "settings", `${directorySource}; return directory;`)(exec, () => ({ platform }), () => settings);
const directory = loadDirectory(
  async (command: string, args: string[]) => {
    // Hidden like the app's spawns: a visible console would give PowerShell UTF-8 and hide code page bugs.
    const p = Bun.spawn([command, ...args], { stdout: "pipe", stderr: "pipe", windowsHide: true });
    const [code, stdout, stderr] = await Promise.all([p.exited, new Response(p.stdout).text(), new Response(p.stderr).text()]);
    return { code, stdout, stderr };
  },
  process.platform === "win32" ? "windows" : process.platform,
);

test("Files previews guest files under / without constructing a UNC path", async () => {
  const reads: string[] = [];
  const Files = new Function("View", "readTextFile", `${source.replace(/^import .*;$/gm, "").replace("export default class", "class")}; return Files;`)(
    class {}, async (path: string) => { reads.push(path); return null; },
  );
  const files = new Files();
  files.root = "/";
  files.current = () => true;
  let pending: Promise<void> | undefined;
  files.show("etc/hosts", { spawn: (f: (cx: { notify(): void }) => Promise<void>) => { pending = f({ notify() {} }); } });
  await pending;
  expect(reads).toEqual(["/etc/hosts"]);
});

const browser = (exec: Function) => {
  const Files = new Function("View", "exec", "window", "key", source
    .slice(source.indexOf("const under"), source.indexOf("  show(path, cx)"))
    .replace("export default class Files", "class Files") +
    "}; return Files;")(class {}, exec, () => ({ platform: "linux" }), () => "test");
  const view = new Files();
  const tasks: Promise<void>[] = [];
  const cx = { spawn: (fn: Function) => tasks.push(Promise.resolve().then(() => fn(cx))), notify() {} };
  view.context = { key: "test", cwd: "/root" };
  view.entries = new Map();
  view.folders = new Set();
  view.queued = new Set();
  view.show = (file: string | null) => { view.file = file; };
  view.watch = () => {};
  return { view, cx, done: async () => { await Promise.all(tasks.splice(0)); } };
};

test("Files refreshes just the requested subtree and keeps its closed children lazy", async () => {
  const reads: string[] = [];
  const { view, cx, done } = browser(async (_command: string, args: string[]) => {
    const path = args.at(-1)!;
    reads.push(path);
    if (path.endsWith("/gone")) return { code: 3, stdout: "", stderr: "" };
    if (path.endsWith("/open")) return { code: 0, stdout: "f\0keep.txt\0", stderr: "" };
    return { code: 0, stdout: "d\0open\0d\0closed\0d\0gone\0", stderr: "" };
  });
  view.folders = new Set(["dir", "dir/open", "dir/gone", "other"]);
  view.file = "dir/open/keep.txt";
  const other = [{ name: "cached", dir: false }];
  view.entries.set("other", other);
  view.requestRefresh("dir", cx);
  await done();
  expect(reads).toEqual(["/root/dir", "/root/dir/open", "/root/dir/gone"]);
  expect(view.entries.get("other")).toBe(other);
  expect(view.entries.get("dir").map((entry: { name: string }) => entry.name)).toEqual(["closed", "open"]);
  expect(view.folders.has("dir/gone")).toBe(false);
  expect(view.file).toBe("dir/open/keep.txt");
  expect(view.error).toBeNull();
});

test("Files root refresh keeps expanded paths after a case-only rename and keeps unreadable folders cached", async () => {
  const reads: string[] = [];
  const { view, cx, done } = browser(async (command: string, args: string[]) => {
    if (command === "git") return { code: 1 };
    const path = args.at(-1)!;
    reads.push(path);
    if (path === "/root") return { code: 0, stdout: "d\0Renamed\0d\0denied\0", stderr: "" };
    if (path.endsWith("/denied")) return { code: 1, stdout: "", stderr: "permission denied" };
    return { code: 0, stdout: "f\0Readme.txt\0", stderr: "" };
  });
  view.folders = new Set(["renamed", "deleted", "denied"]);
  view.file = "renamed/readme.txt";
  view.entries.set("", [{ name: "renamed", dir: true }]);
  const denied = [{ name: "cached", dir: false }];
  view.entries.set("denied", denied);
  view.requestRefresh("", cx);
  await done();
  expect(reads.sort()).toEqual(["/root", "/root/Renamed", "/root/denied"]);
  expect([...view.folders].sort()).toEqual(["Renamed", "denied"]);
  expect(view.entries.get("denied")).toBe(denied);
  expect(view.file).toBe("Renamed/Readme.txt");
  expect(view.error).toContain("permission denied");
});

test("Files distinguishes missing directories and paths replaced by files from empty directories", async () => {
  const root = await mkdtemp(join(tmpdir(), "herdr-files-missing-"));
  try {
    const removed = join(root, "removed");
    await mkdir(removed);
    expect(await directory(removed, null)).toEqual([]);
    await rm(removed, { recursive: true });
    expect(await directory(removed, null)).toBeNull();
    await writeFile(removed, "file");
    expect(await directory(removed, null)).toBeNull();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Files refresh follows a directory link and detects when its target disappears", async () => {
  const root = await mkdtemp(join(tmpdir(), "herdr-files-refresh-link-"));
  try {
    const target = join(root, "target");
    const link = join(root, "link");
    await mkdir(target);
    await writeFile(join(target, "file.txt"), "file");
    await symlink(target, link, process.platform === "win32" ? "junction" : "dir");
    expect(await directory(root + "/link", null)).toEqual([{ name: "file.txt", dir: false }]);
    await rm(target, { recursive: true });
    expect(await directory(root + "/link", null)).toBeNull();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Files retries a remote Windows directory with PowerShell on that machine", async () => {
  const calls: { command: string; args: string[]; on: string }[] = [];
  const list = loadDirectory(async (command: string, args: string[], options: { on: string }) => {
    calls.push({ command, args, on: options.on });
    if (command === "sh") throw new Error("herdr.exec: cannot start sh: program not found");
    return { code: 0, stdout: '{"name":"中文.txt","dir":false}', stderr: "" };
  }, "linux");
  const path = "C:/O’Brien's $folder";
  expect(await list(path, "winvm")).toEqual([{ name: "中文.txt", dir: false }]);
  expect(calls.map(c => [c.command, c.on])).toEqual([["sh", "winvm"], ["powershell", "winvm"]]);
  expect(calls[0].args.at(-1)).toBe(path);
  expect(calls[1].args.at(-1)).toContain("'C:/O’’Brien''s $folder'");
  expect(calls[1].args.at(-1)).toContain("[Console]::OutputEncoding");
});

test("Files does not mask remote command failures with PowerShell", async () => {
  for (const failure of [new Error("connection lost"), new Error("cannot start sh: permission denied"), { code: 1, stdout: "", stderr: "folder denied" }]) {
    const calls: string[] = [];
    const list = loadDirectory(async (command: string) => {
      calls.push(command);
      if (failure instanceof Error) throw failure;
      return failure;
    }, "linux");
    await expect(list("/folder", "linuxvm")).rejects.toThrow(failure instanceof Error ? failure.message : failure.stderr);
    expect(calls).toEqual(["sh"]);
  }
});

test("Files keeps remote POSIX directory listings on sh", async () => {
  const calls: string[] = [];
  const list = loadDirectory(async (command: string) => {
    calls.push(command);
    return { code: 0, stdout: "d\0folder\0f\0file.txt\0", stderr: "" };
  }, "windows");
  expect(await list("/folder", "linuxvm")).toEqual([{ name: "folder", dir: true }, { name: "file.txt", dir: false }]);
  expect(calls).toEqual(["sh"]);
});

test("Files lists literal folder names, not shell expressions", async () => {
  const root = await mkdtemp(join(process.platform === "linux" ? "/var/tmp" : tmpdir(), "herdr-files-"));
  try {
    for (const name of ["Test Folder (ACME)", "O'Brien $folder; (ACME)", "O’Brien ‘quoted’ ‚low‛"]) {
      const folder = join(root, name);
      await mkdir(join(folder, "child"), { recursive: true });
      await writeFile(join(folder, "hello.txt"), "hello");
      const entries = await directory(folder, null);
      expect(entries.sort((a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name))).toEqual([
        { name: "child", dir: true }, { name: "hello.txt", dir: false },
      ]);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Files preserves Unicode names when listing and expanding folders", async () => {
  const root = await mkdtemp(join(tmpdir(), "herdr-files-unicode-"));
  try {
    const folder = "中文目录 O'Brien (测试)", file = "项目说明.txt", child = "子文件.txt";
    await mkdir(join(root, folder));
    await writeFile(join(root, file), "hello");
    await writeFile(join(root, folder, child), "hello");
    const entries = await directory(root, null);
    expect(entries).toHaveLength(2);
    expect(entries).toContainEqual({ name: folder, dir: true });
    expect(entries).toContainEqual({ name: file, dir: false });
    expect(await directory(join(root, folder), null)).toEqual([{ name: child, dir: false }]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Files follows directory links one level at a time", async () => {
  const root = await mkdtemp(join(tmpdir(), "herdr-files-links-"));
  try {
    // Windows lets only administrators and Developer Mode make symlinks; anyone can make junctions.
    const symlinks = process.platform !== "win32" || await symlink(root, join(root, "probe"), "dir").then(() => rm(join(root, "probe")).then(() => true), (e) => {
      if (e.code !== "EPERM") throw e;
      return false;
    });
    const linkFolder = (to: string, at: string) => symlink(symlinks ? to : join(root, to), at, symlinks ? "dir" : "junction");
    const target = join(root, "versions");
    await mkdir(target);
    for (let minor = 1; minor <= 9; minor++) {
      await mkdir(join(target, `0.${minor}.0`));
    }
    await writeFile(join(target, "0.9.0", "STORY.md"), "story preview");
    await mkdir(join(root, ".hidden"));
    await writeFile(join(root, "ordinary.txt"), "ordinary");
    await linkFolder("versions", join(root, ".kb"));
    if (process.platform === "win32") await symlink(target, join(root, "junction"), "junction");
    if (symlinks) await symlink(join(root, "ordinary.txt"), join(root, "file-link"), "file");
    if (symlinks) await symlink(join(root, "missing"), join(root, "dangling"), "dir");
    // A cycle must be listed without recursively walking it.
    await symlink(target, join(target, "loop"), symlinks ? "dir" : "junction");

    const entries = await directory(root, null);
    expect(entries).toHaveLength((process.platform === "win32" ? 7 : 6) - (symlinks ? 0 : 2));
    if (process.platform === "win32") expect(entries).toContainEqual({ name: "junction", dir: true });
    expect(entries).toContainEqual({ name: ".kb", dir: true });
    expect(entries).toContainEqual({ name: "versions", dir: true });
    expect(entries).toContainEqual({ name: ".hidden", dir: true });
    expect(entries).toContainEqual({ name: "ordinary.txt", dir: false });
    if (symlinks) {
      expect(entries).toContainEqual({ name: "file-link", dir: false });
      expect(entries).toContainEqual({ name: "dangling", dir: false });
    }
    const versions = await directory(join(root, ".kb"), null);
    expect(versions).toHaveLength(10);
    for (let minor = 1; minor <= 9; minor++) {
      expect(versions).toContainEqual({ name: `0.${minor}.0`, dir: true });
    }
    expect(versions).toContainEqual({ name: "loop", dir: true });
    expect(await directory(join(root, ".kb", "0.9.0"), null)).toEqual([{ name: "STORY.md", dir: false }]);
    expect(await readFile(join(root, ".kb", "0.9.0", "STORY.md"), "utf8")).toBe("story preview");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Files uses guest shell only for WSL or remote folders on Windows", async () => {
  for (const [platform, wsl, on, command] of [
    ["windows", null, null, "powershell"],
    ["windows", "Ubuntu", null, "sh"],
    ["windows", null, "remote", "sh"],
    ["linux", null, null, "sh"],
    ["macos", null, null, "sh"],
  ]) {
    const calls: [string, string[], unknown][] = [];
    const list = loadDirectory(
      async (name: string, args: string[], options: unknown) => {
        calls.push([name, args, options]);
        return { code: 0, stdout: name === "sh" ? "f\0note.txt\0" : '[{"name":"note.txt","dir":false}]', stderr: "" };
      }, platform as string, { wsl },
    );
    const path = "/home/O'Brien [literal]/中文";
    expect(await list(path, on)).toEqual([{ name: "note.txt", dir: false }]);
    expect(calls[0][0]).toBe(command);
    if (command === "sh") {
      expect(calls[0][1].at(-1)).toBe(path);
      expect(calls[0][2]).toEqual({ on });
    }
  }
});
