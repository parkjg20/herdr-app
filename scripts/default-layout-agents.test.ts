import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";

// The default layout's agents list and tab row, without a window or a core.
async function load(path: string, name: string, bindings = {}) {
  const source = (await readFile(new URL("../defaults/mods/" + path, import.meta.url), "utf8"))
    .replace(/^import .*;\n/gm, "").replace(/^export (default )?/gm, "");
  return new Function(...Object.keys(bindings), source + "\nreturn " + name)(...Object.values(bindings));
}

function element() {
  const node = { id: "", children: [] as any[] } as any;
  const el: any = new Proxy(node, { get: (_, method) => method === "node" ? node : (...args: any[]) => {
    if (method === "id") node.id = args[0];
    if (method === "on_click") node.click = args[0];
    if (method === "on_mouse_down") node["down_" + args[0]] = args[1];
    if (method === "child") node.children.push(args[0]?.node ?? args[0]);
    if (method === "children") node.children.push(...args[0].map((child: any) => child?.node ?? child));
    if (method === "when" && args[0]) args[1](el);
    return el;
  } });
  return el;
}
const find = (node: any, id: string): any => node?.id === id ? node
  : (node?.children ?? []).reduce((found: any, child: any) => found ?? find(child, id), null);
const textOf = (node: any): string => typeof node === "string" ? node : (node?.children ?? []).map(textOf).join(" ").replace(/ +/g, " ").trim();

const program = { name: "Claude", key: "claude", agent: true, icon: "claude.svg" };
const agent = (address: string, space: string, status: string, more = {}) => ({
  address, pane: "p-" + address, tab: "tab-" + address, space, space_name: space.toUpperCase(), app: "claude-code",
  program, title: "", status, seq: 0, focused: false, pinned: false, state: "live", labels: {}, ...more,
});

async function world(list: any[], sessions: unknown[] = [], store: Record<string, unknown> = {}, said = "") {
  const data = new Map<string, string>(), overlays: any[] = [], hcCalls: string[][] = [], order: string[][] = [];
  const timers: ((cx: unknown) => void)[] = [], tasks: Promise<unknown>[] = [];
  let rendering = false;
  const globals = {
    agents: () => list, terminals: () => list, focused: () => ({}), layoutOptions: () => ({ helpers: "show" }),
    panes: () => list.map(a => ({ pane: a.pane, tab: a.tab, terminal: a.address, program, title: "", cwd: "/work/" + a.space })),
    spaces: () => ["b", "a"].map(id => ({ id, tabs: list.filter(a => a.space === id).map(a => ({ id: a.tab, name: "task " + a.address, named: true })) })),
    shared: (key: string) => store[key], setShared: (key: string, value: unknown) => { store[key] = value; },
    setAgentOrder: (addresses: string[]) => order.push(addresses), openOverlay: (overlay: unknown) => overlays.push(overlay),
    run() {}, notify() {}, home: () => "/home/me", window: () => ({ visible: true, platform: "linux" }),
    // `claude agents --json`, and grep over a conversation (exit 0: found, 1: not).
    exec: async (cmd: string, args: string[]) => cmd === "claude" ? { code: 0, stdout: JSON.stringify(sessions) } : { code: said.includes(args[1]) ? 0 : 1, stdout: "" },
    hc: async (args: string[]) => { hcCalls.push(args); return { code: 0, stdout: '{"address":"t9"}' }; },
    localStorage: { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => data.set(key, value) },
    div: element, h_flex: element, svg: element, image: element, Input: { new: element },
    InputState: { new: (options: any) => {
      if (rendering) throw new TypeError("InputState.new(...) cannot run during render");
      const input = { text: options.value, value: () => input.text, set_selected_range() {}, on() {}, focus() {} };
      return input;
    } },
  };
  const cx: any = { notify() {}, stop_propagation() {}, spawn: (f: (cx: unknown) => Promise<unknown>) => tasks.push(f(cx)),
    timer: { every() {}, after: (_ms: number, f: (cx: unknown) => void) => timers.push(f) } };
  const BackgroundSessions = await load("sheet-side/background.js", "BackgroundSessions", globals);
  const AgentList = await load("sheet-side/agents.js", "AgentList", { ...globals, BackgroundSessions });
  const view = new AgentList(cx, true);
  await Promise.all(tasks);
  const render = () => {
    rendering = true;
    try { return { children: view.rows({}, false, cx).map((row: any) => row.node) }; } finally { rendering = false; }
  };
  return { view, render, cx, store, data, overlays, hcCalls, order, timers, tasks };
}
const ids = (tree: any) => tree.children.map((row: any) => row.id);

