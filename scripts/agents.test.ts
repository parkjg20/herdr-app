import { test, expect } from "bun:test";
import { readFile } from "node:fs/promises";

const source = (await readFile(new URL("../defaults/mods/agents/main.js", import.meta.url), "utf8"))
  .replace(/^import .*;\n/gm, "").replace("export default class Agents", "class Agents");

function harness(pins: string[], globals: Record<string, unknown> = {}) {
  // As in `herdr-app check`: no `claude agents` polling unless a test asks for it.
  globals = { checking: () => true, ...globals };
  const data = new Map([["pins", JSON.stringify(pins)]]);
  const writes: unknown[] = [];
  const storage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => data.set(k, v), removeItem: (k: string) => data.delete(k) };
  const Agents = new Function("View", "localStorage", "props", "run", ...Object.keys(globals), `${source}; return Agents;`)(
    class {}, storage, () => ({}), (...args: unknown[]) => writes.push(args),
    ...Object.values(globals),
  );
  const agents = new Agents();
  agents.init({}, { timer: { every() {} } });
  return { agents, data, writes };
}

test("legacy pins migrate once listed, retaining offline pins until their labels arrive", () => {
  const { agents, data, writes } = harness(["t1", "offline/t2"]);
  agents.migratePins([]);
  expect(JSON.parse(data.get("pins")!)).toEqual(["t1", "offline/t2"]);
  const local = { address: "t1", state: "live", labels: {} };
  agents.migratePins([local]);
  agents.migratePins([local]);
  expect(writes).toEqual([["terminal.pin", { terminal: "t1", pinned: true }]]);
  expect(JSON.parse(data.get("pins")!)).toEqual(["t1", "offline/t2"]);
  agents.migratePins([{ ...local, labels: { "herdr.pinned": "1" } }]);
  expect(JSON.parse(data.get("pins")!)).toEqual(["offline/t2"]);
  const remote = { address: "offline/t2", state: "live", labels: {} };
  agents.migratePins([remote]);
  expect(writes).toHaveLength(2);
  agents.migratePins([{ ...remote, labels: { "herdr.pinned": "1" } }]);
  expect(data.has("pins")).toBe(false);
});

test("already shared pins need no write and pending writes survive restart", () => {
  expect(harness([]).data.has("pins")).toBe(false);
  const { agents, data, writes } = harness(["t1"]);
  agents.migratePins([{ address: "t1", state: "live", labels: { "herdr.pinned": "1" } }]);
  expect(writes).toHaveLength(0);
  expect(data.has("pins")).toBe(false);
  const retry = harness(["t2"]);
  retry.agents.migratePins([{ address: "t2", state: "live", labels: {} }]);
  expect(JSON.parse(retry.data.get("pins")!)).toEqual(["t2"]);
  const restarted = harness(JSON.parse(retry.data.get("pins")!));
  restarted.agents.migratePins([{ address: "t2", state: "live", labels: {} }]);
  expect(restarted.writes).toHaveLength(1);
});

test("an unnamed tab's row reads its terminal's title, not the tab number", () => {
  const title = new Function("View", "localStorage", "props", "run", `${source}; return title;`)(class {}, {}, () => ({}), () => {});
  const claude = { program: { name: "claude", key: "claude" }, title: "Herdr session names" };
  expect(title({ name: "3", named: false }, claude)).toBe("Herdr session names");
  expect(title({ name: "claude", named: true }, claude)).toBe("Herdr session names");
  expect(title({ name: "fix login", named: true }, claude)).toBe("fix login");
  expect(title({ name: "3", named: false }, { ...claude, title: "claude" })).toBe("3");
});

test("an empty OSC title published as the terminal address keeps the tab name", () => {
  const title = new Function("View", `${source}; return title;`)(class {});
  for (const address of ["t2", "remote/t2"]) {
    for (const identity of [{ terminal: address }, { address }]) {
      const lead = { ...identity, program: { name: "Claude Code", key: "claude" }, title: address };
      expect(title({ name: "2", named: false }, lead)).toBe("2");
      expect(title({ name: "Claude Code", named: true }, lead)).toBe("Claude Code");
      expect(title({ name: "fix login", named: true }, lead)).toBe("fix login");
      expect(title({ name: "2", named: false }, { ...lead, title: "renamed-task" })).toBe("renamed-task");
    }
  }
});

