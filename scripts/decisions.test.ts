import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promptOf, readConversation, tailOf, transcriptOf } from "../defaults/mods/decisions/read.js";

const tail = (...entries: unknown[]) => entries.map((e) => JSON.stringify(e)).join("\n") + "\n";
let ids = 0;
const says = (text: string, extra = {}) => ({ type: "assistant", message: { id: `m${++ids}`, model: "claude", content: [{ type: "text", text }] }, ...extra });
const asks = (text: string) => readConversation(tail(says(text)))?.asks;

test("an answer's questions to the person are found wherever they stand", () => {
  expect(asks("고쳤습니다.\n\n커밋하고 push할까요?")).toEqual(["커밋하고 push할까요?"]);
  expect(asks("1. **문구**: 이대로 확정할까요? 추천은 유지입니다.\n2. 범위도 줄일까요?\n\n끝.\n\n기록은 `HANDOFF.md`에 있습니다.")).toEqual(["문구: 이대로 확정할까요?", "범위도 줄일까요?"]);
  expect(asks("Fixed it. Should I push the branch?")).toEqual(["Should I push the branch?"]);
  expect(asks("정리했습니다.\n\n커밋 지시를 기다리겠습니다.")).toEqual(["커밋 지시를 기다리겠습니다."]);
  expect(asks("둘 중 어느 쪽으로 할지 정해 주세요.")).toEqual(["둘 중 어느 쪽으로 할지 정해 주세요."]);
});

test("drafts, code, offers and progress ask nothing", () => {
  for (const text of [
    "댓글 초안입니다.\n\n> 이 방식으로 진행할까요?",
    "```sh\necho 계속할까요?\n```\n\n끝났습니다.",
    "| 질문 | 답 |\n|---|---|\n| 할까요? | 네 |",
    "왜 느린가?\n\n색인이 없었습니다.",
    "필요하면 알려 주세요.",
    "다른 의도였다면 말씀해 주세요.",
    "지금 답하실 질문은 없습니다. CI 결과를 기다리고 있습니다.",
  ]) expect([text, asks(text)]).toEqual([text, []]);
  // A request counts where the answer stops, not in passing.
  expect(asks("배포 전에 확인해 주세요.\n\n원인은 색인입니다.\n\n모두 고쳤습니다.")).toEqual([]);
});

test("the last answer counts, whole", () => {
  const part = (text: string) => ({ ...says(text), message: { ...says(text).message, id: "same" } });
  expect(readConversation(tail(says("커밋할까요?"), part("첫 문단"), part("push할까요?")))).toEqual({ text: "첫 문단\n\npush할까요?", asks: ["push할까요?"] });
});

test("a blocked agent's prompt is what stands under the last line across its screen", () => {
  const rule = "─".repeat(40), dashes = "╌".repeat(40);
  expect(promptOf(`● 올립니다.\n${rule}\n Bash command\n${dashes}\n git push\n${dashes}\n\n Do you want to proceed?\n ❯ 1. Yes\n   2. No\n`))
    .toBe(" Bash command\n git push\n Do you want to proceed?\n ❯ 1. Yes\n   2. No");
  // Another program's: without such a line, or with one at the very end.
  expect(promptOf("Allow edit?\n[y/n]\n")).toBe("Allow edit?\n[y/n]");
  expect(promptOf(`│ Allow edit? │\n${rule}\n`)).toBe(" Allow edit?");
  expect(promptOf(Array.from({ length: 40 }, (_, i) => `줄 ${i}`).join("\n")).split("\n").length).toBe(24);
});

test("sub-agents, Claude Code's own notes and a cut line don't count", () => {
  const last = says("push할까요?");
  const notes = [says("다른 답", { isSidechain: true }), { type: "assistant", message: { id: "x", model: "<synthetic>", content: [{ type: "text", text: "중단됨" }] } }];
  expect(readConversation(`xt":"a"}]},"type":"assistant"}\n${tail(last, ...notes)}`)?.asks).toEqual(["push할까요?"]);
  expect(readConversation("")).toBeNull();
});

