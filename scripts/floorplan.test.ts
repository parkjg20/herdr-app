import { test, expect } from "bun:test";
import { readFile } from "node:fs/promises";

const load = async (mod: string, cls: string) => (await readFile(new URL(`../defaults/mods/${mod}/main.js`, import.meta.url), "utf8"))
  .replace(/^import .*;\n/gm, "").replace(`export default class ${cls}`, `class ${cls}`);
const floorplanSource = await load("floorplan", "Floorplan");
const tabsSource = await load("tabs", "Tabs");

function element() {
  const node = { id: "", children: [] as any[] };
  const el: any = new Proxy(node, { get: (_, method) => {
    if (method === "node") return node;
    return (...args: any[]) => {
      if (method === "id") node.id = args[0];
      if (method === "on_click") (node as any).click = args[0];
      if (method === "child") node.children.push(args[0]?.node ?? args[0]);
      if (method === "children") node.children.push(...args[0].map((child: any) => child?.node ?? child));
      if (method === "when" && args[0]) args[1](el);
      return el;
    };
  } });
  return el;
}
const textOf = (node: any): string => typeof node === "string" ? node : (node?.children ?? []).map(textOf).join(" ");
const findNode = (node: any, id: string): any => {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) { const found = findNode(child, id); if (found) return found; }
  return null;
};

const graph = {
  project: { name: "shop", summary: "A shop." },
  nodes: [
    { id: "web", parent: null, label: "Web", kind: "ui" },
    { id: "web.cart", parent: "web", label: "Cart" },
    { id: "api", parent: null, label: "API", kind: "service" },
  ],
  files: [
    { p: "web/cart.ts", n: "web.cart", name: "Cart page" },
    { p: "web/home.ts", n: "web", name: "Home" },
    { p: "api/orders.py", n: "api", name: "Orders" },
  ],
};

test("the floorplan finds the map above the agent's folder and marks the files changed there", async () => {
  const reads: string[] = [], execs: string[][] = [];
  const Floorplan = new Function("View", "panes", "spaces", "focused", "props", "exec", "readTextFile", "theme", "div", "svg", "v_flex", "h_flex", `${floorplanSource}; return Floorplan;`)(
    class {},
    () => [{ pane: "p1", tab: "c1", terminal: "t1", cwd: "C:\\work\\shop\\web" }],
    () => [{ id: "s1", machine: null, tabs: [{ id: "c1" }] }],
    () => null,
    () => ({ terminal: "t1" }),
    async (_cmd: string, args: string[]) => {
      execs.push(args);
      if (args.includes("--show-prefix")) return { code: 0, stdout: "app/\n" };
      // git names paths from the repo's top; a path outside the map's folder is left out.
      return { code: 0, stdout: " M app/web/cart.ts\0?? app/notes.md\0 M other/x.ts\0" };
    },
    async (path: string) => { reads.push(path); return path === "C:/work/shop/floorplan/graph.json" ? JSON.stringify(graph) : null; },
    () => ({}), element, element, element, element,
  );
  const view = new Floorplan();
  const tasks: Promise<void>[] = [];
  const cx = { spawn: (fn: Function) => tasks.push(fn(cx)), notify() {}, timer: { every() {} } };
  view.init({}, cx);
  await Promise.all(tasks);
  expect(reads).toEqual(["C:/work/shop/web/floorplan/graph.json", "C:/work/shop/floorplan/graph.json"]);
  expect(execs.every((args) => args.includes("--no-optional-locks"))).toBe(true);
  expect(view.changed).toEqual({ "web/cart.ts": "M", "notes.md": "A" });

  const tree = view.render(cx).node;
  expect(textOf(findNode(tree, "fp-box-web"))).toContain("1 changed");
  expect(textOf(findNode(tree, "fp-box-api"))).not.toContain("changed");
  // Unopened, a part lists only its changed files.
  expect(findNode(tree, "fp-file-web/cart.ts")).not.toBeNull();
  expect(findNode(tree, "fp-file-web/home.ts")).toBeNull();
  expect(textOf(tree)).toContain("Changed, not on the map (1)");
  findNode(tree, "fp-node-web").click(null, cx);
  expect(findNode(view.render(cx).node, "fp-file-web/home.ts")).not.toBeNull();
});

test("without a floorplan the pane says how to get one and runs no git", async () => {
  const execs: unknown[] = [];
  const Floorplan = new Function("View", "panes", "spaces", "focused", "props", "exec", "readTextFile", "theme", "div", "svg", "v_flex", "h_flex", `${floorplanSource}; return Floorplan;`)(
    class {}, () => [{ pane: "p1", tab: "c1", terminal: "t1", cwd: "/home/me/a/b" }], () => [], () => null, () => ({ terminal: "t1" }),
    async (...args: unknown[]) => { execs.push(args); return { code: 0, stdout: "" }; }, async () => null,
    () => ({}), element, element, element, element,
  );
  const view = new Floorplan();
  const tasks: Promise<void>[] = [];
  const cx = { spawn: (fn: Function) => tasks.push(fn(cx)), notify() {}, timer: { every() {} } };
  view.init({}, cx);
  await Promise.all(tasks);
  expect(execs).toEqual([]);
  expect(textOf(view.render(cx).node)).toContain("No floorplan here");
});

test("the tab bar closes the tab's floorplan, else splits it beside the focused terminal", () => {
  let list: any[] = [];
  const runs: unknown[][] = [], overlays: any[] = [];
  const Tabs = new Function("View", "localStorage", "ScrollHandle", "spaces", "panes", "run", "openOverlay", "nextCommand", `${tabsSource}; return Tabs;`)(
    class {}, { getItem: () => null }, { new: () => ({}) },
    () => [{ active: true, tabs: [{ id: "c1", active: true }] }], () => list,
    (...args: unknown[]) => runs.push(args), (o: unknown) => overlays.push(o), () => new Promise(() => {}),
  );
  const tabs = new Tabs();
  tabs.init({}, { spawn: (fn: Function) => fn({ notify() {} }) });
  list = [
    { pane: "p1", tab: "c1", terminal: "t1", focused: false, program: { agent: true } },
    { pane: "p2", tab: "c1", terminal: "t2", focused: true, program: {} },
  ];
  tabs.floorplan("down");
  expect(runs).toEqual([["pane.split", { direction: "down", pane: "p2", mod: "floorplan", props: { terminal: "t2" } }]]);
  tabs.floorplan(null);
  expect(overlays[0].props).toEqual({ tab: "floorplan", target: { pane: "p2", terminal: "t2" } });
  list.push({ pane: "p3", tab: "c1", terminal: null, mod: "floorplan" });
  tabs.floorplan("right");
  expect(runs.at(-1)).toEqual(["pane.close", { pane: "p3" }]);
});