test("a title that is a folder never replaces the tab's name", () => {
  const title = new Function("View", "localStorage", "props", "run", `${source}; return title;`)(class {}, {}, () => ({}), () => {});
  const claude = { program: { name: "claude", key: "claude" }, title: "Herdr session names" };
  expect(title({ name: "3", named: false }, { ...claude, title: "~/src/api" })).toBe("3");
  expect(title({ name: "3", named: false }, { ...claude, title: "/tmp" })).toBe("3");
  expect(title({ name: "3", named: false }, { ...claude, title: "\u2733 ~/src/api" })).toBe("3");
  expect(title({ name: "3", named: false }, { ...claude, title: "C:\\src\\api" })).toBe("3");
  expect(title({ name: "3", named: false }, { ...claude, title: "\u2733 Herdr session names" })).toBe("Herdr session names");
});

test("tab labels prefer the first agent, then focused terminal, then first terminal", () => {
  const leadPanes = new Function("View", `${source}; return leadPanes;`)(class {});
  const pane = (tab: string, terminal: string, agent = false, focused = false) => ({ tab, terminal, program: { agent }, focused });
  const all = [
    { tab: "agent", focused: true }, // A mod pane has no terminal.
    pane("agent", "shell", false, true), pane("agent", "first-agent", true), pane("agent", "second-agent", true, true),
    pane("focused", "first-shell"), pane("focused", "focused-shell", false, true),
    pane("first", "first"), pane("first", "second"),
  ];
  const leads = leadPanes(all);
  expect([...leads].map(([tab, p]: any) => [tab, p.terminal])).toEqual([
    ["agent", "first-agent"], ["focused", "focused-shell"], ["first", "first"],
  ]);
});

// Lightweight element descriptions: execute conditional builders and retain text,
// without running input callbacks or pretending to exercise native GPUI layout.
function element() {
  const node = { id: "", children: [] as any[] };
  const el: any = new Proxy(node, { get: (_, method) => {
    if (method === "node") return node;
    return (...args: any[]) => {
      if (method === "id") node.id = args[0];
      if (method === "on_click") (node as any).click = args[0];
      if (method === "on_mouse_down") (node as any)[`down_${args[0]}`] = args[1];
      if (method === "bg") (node as any).bg = args[0];
      if (method === "font_semibold") (node as any).bold = true;
      if (method === "child") node.children.push(args[0]?.node ?? args[0]);
      if (method === "children") node.children.push(...args[0].map((child: any) => child?.node ?? child));
      if (method === "when" && args[0]) args[1](el);
      return el;
    };
  } });
  return el;
}
function textOf(node: any): string {
  return typeof node === "string" ? node : (node?.children ?? []).map(textOf).join(" ");
}

test("a failed agent check keeps cached launchable agents and shows an error instead of missing agents", async () => {
  const menuSource = (await readFile(new URL("../defaults/mods/new-menu/main.js", import.meta.url), "utf8"))
    .replace(/^import .*;\n/gm, "").replace("export default class NewMenu", "class NewMenu");
  const cached = [
    { key: "claude", name: "Claude Code", run: ["claude"], installed: true },
    { key: "codex", name: "Codex", run: ["codex"], installed: false },
  ];
  for (const agents of [[], cached]) {
    const writes: unknown[] = [];
    const globals = {
      View: class {}, spaces: () => [], shared: () => ({ "": agents }), setShared: (...args: unknown[]) => writes.push(args),
      knownAgents: async () => { throw Error("shell failed"); },
      theme: () => ({}), props: () => ({}), keys: () => [], window: () => ({ platform: "macos" }), panes: () => [],
      div: element, svg: element, image: element, h_flex: element, v_flex: element,
    };
    const NewMenu = new Function(...Object.keys(globals), `${menuSource}; return NewMenu;`)(...Object.values(globals));
    const menu = new NewMenu();
    let task: Promise<void>;
    menu.init({}, { focus_handle: () => ({ focus() {} }), spawn: (run: (cx: unknown) => Promise<void>) => { task = run({ notify() {} }); } });
    await task!;
    const text = textOf(menu.render().node);
    expect(text).toContain("Could not check installed agents");
    expect(text).not.toContain("not installed");
    expect(text).not.toContain("Codex");
    if (agents.length) expect(text).toContain("Claude Code");
    expect(writes).toEqual([]);
  }
});