test("a question the person has answered is gone, even if the turn was interrupted", () => {
  const user = (content: unknown, extra = {}) => ({ type: "user", message: { role: "user", content }, ...extra });
  const question = says("push할까요?");
  for (const wrote of [user("응"), user([{ type: "text", text: "응" }])]) expect(readConversation(tail(question, wrote))).toBeNull();
  for (const own of [user("<command-name>/model</command-name>"), user([{ type: "tool_result", content: "ok" }]), user("요약", { isCompactSummary: true }), user("안내", { isMeta: true })])
    expect(readConversation(tail(question, own))?.asks).toEqual(["push할까요?"]);
});

test("a conversation file is found by its folder, and only its end is read", async () => {
  expect(transcriptOf("C:/Users/me", "C:\\Users\\me\\my app", "id")).toBe("C:/Users/me/.claude/projects/C--Users-me-my-app/id.jsonl");
  const dir = await mkdtemp(join(tmpdir(), "it's a "));
  try {
    const file = join(dir, "a.jsonl");
    await writeFile(file, "x".repeat(1100 * 1024) + "\n" + tail(says("배포할까요?")));
    const [command, args] = tailOf(file, process.platform === "win32") as [string, string[]];
    const out = Bun.spawnSync([command, ...args]).stdout;
    expect(out.length).toBe(1024 * 1024);
    expect(readConversation(out.toString())?.asks).toEqual(["배포할까요?"]);
  } finally {
    await rm(dir, { recursive: true });
  }
});

// The mod itself, without a window or a core.
function element() {
  const node = { id: "", children: [] as any[] } as any;
  const el: any = new Proxy(node, { get: (_, method) => method === "node" ? node : (...args: any[]) => {
    if (method === "id") node.id = args[0];
    if (method === "on_click") node.click = args[0];
    if (method === "tooltip") node.tooltip = args[0];
    if (method === "child") node.children.push(args[0]?.node ?? args[0]);
    if (method === "children") node.children.push(...args[0].map((child: any) => child?.node ?? child));
    if (method === "when" && args[0]) args[1](el);
    return el;
  } });
  return el;
}
const findNode = (node: any, id: string): any => node?.id === id ? node
  : (node?.children ?? []).reduce((found: any, child: any) => found ?? findNode(child, id), null);
const textOf = (node: any): string => typeof node === "string" ? node : (node?.children ?? []).map(textOf).join(" ").replace(/ +/g, " ").trim();

const agent = (address: string, status: string, since: number, more = {}) =>
  ({ address, status, since, app: "claude-code", title: "", tab_name: `작업 ${address}`, space_name: "app", program: { name: "Claude" }, ...more });

async function world(list: any[], conversations: Record<string, string>, part?: string) {
  const source = (await Bun.file(new URL("../defaults/mods/decisions/main.js", import.meta.url)).text())
    .replace(/^import .*;\n/gm, "").replace("export default class Decisions", "return class Decisions");
  const state = {
    agents: list, helpers: [] as any[], screens: {} as Record<string, string>, turns: {} as Record<string, number>, sessions: {} as Record<string, string>, jobs: {} as Record<string, string>, conversations,
    shared: { "decisions.open": true } as Record<string, any>, reads: [] as string[], runs: [] as unknown[][], sent: [] as string[][], reply: { code: 0, stderr: "" },
  };
  delete (globalThis as any)[Symbol.for("herdr.decisions.left")];
  const tasks: Promise<unknown>[] = [], timers: ((cx: any) => void)[] = [];
  const cx: any = { notify() {}, stop_propagation() {}, spawn: (f: any) => { tasks.push(Promise.resolve(f(cx))); },
    timer: { every() {}, after: (_ms: number, f: any) => { timers.push(f); } } };
  const values: Record<string, unknown> = {
    View: class {}, div: element, svg: element, image: element, v_flex: element, h_flex: element,
    Input: { new: element }, TextView: { markdown: (_id: string, text: string) => element().child(text) },
    ScrollHandle: { new: () => ({ scroll_to_item() {} }) },
    InputState: { new: () => { const input = { text: "", value: () => input.text, on() {}, focus() {}, blur() {} }; return input; } },
    agents: () => state.agents, spaces: () => [], props: () => ({ part }), theme: () => ({ blocked: "#ff0000", accent: "#0000ff" }),
    terminals: () => [...state.agents.map((a) => ({ address: a.address, turn: state.turns[a.address] ?? 1, foreground: { pid: a.address } })), ...state.helpers],
    window: () => ({ platform: "linux", visible: true }),
    shared: (key: string) => state.shared[key], setShared: (key: string, value: unknown) => { state.shared[key] = value; },
    run: (...args: unknown[]) => { state.runs.push(args); }, checking: () => false, closeOverlay() {}, home: () => "/h",
    readFile: async (path: string) => {
      const [, job] = path.match(/jobs\/(\w+)\/state\.json/) ?? [];
      if (job) return JSON.stringify({ sessionId: job, resumeSessionId: state.sessions[job], cwd: "/w" });
      const pid = path.match(/(\w+)\.json/)![1];
      return JSON.stringify({ sessionId: state.sessions[pid] ?? pid, cwd: "/w", parkedJobId: state.jobs[pid] });
    },
    exec: async (_c: string, args: string[]) => { const id = args[2].match(/(\w+)\.jsonl/)![1]; state.reads.push(id); return { code: 0, stdout: state.conversations[id] ?? "" }; },
    hc: async (args: string[]) => {
      if (args[0] === "read") return { code: 0, stdout: state.screens[args[1]] ?? "" };
      state.sent.push(args);
      return state.reply;
    },
    settings: () => ({}), promptOf, readConversation, tailOf, transcriptOf,
  };
  const Decisions = new Function(...Object.keys(values), source)(...Object.values(values));
  const view = new Decisions();
  const settle = async () => { while (timers.length || tasks.length) { timers.splice(0).forEach((f) => f(cx)); await Promise.all(tasks.splice(0)); } };
  const render = async () => { view.render(cx); await settle(); return view.render(cx).node; };
  const click = async (id: string) => { findNode(view.render(cx).node, id).click({}, cx); await settle(); };
  view.init({}, cx);
  await settle();
  return { state, view, render, click };
}
const cards = (tree: any) => findNode(tree, "decisions-list").children.map((c: any) => c.id).filter((id: string) => id?.startsWith("decision-"));