test("by priority, each space in sidebar order holds its own pinned and urgency sections", async () => {
  const w = await world([agent("t1", "a", "blocked"), agent("t2", "b", "idle"), agent("t3", "b", "working"), agent("t4", "b", "idle", { pinned: true })]);
  expect(ids(w.render())).toEqual([
    "agent-section-space-b", "agent-section-space-b-pinned", "agent-t4", "agent-section-space-b-working", "agent-t3", "agent-section-space-b-idle",
    "agent-section-space-a", "agent-section-space-a-blocked", "agent-t1",
  ]);
  expect(w.order.at(-1)).toEqual(["t4", "t3", "t2", "t1"]); // the agent keys walk the rows as shown
  // Idle starts folded; opening it is kept for that space.
  find(w.render(), "agent-section-space-b-idle").click(null, w.cx);
  expect(ids(w.render())).toContain("agent-t2");
  expect(JSON.parse(w.data.get("idle.spaces")!)).toEqual({ b: true });
  find(w.render(), "agent-section-space-b").click(null, w.cx);
  expect(ids(w.render())).toEqual(["agent-section-space-b", "agent-section-space-a", "agent-section-space-a-blocked", "agent-t1"]);
});

test("grouped by space keeps one Pinned group on top and no urgency sections", async () => {
  const w = await world([agent("t1", "a", "blocked", { pinned: true }), agent("t2", "b", "idle")], [], { "agents.sort": "grouped" });
  expect(ids(w.render())).toEqual(["agent-section-pinned", "agent-t1", "agent-section-space-b", "agent-t2"]);
});

test("in-process sub-agents and background sessions are listed under their agent, and one that needs you lifts it", async () => {
  const w = await world([agent("t1", "a", "working", { foreground: { pid: 1 }, records: { r1: { title: "Explore", state: "working" }, r2: { title: "Odd", state: "resting" } } })],
    [{ kind: "interactive", pid: 1, sessionId: "s1", cwd: "/work/a" }, { kind: "background", id: "bg1", cwd: "/work/a/tree", name: "Job", state: "blocked" },
      { kind: "background", id: "bg2", cwd: "/work/a", name: "Stray", state: "working" }], {}, "claude attach bg1");
  const tree = w.render();
  expect(ids(tree)).toEqual(["agent-section-space-a", "agent-section-space-a-blocked", "agent-t1", "background-bg1", "record-t1-t1-r1", "record-t1-t1-r2"]);
  expect(textOf(find(tree, "background-bg1"))).toContain("Job");
  expect(find(tree, "record-t1-t1-r1").click).toBeUndefined();
  find(tree, "background-bg1").click(null, w.cx);
  await Promise.all(w.tasks);
  expect(w.hcCalls).toEqual([["run", "--bg", "--json", "--no-parent", "--rm", "--cwd", "/work/a/tree", "--", "claude", "attach", "bg1"]]);
  expect(w.overlays[0].layout.children[0].content).toEqual({ mod: "agents", props: { attachBar: { terminal: "t9", name: "Job" } } });
});

test("Rename in a row's menu edits its name, which both agents lists share", async () => {
  const w = await world([agent("t1", "a", "working")]);
  expect(textOf(find(w.render(), "agent-t1"))).toContain("task t1");
  find(w.render(), "agent-t1").down_right(null, w.cx);
  const menu = w.overlays[0].props.agentMenu;
  expect([w.overlays[0].mod, menu.terminal, menu.pinned]).toEqual(["agents", "t1", false]);
  w.store["agents.rename"] = menu.token;
  w.render();
  w.timers.at(-1)!(w.cx);
  expect(find(w.render(), "input-summary/t1")).not.toBeNull();
  w.view.editing.input.text = " Fix login ";
  find(w.render(), "save-summary/t1").click(null, w.cx);
  expect(w.store["agents.summaries"]).toEqual({ "summary/t1": "Fix login" });
  expect(textOf(find(w.render(), "agent-t1"))).toContain("Fix login");
  // Emptied, the automatic name is back.
  w.view.startSummary("summary/t1", "");
  w.view.finishSummary(true, w.cx);
  expect(w.store["agents.summaries"]).toEqual({});
});

test("the classic agents list shares the names it kept for itself, once", async () => {
  const own = new Map([["summary/t1", "Old"], ["summary/t2", "Mine"], ["changed", "{}"]]);
  const store: Record<string, any> = { "agents.summaries": { "summary/t1": "Newer" } };
  const share = await load("agents/main.js", "shareSummaries", {
    View: class {}, shared: (key: string) => store[key], setShared: (key: string, value: unknown) => { store[key] = value; },
    localStorage: { get length() { return own.size; }, key: (i: number) => [...own.keys()][i], getItem: (key: string) => own.get(key) ?? null, setItem: (key: string, value: string) => own.set(key, value) },
  });
  share();
  expect(store["agents.summaries"]).toEqual({ "summary/t1": "Newer", "summary/t2": "Mine" });
  expect(own.get("summary/t2")).toBe("Mine");
  store["agents.summaries"] = {};
  share(); // names removed since stay removed
  expect(store["agents.summaries"]).toEqual({});
});