for (const sort of ["priority", "grouped"]) test(`${sort} render reads panes once and refreshes labels on the next render`, () => {
  const list = Array.from({ length: 64 }, (_, i) => ({
    address: `t${i}`, pane: `p${i}`, tab: `tab${i}`, space: "s1", space_name: "Project",
    program: { name: "Claude", key: "claude", agent: true }, title: "Fallback", status: "idle", seq: i,
  }));
  const snapshot = list.map((a, i) => ({ tab: a.tab, terminal: a.address, program: a.program, title: `Task ${i}` }));
  let reads = 0;
  const orders: string[][] = [];
  const { agents } = harness([], {
    agents: () => list, terminals: () => list.map(a => ({ ...a, state: "live" })),
    panes: () => { reads++; return structuredClone(snapshot); }, focused: () => null,
    spaces: () => [{ tabs: list.map(a => ({ id: a.tab, name: "Claude", named: true })) }],
    layout: () => ({ id: "sidebar", size: { px: 268 } }), shared: () => sort,
    theme: () => ({}), setAgentOrder: (order: string[]) => orders.push(order),
    div: element, v_flex: element, h_flex: element, svg: element, image: element,
  });
  const first = textOf(agents.render({}).node);
  expect(reads).toBe(1);
  for (let i = 0; i < list.length; i++) expect(first).toContain(`Task ${i}`);
  expect(orders[0]).toHaveLength(list.length);
  snapshot[63].title = "Updated task";
  const second = textOf(agents.render({}).node);
  expect(reads).toBe(2);
  expect(second).toContain("Updated task");
  expect(second).not.toContain("Task 63");
  expect(orders[1]).toEqual(orders[0]);
});

for (const sort of ["priority", "grouped"]) for (const named of [false, true]) test(`${sort}: agents sharing a ${named ? "named" : "numbered"} tab keep their own titles`, () => {
  const program = { name: "Claude", key: "claude", agent: true };
  let list = ["Alpha task", "Beta task", "Solo task"].map((title, i) => ({
    address: `t${i}`, pane: `p${i}`, tab: i < 2 ? "shared" : "solo", space: "s1", space_name: "Project",
    program, title, status: "idle", seq: i,
  }));
  const { agents } = harness([], {
    agents: () => list, terminals: () => list.map(a => ({ ...a, state: "live" })),
    panes: () => list.map(a => ({ ...a, terminal: a.address })), focused: () => null,
    spaces: () => [{ tabs: [{ id: "shared", name: named ? "Named tab" : "1", named }, { id: "solo", name: "Solo tab", named: true }] }],
    layout: () => ({ id: "sidebar", size: { px: 268 } }), shared: () => sort,
    theme: () => ({}), setAgentOrder() {},
    div: element, v_flex: element, h_flex: element, svg: element, image: element,
  });
  const rows = () => {
    const result = new Map<string, string>();
    const walk = (node: any) => {
      if (node?.id?.startsWith("ag-t")) result.set(node.id, textOf(node));
      (node?.children ?? []).forEach(walk);
    };
    walk(agents.render({}).node);
    return result;
  };
  const shared = rows();
  expect(shared.get("ag-t0")).toContain("Alpha task");
  expect(shared.get("ag-t1")).toContain("Beta task");
  expect(shared.get("ag-t1")).not.toContain("Alpha task");
  expect(shared.get("ag-t0")).not.toContain("Named tab");
  expect(shared.get("ag-t2")).toContain("Solo tab");
  expect(shared.get("ag-t2")).not.toContain("Solo task");
  list = list.filter(a => a.address !== "t1");
  expect(rows().get("ag-t0")).toContain(named ? "Named tab" : "Alpha task");
});

test("priority: spaces come first in sidebar order, each with its own Pinned and urgency sections, rows show only the tab in bold", () => {
  const program = { name: "Claude", key: "claude", agent: true };
  const agent = (address: string, space: string, status: string, pinned = false) => ({
    address, pane: `p-${address}`, tab: `tab-${address}`, space, space_name: space === "s1" ? "Alpha" : "Beta",
    program, title: address, status, seq: 0, pinned,
  });
  const list = [agent("t1", "s1", "working"), agent("t2", "s1", "idle", true), agent("t3", "s2", "idle")];
  const orders: string[][] = [];
  const { agents } = harness([], {
    agents: () => list, terminals: () => list.map(a => ({ ...a, state: "live", labels: {} })),
    panes: () => list.map(a => ({ ...a, terminal: a.address })), focused: () => null,
    spaces: () => [{ id: "s2", tabs: [{ id: "tab-t3", name: "Gamma tab", named: true }] },
      { id: "s1", tabs: [{ id: "tab-t1", name: "Alpha tab", named: true }, { id: "tab-t2", name: "Pinned tab", named: true }] }],
    layout: () => ({ id: "sidebar", size: { px: 268 } }), shared: () => "priority",
    theme: () => ({}), setAgentOrder: (order: string[]) => orders.push(order),
    div: element, v_flex: element, h_flex: element, svg: element, image: element,
  });
  const ids: string[] = [], rows = new Map<string, any>();
  const walk = (node: any) => {
    if (/^(sp-|ag-t)/.test(node?.id ?? "")) { ids.push(node.id); rows.set(node.id, node); }
    (node?.children ?? []).forEach(walk);
  };
  walk(agents.render({}).node);
  expect(ids).toEqual(["sp-s2", "sp-s2-sec-1", "ag-t3", "sp-s1", "sp-s1-pinned", "ag-t2", "sp-s1-sec-2", "ag-t1"]);
  expect(textOf(rows.get("sp-s1"))).toContain("Alpha");
  expect(textOf(rows.get("sp-s1-pinned"))).toContain("Pinned");
  expect(textOf(rows.get("sp-s1-sec-2"))).toContain("Working");
  expect(textOf(rows.get("ag-t1"))).toContain("Alpha tab");
  expect(textOf(rows.get("ag-t2"))).not.toContain("Alpha");
  const name = (id: string) => { let found: any = null; const find = (n: any) => { if (!found && n?.children?.includes("Pinned tab")) found = n; (n?.children ?? []).forEach(find); }; find(rows.get(id)); return found; };
  expect(name("ag-t2").bold).toBe(true);
  expect(orders.at(-1)).toEqual(["t3", "t2", "t1"]);
});