test("approvals come first, then the newest question, and the rest stays reachable", async () => {
  const w = await world([agent("t1", "done", 10), agent("t2", "idle", 30), agent("t3", "blocked", 5), agent("t4", "working", 40), agent("t5", "done", 20),
    agent("t6", "done", 50, { app: "codex" })], {
    t1: tail(says("push할까요?")), t2: tail(says("병합할까요?")), t5: tail(says("모두 끝났습니다.")),
  });
  w.state.screens.t3 = "Bash command\ngit push\nDo you want to proceed?";
  w.state.agents[2].since = 6; // a second approval in the same turn
  await w.render();
  w.state.shared["agents.summaries"] = { "summary/t2": "[ABC-1] 권한" };
  const tree = await w.render();
  expect(cards(tree)).toEqual(["decision-t3", "decision-t2", "decision-t1"]);
  expect(textOf(findNode(tree, "decision-t3"))).toContain("git push Do you want to proceed?");
  expect(findNode(tree, "reply-t3")).toBeNull(); // an approval is given in its terminal
  expect(textOf(findNode(tree, "decision-t2"))).toContain("[ABC-1] 권한");
  expect(textOf(findNode(tree, "decisions-rest"))).toBe("그 밖에 멈춘 세션 2");
  await w.click("decisions-rest");
  expect(textOf(findNode(await w.render(), "rest-t5"))).toContain("모두 끝났습니다.");
  await w.click("go-t3");
  expect(w.state.runs).toEqual([["pane.focus", { terminal: "t3" }]]);
});

test("a helper that waits for an approval is listed, and opens over the tab", async () => {
  const w = await world([], {});
  w.state.helpers = [{ address: "t9", parent: "t1", state: "live", status: "blocked", name: "review" }, { address: "t8", parent: "t1", state: "live", status: "working" }];
  w.state.screens.t9 = "Allow edit?";
  await w.render();
  const tree = await w.render();
  expect(cards(tree)).toEqual(["decision-t9"]);
  expect(textOf(tree)).toContain("review 승인·선택 하위 에이전트 Allow edit?");
  await w.click("go-t9");
  expect(w.state.runs).toEqual([["terminal.peek", { terminal: "t9" }]]);
});

test("a conversation is read once per stop, and again for another session", async () => {
  const w = await world([agent("t1", "done", 10)], { t1: tail(says("push할까요?")), s2: tail(says("끝났습니다.")) });
  await w.render();
  w.state.agents = [agent("t1", "idle", 10)]; // looked at
  await w.render();
  expect(w.state.reads).toEqual(["t1"]);
  w.state.sessions.t1 = "s2";
  w.view.stops = null;
  expect(cards(await w.render())).toEqual([]);
  expect(w.state.reads).toEqual(["t1", "s2"]);
});