test("Floorplan in the default tab row asks where to open, takes its keys, and closes an open one", async () => {
  const runs: unknown[][] = [], overlays: any[] = [];
  let panes: any[] = [{ pane: "p1", tab: "t", terminal: "t1", program, focused: true }];
  const Tabs = await load("sheet-tabs/main.js", "Tabs", { View: class {}, panes: () => panes,
    spaces: () => [{ active: true, tabs: [{ id: "t", active: true }] }],
    run: (...args: unknown[]) => runs.push(args), openOverlay: (overlay: unknown) => overlays.push(overlay) });
  const tabs = new Tabs();
  tabs.floorplan(null);
  expect(overlays[0].props).toEqual({ tab: "floorplan", target: { pane: "p1", terminal: "t1" } });
  tabs.floorplan("down");
  expect(runs).toEqual([["pane.split", { direction: "down", pane: "p1", mod: "floorplan", props: { terminal: "t1" } }]]);
  panes = [...panes, { pane: "p2", tab: "t", mod: "floorplan" }];
  tabs.floorplan(null);
  expect(runs.at(-1)).toEqual(["pane.close", { pane: "p2" }]);
});

test("codex usage names its plan and each window by its length", async () => {
  const resets_at = Math.floor(Date.now() / 1000) + 3600;
  const labels = async (rate_limits: any) => {
    const codex = await load("workspace-status/usage.js", "codex", {
      window: () => ({ platform: "windows" }), home: () => "C:\\Users\\me",
      exec: async () => ({ code: 0, stdout: JSON.stringify({ payload: { rate_limits } }) }),
    });
    const { plan, parts } = await codex();
    return [plan, ...parts.map((p: any) => `${p.label} ${p.used}`)];
  };
  const w = (used_percent: number, window_minutes?: number) => ({ used_percent, window_minutes, resets_at });
  expect(await labels({ plan_type: "pro", primary: w(35, 10080), secondary: null })).toEqual(["Pro", "wk 35"]);
  expect(await labels({ primary: w(12, 300), secondary: w(40, 10080) })).toEqual([null, "5h 12", "wk 40"]);
  expect(await labels({ primary: w(12), secondary: w(40) })).toEqual([null, "5h 12", "wk 40"]);
});

test("claude usage names the plan and leaves out a limit it doesn't have", async () => {
  const ask = async (account: any, usage: any) => {
    const files: any = {
      "/me/.claude/.credentials.json": { claudeAiOauth: { accessToken: "x", subscriptionType: "max" } },
      "/me/.claude.json": account,
    };
    const claude = await load("workspace-status/usage.js", "claude", {
      window: () => ({ platform: "linux" }), home: () => "/me",
      readTextFile: async (path: string) => files[path] ? JSON.stringify(files[path]) : null,
      fetch: async () => ({ ok: true, json: async () => usage }),
    });
    return claude();
  };
  const ultra = { oauthAccount: { planDisplayName: "Ultra" } };
  expect(await ask(ultra, { five_hour: null, seven_day: { utilization: 30 } }))
    .toEqual({ plan: "Ultra", parts: [{ label: "wk", used: 30, reset: null }] });
  const both = await ask(null, { five_hour: { utilization: 5 }, seven_day: { utilization: 30 } });
  expect([both.plan, ...both.parts.map((p: any) => p.label)]).toEqual(["Max", "5h", "wk"]);
  expect(await ask(ultra, {})).toEqual({ error: "no usage yet" });
});

test("the status row shows the plan beside the agent's name", async () => {
  const t = { dim: "dim", blocked: "blocked", working: "working", muted: "muted", foreground: "fg" };
  const Status = await load("workspace-status/main.js", "WorkspaceStatus", { View: class {}, h_flex: element, div: element });
  const status = new Status();
  status.usage = {
    claude: { plan: "Ultra", parts: [{ label: "wk", used: 30, reset: null }] },
    codex: { plan: null, parts: [{ label: "wk", used: 35, reset: null }] },
  };
  expect(textOf(status.meter(t, "claude").node)).toBe("Claude(Ultra) wk 30%");
  expect(textOf(status.meter(t, "codex").node)).toBe("Codex wk 35%");
});

test("the status row starts the WeKnora stack only where it is installed", async () => {
  const start = async (script: string | null, code = 0) => {
    const calls: unknown[][] = [];
    const run = await load("workspace-status/main.js", "startWeknora", {
      View: class {}, home: () => "/h", readTextFile: async (path: string) => path === "/h/.weknora/up.mjs" ? script : null,
      exec: async (...args: unknown[]) => { calls.push(args.slice(0, 2)); return { code, stdout: "", stderr: "no docker" }; },
    });
    await run();
    return calls;
  };
  expect(await start(null)).toEqual([]);
  expect(await start("x")).toEqual([["node", ["/h/.weknora/up.mjs"]]]);
  expect(start("x", 1)).rejects.toThrow("no docker");
});