// A kept sub-agent: started by t1 (`hc run`), then given a pane (`terminal.keep`).
function keptRender(sort: string, { width = 268, kept = [{ address: "t3", parent: "t1" }], paneless = [] as { address: string; parent: string }[], pinned = [] as string[], statuses = {} as Record<string, string>, others = [] as string[] } = {}) {
  const program = { name: "Claude", key: "claude", agent: true };
  const status = (address: string) => statuses[address] ?? "working";
  const row = (address: string, seq: number) => ({ address, pane: `p-${address}`, tab: "tab1", space: "s1", space_name: "Project", program, title: `Task ${address}`, status: status(address), seq, pinned: pinned.includes(address) });
  const list = [row("t1", 1), ...kept.map((k, i) => row(k.address, i + 2)), ...others.map((a, i) => row(a, i + 10))];
  const live = (address: string, parent: string | null) => ({ address, parent, state: "live", status: status(address), program, labels: {} });
  const orders: string[][] = [];
  const { agents, writes } = harness([], {
    agents: () => list,
    terminals: () => [live("t1", null), ...others.map(a => live(a, null)), ...paneless.map(k => live(k.address, k.parent)), ...kept.map(k => live(k.address, k.parent))],
    panes: () => list.map(a => ({ tab: a.tab, terminal: a.address, program, title: a.title })), focused: () => null,
    spaces: () => [{ tabs: [{ id: "tab1", name: "Project", named: true }] }],
    layout: () => ({ id: "sidebar", size: { px: width } }), shared: () => sort,
    theme: () => ({}), setAgentOrder: (order: string[]) => orders.push(order),
    div: element, v_flex: element, h_flex: element, svg: element, image: element,
  });
  const ids: string[] = [];
  const clicks = new Map<string, () => void>();
  const texts = new Map<string, string>();
  const walk = (node: any) => {
    if (node?.id) { ids.push(node.id); texts.set(node.id, textOf(node)); if (node.click) clicks.set(node.id, node.click); }
    (node?.children ?? []).forEach(walk);
  };
  walk(agents.render({}).node);
  return { ids, clicks, writes, texts, order: orders[orders.length - 1] };
}

for (const sort of ["priority", "grouped"]) test(`${sort}: a kept sub-agent shows once, under its parent, and its row focuses its pane`, () => {
  const { ids, clicks, writes, texts, order } = keptRender(sort);
  expect(texts.get("ag-t1")).toContain("Project");
  expect(texts.get("ag-t1")).not.toContain("t1");
  expect(texts.get("sub-t3")).toContain("Claude");
  expect(texts.get("sub-t3")).not.toContain("Project");
  expect(ids).toContain("ag-t1");
  expect(ids).toContain("sub-t3");
  expect(ids).not.toContain("ag-t3");
  expect(order).toEqual(["t1"]);
  clicks.get("sub-t3")!();
  expect(writes).toContainEqual(["pane.focus", { terminal: "t3" }]);
});

for (const sort of ["priority", "grouped"]) test(`${sort}: a kept sub-agent under a pane-less one shows once in the tree`, () => {
  const { ids } = keptRender(sort, { paneless: [{ address: "t3", parent: "t1" }], kept: [{ address: "t4", parent: "t3" }] });
  expect(ids).toContain("sub-t3");
  expect(ids).toContain("sub-t4");
  expect(ids).not.toContain("ag-t4");
});

for (const sort of ["priority", "grouped"]) test(`${sort}: a kept sub-agent keeps its own row where no tree shows it`, () => {
  expect(keptRender(sort, { width: 44 }).ids).toContain("ag-t3"); // the rail draws no trees
  const pinned = keptRender(sort, { pinned: ["t3"] });
  expect(pinned.ids).toContain("ag-t3");
  expect(pinned.texts.get("ag-t1")).toContain("Task t1");
  expect(pinned.texts.get("ag-t3")).toContain("Task t3");
  expect(keptRender(sort, { kept: [{ address: "t3", parent: "t9" }] }).ids).toContain("ag-t3"); // its parent ended
});