test("a terminal that moved to a background session shows that session's question", async () => {
  const w = await world([agent("t1", "done", 10)], { t1: tail(says("설치할까요?")), j1: tail(says("push할까요?")), s2: tail(says("병합할까요?")) });
  expect(textOf(await w.render())).toContain("설치할까요?");
  w.state.jobs.t1 = "j1";
  w.state.turns.t1 = 2;
  await w.render();
  expect(textOf(await w.render())).toContain("push할까요?");
  w.state.sessions.j1 = "s2"; // compacted: the job goes on in another file
  w.state.turns.t1 = 3;
  await w.render();
  const tree = textOf(await w.render());
  expect(tree).toContain("병합할까요?");
  expect(tree).not.toContain("설치할까요?");
});

test("an answer written after the stop showed replaces the one before it", async () => {
  const w = await world([agent("t1", "done", Date.now())], { t1: tail(says("설치할까요?")) });
  w.state.conversations.t1 = tail(says("push할까요?"));
  w.view.stops = null;
  await w.render();
  expect(textOf(await w.render())).toContain("push할까요?");
});

test("a copy closed while it read doesn't stop the others for good", async () => {
  const w = await world([], { t1: tail(says("push할까요?")) });
  const store = (globalThis as any)[Symbol.for("herdr.decisions.left")];
  store.reading = Date.now();
  w.state.agents = [agent("t1", "done", 10)];
  expect(cards(await w.render())).toEqual([]);
  store.reading = Date.now() - 61000;
  w.view.stops = null;
  await w.render();
  expect(cards(await w.render())).toEqual(["decision-t1"]);
});

test("an answer goes to its agent, and the next question is ready", async () => {
  const w = await world([agent("t1", "done", 20), agent("t2", "done", 10)], { t1: tail(says("push할까요?")), t2: tail(says("병합할까요?")) });
  await w.render();
  await w.click("reply-t1");
  await w.click("send-t1");
  expect(w.state.sent).toEqual([]); // nothing written
  w.view.reply.input.text = " 응, 진행해 ";
  await w.click("send-t1");
  expect(w.state.sent).toEqual([["send", "t1", "응, 진행해"]]);
  expect(w.view.reply.address).toBe("t2");
  expect(cards(await w.render())).toEqual(["decision-t2"]);
});

test("a refusal is shown and keeps the text; an answer to an older question isn't sent", async () => {
  const w = await world([agent("t1", "done", 20)], { t1: tail(says("push할까요?")) });
  await w.render();
  await w.click("reply-t1");
  w.view.reply.input.text = "응";
  w.state.reply = { code: 1, stderr: '{"error":{"message":"t1 is blocked"}}' };
  await w.click("send-t1");
  expect(textOf(await w.render())).toContain("보내지 못했습니다: t1 is blocked");
  w.state.turns.t1 = 2;
  w.state.conversations.t1 = tail(says("운영 DB를 지울까요?"));
  await w.render();
  await w.click("send-t1");
  expect(w.state.sent.length).toBe(1);
  expect(textOf(await w.render())).toContain("보내지 않았습니다");
});

test("one put away comes back with its next stop", async () => {
  const w = await world([agent("t1", "done", 20)], { t1: tail(says("push할까요?")) });
  await w.render();
  await w.click("away-t1");
  expect(cards(await w.render())).toEqual([]);
  expect(textOf(findNode(await w.render(), "decisions-rest"))).toBe("그 밖에 멈춘 세션 1");
  w.state.turns.t1 = 2;
  expect(cards(await w.render())).toEqual(["decision-t1"]);
});

test("the bell counts what waits and opens the list", async () => {
  const w = await world([agent("t1", "done", 20), agent("t2", "blocked", 10), agent("t3", "working", 10)], { t1: tail(says("push할까요?")) }, "bell");
  expect(textOf(await w.render())).toBe("2");
  await w.click("decisions-toggle");
  expect(w.state.shared["decisions.open"]).toBe(false);
  await w.click("decisions-toggle");
  expect(w.state.shared["decisions.open"]).toBe(true);
});