test("a kept sub-agent's done doesn't pull its working parent above other working agents", () => {
  const { order, texts } = keptRender("priority", { statuses: { t3: "done" }, others: ["t5"] });
  expect(order).toEqual(["t5", "t1"]);
  expect(texts.get("sub-t3")).toBeDefined();
});

test("a kept sub-agent keeps its own done status; a pane-less one stays idle", () => {
  const kidStatus = new Function("View", `${source}; return kidStatus;`)(class {});
  const listed = new Map([["t3", "done"]]);
  expect(kidStatus({ t: { address: "t3", status: "done" } }, listed)).toBe("done");
  expect(kidStatus({ t: { address: "t4", status: "done" } }, listed)).toBe("idle");
  expect(kidStatus({ t: { address: "t4", status: "error" } }, listed)).toBe("blocked");
  expect(kidStatus({ t: { address: "t4", status: "working" } }, listed)).toBe("working");
});

for (const width of [268, 44]) test(`the focused agent's row is marked as selected ${width < 160 ? "in the rail" : "in the wide list"}`, () => {
  const program = { name: "Claude", key: "claude", agent: true };
  const list = ["t1", "t2"].map((address, i) => ({
    address, pane: `p-${address}`, tab: address, space: "s1", space_name: "Project",
    program, title: address, status: "idle", seq: i, focused: address === "t2",
  }));
  const { agents } = harness([], {
    agents: () => list, terminals: () => list.map(a => ({ ...a, state: "live", labels: {} })),
    panes: () => list.map(a => ({ ...a, terminal: a.address })), focused: () => ({ agent: "t2" }),
    spaces: () => [{ tabs: list.map(a => ({ id: a.tab, name: a.address, named: true })) }],
    layout: () => ({ id: "sidebar", size: { px: width } }), shared: () => "grouped",
    theme: () => ({ selected: "selected", hover: "hover" }), setAgentOrder() {},
    div: element, v_flex: element, h_flex: element, svg: element, image: element,
  });
  const fills = new Map<string, unknown>();
  const walk = (node: any) => {
    if (node?.id?.startsWith("ag-t")) fills.set(node.id, node.bg);
    (node?.children ?? []).forEach(walk);
  };
  walk(agents.render({}).node);
  expect([...fills]).toEqual([["ag-t1", undefined], ["ag-t2", "selected"]]);
});

function findNode(node: any, id: string): any {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) { const found = findNode(child, id); if (found) return found; }
  return null;
}
const cx = { stop_propagation() {}, notify() {} };

test("right-clicking an agent row opens its menu, and Rename there edits that row's summary", () => {
  const program = { name: "Claude", key: "claude", agent: true };
  const a = { address: "t1", pane: "p-t1", tab: "t1", space: "s1", space_name: "Project", program, title: "t1", status: "idle", seq: 0, focused: false, pinned: true };
  const overlays: any[] = [], store: Record<string, unknown> = { "agents.sort": "grouped" };
  // Like gpui-kit, input state refuses to be made during render; timers run later.
  let rendering = false;
  const timers: ((cx: unknown) => void)[] = [];
  const render = () => {
    rendering = true;
    try { return agents.render({ timer: { after: (_ms: number, f: (cx: unknown) => void) => timers.push(f) } }).node; }
    finally { rendering = false; }
  };
  const { agents } = harness([], {
    agents: () => [a], terminals: () => [{ ...a, state: "live", labels: {} }],
    panes: () => [{ ...a, terminal: a.address }], focused: () => ({}),
    spaces: () => [{ tabs: [{ id: "t1", name: "fix login", named: true }] }],
    layout: () => ({ id: "sidebar", size: { px: 268 } }), shared: (k: string) => store[k], setShared: (k: string, v: unknown) => { store[k] = v; },
    openOverlay: (o: unknown) => overlays.push(o), theme: () => ({}), setAgentOrder() {},
    InputState: { new: (o: any) => {
      if (rendering) throw new TypeError("InputState.new(...) cannot run during render");
      return { value: () => o.value, set_selected_range() {}, on() {}, focus() {} };
    } }, Input: { new: element },
    div: element, v_flex: element, h_flex: element, svg: element, image: element,
  });
  findNode(render(), "ag-t1").down_right(null, cx);
  expect(overlays).toHaveLength(1);
  expect(overlays[0].mod).toBe("agents");
  const menu = overlays[0].props.agentMenu;
  expect([menu.terminal, menu.pinned]).toEqual(["t1", true]);
  // The popup's Rename answers through shared state with the token it was given.
  store["agents.rename"] = menu.token;
  render();
  expect(timers).toHaveLength(1);
  timers[0](cx);
  expect(findNode(render(), "input-summary/t1")).not.toBeNull();
});

test("an agent's menu pins, and deletes only after a confirm that kills its terminal", () => {
  const runs: unknown[][] = [], overlays: any[] = [], closed: unknown[] = [];
  const menu = (agentMenu: object) => {
    const Agents = new Function("View", "localStorage", "props", "run", "openOverlay", "closeOverlay", "setShared", "theme", "div", "v_flex", "h_flex", "svg", `${source}; return Agents;`)(
      class {}, {}, () => ({ agentMenu, overlay: "o1" }), (...args: unknown[]) => runs.push(args), (o: unknown) => overlays.push(o), (id: unknown) => closed.push(id),
      () => {}, () => ({ ansi1: "red" }), element, element, element, element);
    const view = new Agents();
    view.init({}, {});
    return view.render({}).node;
  };
  const tree = menu({ token: "x", terminal: "t1", pinned: false });
  expect(textOf(findNode(tree, "agent-menu-delete"))).toContain("Delete");
  findNode(tree, "agent-menu-pin").click();
  expect(runs).toEqual([["terminal.pin", { terminal: "t1", pinned: true }]]);
  findNode(tree, "agent-menu-delete").click();
  expect(runs).toHaveLength(1);
  expect(overlays[0].mod).toBe("confirm");
  expect(overlays[0].props.command).toEqual({ name: "terminal.kill", args: { terminal: "t1" } });
  expect(closed).toEqual(["o1", "o1"]);
});

test("an in-process sub-agent's menu offers only Rename", () => {
  const Agents = new Function("View", "localStorage", "props", "theme", "div", "v_flex", "h_flex", "svg", `${source}; return Agents;`)(
    class {}, {}, () => ({ agentMenu: { token: "x", terminal: null } }), () => ({}), element, element, element, element);
  const view = new Agents();
  view.init({}, {});
  const tree = view.render({}).node;
  expect(findNode(tree, "agent-menu-rename")).not.toBeNull();
  expect(findNode(tree, "agent-menu-pin")).toBeNull();
  expect(findNode(tree, "agent-menu-delete")).toBeNull();
});

test("a title that opens with a bracket keeps it; each agent's own prefix still goes", () => {
  const title = new Function("View", "localStorage", "props", "run", `${source}; return title;`)(class {}, {}, () => ({}), () => {});
  const clean = new Function("View", "localStorage", "props", "run", `${source}; return clean;`)(class {}, {}, () => ({}), () => {});
  const claude = { program: { name: "claude", key: "claude" }, title: "" };
  // The reported bug: a Claude Code session renamed "[herdr] config" showed as "herdr] config".
  expect(title({ name: "3", named: false }, { ...claude, title: "[herdr] config" })).toBe("[herdr] config");
  // Titles as each agent writes them (from its source).
  const titles: [string, string][] = [
    ["[herdr] config", "[herdr] config"], // Claude Code: the session name
    ["⠋ [herdr] config | herdr-app", "[herdr] config | herdr-app"], // Codex working
    ["[ ! ] Action Required | [herdr] config | herdr-app", "Action Required | [herdr] config | herdr-app"], // Codex needs you
    ["[ . ] Action Required | [herdr] config | herdr-app", "Action Required | [herdr] config | herdr-app"], // ... its other blink phase
    ["● [ ! ] Action Required | herdr-app", "Action Required | herdr-app"], // ... with the microphone on
    ["✦  [herdr] config (herdr-app)", "[herdr] config (herdr-app)"], // Gemini working
    ["◇  Ready (herdr-app)", "Ready (herdr-app)"], // Gemini idle
    ["OC | [herdr] config", "OC | [herdr] config"], // OpenCode
    ["π - [herdr] config - herdr-app", "π - [herdr] config - herdr-app"], // Pi
    ["⠋ - Thinking - [herdr] config - grok", "Thinking - [herdr] config - grok"], // Grok: the spinner's " - " goes too
  ];
  for (const [raw, shown] of titles) expect(clean(raw)).toBe(shown);
});

test("a title's leading emoji stays, a status glyph before it goes", () => {
  const title = new Function("View", "localStorage", "props", "run", `${source}; return title;`)(class {}, {}, () => ({}), () => {});
  const row = (t: string) => title({ name: "3", named: false }, { program: { name: "claude", key: "claude" }, title: t });
  for (const e of ["🔴", "🟦", "✅", "❌", "⭐", "🚀", "🧠", "⚪", "🇰🇷", "👍🏽", "👨\u200d💻", "❤️", "⚙️", "#️⃣", "✋🏽"]) expect(row(`${e} login`)).toBe(`${e} login`);
  expect(row("\u2733 🟢 login")).toBe("🟢 login");
  expect(row("[ ! ] 🔴 login")).toBe("🔴 login");
  expect(row("\u25cf [ ! ] 🔴 login")).toBe("🔴 login");
  expect(row("\u2733 login")).toBe("login");
  expect(row("\u280b - Thinking")).toBe("Thinking");
  expect(row("✋  Action Required (proj)")).toBe("Action Required (proj)");
  expect(row("⏳  ❤️ deploy")).toBe("❤️ deploy");
  // A folder is still a folder behind its emoji.
  expect(row("🔴 ~/proj")).toBe("3");
  // An emoji is a name a person chose: alone, or beside the program's name, it is the row's name.
  expect(row("🔴")).toBe("🔴");
  expect(row("🔴 claude")).toBe("🔴 claude");
});

test("a Claude background session counts as working or blocked, otherwise idle", () => {
  const kidStatus = new Function("View", `${source}; return kidStatus;`)(class {});
  const listed = new Map();
  expect(kidStatus({ bg: { state: "working" } }, listed)).toBe("working");
  expect(kidStatus({ bg: { state: "blocked" } }, listed)).toBe("blocked");
  expect(kidStatus({ bg: { state: "done" } }, listed)).toBe("idle");
  expect(kidStatus({ bg: {} }, listed)).toBe("idle");
});

// Two Claude agents in C:\work, one in C:\work\api; `claude agents --json` sessions.
function bgWorld(logs: Record<string, string> = {}) {
  const program = { name: "Claude", key: "claude", agent: true };
  const list = [["t1", "C:\\work"], ["t2", "C:\\Work"], ["t3", "C:\\work\\api"]].map(([address, cwd], i) => ({
    address, pane: `p-${address}`, tab: address, space: "s1", space_name: "Project", app: "claude-code",
    program, title: address, status: "idle", seq: i, focused: false, pinned: false, cwd, pid: 100 + i,
  }));
  const sessions = [
    ...list.map((a) => ({ kind: "interactive", pid: a.pid, sessionId: `sess-${a.address}`, cwd: a.cwd })),
    { kind: "background", id: "aaaa1111", sessionId: "aaaa1111-x", cwd: "C:\\work\\api\\worktrees\\one", name: "API job", state: "blocked" },
    { kind: "background", id: "bbbb2222", sessionId: "bbbb2222-x", cwd: "C:\\work\\worktrees\\two", name: "Two", state: "working" },
    { kind: "background", id: "cccc3333", sessionId: "cccc3333-x", cwd: "D:\\elsewhere", name: "Nowhere", state: "working" },
  ];
  const reads: string[] = [], hcCalls: string[][] = [], overlays: any[] = [], runs: unknown[][] = [];
  const globals = {
    agents: () => list, terminals: () => list.map((a) => ({ ...a, state: "live", labels: {}, foreground: { pid: a.pid } })),
    panes: () => list.map((a) => ({ pane: a.pane, terminal: a.address, cwd: a.cwd, tab: a.tab })),
    focused: () => ({}), spaces: () => [{ id: "s1", tabs: list.map((a) => ({ id: a.tab, name: a.address, named: true })) }],
    layout: () => ({ id: "sidebar", size: { px: 268 } }), shared: () => "grouped", theme: () => ({}), setAgentOrder() {},
    window: () => ({ platform: "windows" }), home: () => "C:/Users/me",
    // `claude agents --json`, and findstr over a conversation (exit 0: found, 1: not).
    exec: async (cmd: string, args: string[]) => {
      if (cmd === "claude") return { code: 0, stdout: JSON.stringify(sessions), stderr: "" };
      const [, needle, file] = args;
      expect(file).not.toContain("/"); // findstr reads it as an option
      const path = file.replace(/\\/g, "/");
      reads.push(path);
      return { code: logs[path]?.includes(needle.replace(/^\/C:/, "")) ? 0 : 1, stdout: "", stderr: "" };
    },
    hc: async (args: string[]) => { hcCalls.push(args); return { code: 0, stdout: '{"address":"t9","state":"live"}', stderr: "" }; },
    openOverlay: (o: unknown) => overlays.push(o), notify() {}, run: (...args: unknown[]) => runs.push(args),
    div: element, v_flex: element, h_flex: element, svg: element, image: element,
  };
  return { globals, sessions, reads, hcCalls, overlays, runs };
}
const flush = () => new Promise((r) => setTimeout(r, 0));
function spawner() {
  const tasks: Promise<unknown>[] = [];
  return { tasks, cx: { notify() {}, stop_propagation() {}, spawn: (f: (cx: unknown) => Promise<unknown>) => { tasks.push(f({ notify() {} })); } } };
}

test("background sessions sit under the Claude agent whose conversation started them, while it lasts", async () => {
  const logs: Record<string, string> = {
    "C:/Users/me/.claude/projects/C--Work/sess-t2.jsonl": '{"stdout":"backgrounded · bbbb2222 · Two\\n  claude attach bbbb2222    open in this terminal"}',
    "C:/Users/me/.claude/projects/C--work-api/sess-t3.jsonl": "  claude attach aaaa1111    open in this terminal",
  };
  const { globals, sessions, reads } = bgWorld(logs);
  const { agents } = harness([], globals);
  const { tasks, cx } = spawner();
  const poll = async () => { agents.pollBg(cx); await Promise.all(tasks); };
  await poll();
  expect(agents.bgKids.get("t3").map((s: any) => s.id)).toEqual(["aaaa1111"]);
  expect(agents.bgKids.get("t2").map((s: any) => s.id)).toEqual(["bbbb2222"]);
  expect(agents.bgKids.has("t1")).toBe(false);
  expect([...agents.bgKids.values()].flat().some((s: any) => s.id === "cccc3333")).toBe(false); // under no agent's folder
  // Linked once: the next poll searches nothing.
  const searched = reads.length;
  await poll();
  expect(reads).toHaveLength(searched);
  // After /clear the terminal holds another conversation, which started nothing.
  sessions.find((s) => s.sessionId === "sess-t2")!.sessionId = "sess-new";
  await poll();
  expect(agents.bgKids.has("t2")).toBe(false);
  expect(agents.bgKids.get("t3").map((s: any) => s.id)).toEqual(["aaaa1111"]);
});

test("a session no conversation started goes under no agent, even the only one in its folder, and is tried again", async () => {
  const logs: Record<string, string> = {};
  const { globals } = bgWorld(logs);
  const { agents } = harness([], globals);
  const { tasks, cx } = spawner();
  const poll = async () => { agents.pollBg(cx); await Promise.all(tasks); };
  await poll();
  expect(agents.bgKids.size).toBe(0);
  logs["C:/Users/me/.claude/projects/C--work/sess-t1.jsonl"] = "  claude attach bbbb2222    open in this terminal";
  await poll();
  expect(agents.bgKids.get("t1").map((s: any) => s.id)).toEqual(["bbbb2222"]);
});

test("clicking a background session attaches to it in an overlay that ends only the attach when closed", async () => {
  const { globals, hcCalls, overlays, runs } = bgWorld({ "C:/Users/me/.claude/projects/C--work-api/sess-t3.jsonl": "claude attach aaaa1111" });
  const { agents } = harness([], globals);
  const { tasks, cx } = spawner();
  agents.pollBg(cx);
  await Promise.all(tasks);
  const tree = agents.render({}).node;
  const row = findNode(tree, "bg-aaaa1111");
  expect(textOf(row)).toContain("API job");
  expect(textOf(row)).toContain("Needs you"); // blocked
  row.click(null, cx);
  await Promise.all(tasks);
  await flush();
  expect(hcCalls).toEqual([["run", "--bg", "--json", "--no-parent", "--rm", "--cwd", "C:\\work\\api\\worktrees\\one", "--", "claude", "attach", "aaaa1111"]]);
  const blocks = overlays[0].layout.children;
  expect(blocks[0].content).toEqual({ mod: "agents", props: { attachBar: { terminal: "t9", name: "API job" } } });
  expect(blocks[1].content).toEqual({ terminal: "t9" });

  // The bar: ✕ closes the overlay, and closing it kills the attach terminal while it runs.
  let live = true;
  const closed: unknown[] = [];
  const Agents = new Function("View", "localStorage", "props", "run", "closeOverlay", "terminals", "theme", "div", "h_flex", `${source}; return Agents;`)(
    class {}, {}, () => ({ attachBar: { terminal: "t9", name: "API job" }, overlay: "o1" }), (...args: unknown[]) => runs.push(args),
    (id: unknown) => closed.push(id), () => [{ address: "t9", state: live ? "live" : "finished" }], () => ({}), element, element);
  const bar = new Agents();
  bar.init({}, {});
  findNode(bar.render({}).node, "attach-close").click();
  expect(closed).toEqual(["o1"]);
  bar.close();
  expect(runs).toEqual([["terminal.kill", { terminal: "t9" }]]);
  live = false; // detached by itself (the overlay closes when its terminal ends): nothing to kill
  bar.close();
  expect(runs).toHaveLength(1);
});
