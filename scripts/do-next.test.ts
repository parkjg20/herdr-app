import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nextFrom, tailOf, transcriptOf } from "../defaults/mods/agents/next.js";

const recap = (content: string) => ({ type: "system", subtype: "away_summary", content });
const summary = (content: unknown) => ({ type: "user", isCompactSummary: true, message: { role: "user", content } });
const answer = (extra = {}) => ({ type: "assistant", message: { model: "claude", content: [] }, ...extra });
const tail = (...entries: unknown[]) => entries.map((e) => JSON.stringify(e)).join("\n") + "\n";

test("a recap gives its last step, with the whole recap as context", () => {
  expect(nextFrom(tail(answer(), recap("검증을 마쳤습니다. 다음은 재설정 화면을 연결하는 것입니다. (turn off recaps in /config)")))).toEqual({
    tag: "대기",
    text: "재설정 화면을 연결하는 것입니다.",
    context: "검증을 마쳤습니다. 다음은 재설정 화면을 연결하는 것입니다.",
  });
  expect(nextFrom(tail(recap("Fixed the login. Next: run the v1.2 tests.")))?.text).toBe("run the v1.2 tests.");
  expect(nextFrom(tail(recap("다 고쳤습니다. 커밋할지 정해 주세요.")))?.text).toBe("커밋할지 정해 주세요.");
  expect(nextFrom(tail(recap("검증을 마쳤고, 다음은 PR입니다. 문구는 확정 전입니다.")))?.text).toBe("PR입니다. 문구는 확정 전입니다.");
});

test("a compaction summary gives its Do next line", () => {
  const text = "Summary:\n1. Do next was discussed\n**Do next:** API를 연결합니다.\n\nContinue.";
  expect(nextFrom(tail(answer(), summary(text)))).toEqual({ text: "API를 연결합니다.", context: null, tag: "대기" });
  expect(nextFrom(tail(summary([{ type: "text", text }])))?.text).toBe("API를 연결합니다.");
  // One without the line leaves the recap before it standing.
  expect(nextFrom(tail(recap("Next: push."), summary("Summary")))?.text).toBe("push.");
});

test("nothing left to do is done, without a next step", () => {
  expect(nextFrom("")).toBeNull();
  for (const last of [summary("Do next: 없음"), recap("모두 병합했습니다. 남은 작업은 없습니다."), recap("All merged. Nothing left to do.")]) {
    expect(nextFrom(tail(last))).toMatchObject({ text: null, tag: "완료" });
  }
});

test("the tag tells who the next step waits for", () => {
  const tag = (text: string) => nextFrom(tail(recap(`끝냈습니다. 다음은 ${text}`)))?.tag;
  for (const text of ["push할지 답해 주시는 것입니다.", "폴더를 지울지 정하는 것입니다.", "초안을 확인하고 보내시는 것입니다.", "PR 게시 승인을 기다립니다.", "리뷰 지적을 고칠지 답해 주세요."]) expect(tag(text)).toBe("확인필요");
  for (const text of ["심층리뷰 결과를 반영하는 것입니다.", "문서 내용 검토입니다."]) expect(tag(text)).toBe("리뷰");
  for (const text of ["재설정 화면까지 연결하는 것입니다.", "CI가 끝나면 결과를 적는 일이고, 지금 답하실 질문은 없습니다.", "오류 표시는 빼고 배포하는 것입니다."]) expect(tag(text)).toBe("대기");
});

test("a later answer ends it, a sub-agent's or a cut line doesn't", () => {
  const next = recap("Next: push.");
  expect(nextFrom(tail(next, answer()))).toBeNull();
  expect(nextFrom(tail(next, answer({ isSidechain: true }), { type: "assistant", message: { model: "<synthetic>" } }))?.text).toBe("push.");
  expect(nextFrom(`sistant"},"type":"assistant"}\n${tail(next)}`)?.text).toBe("push.");
});

test("a conversation file is found by its folder, and only its end is read", async () => {
  expect(transcriptOf("C:/Users/me", "C:\\Users\\me\\my app", "id")).toBe("C:/Users/me/.claude/projects/C--Users-me-my-app/id.jsonl");
  const dir = await mkdtemp(join(tmpdir(), "do next's "));
  try {
    const file = join(dir, "a.jsonl");
    await writeFile(file, "x".repeat(300 * 1024) + "\n" + tail(recap("다음은 배포입니다.")));
    const [command, args] = tailOf(file, process.platform === "win32") as [string, string[]];
    const out = Bun.spawnSync([command, ...args]).stdout;
    expect(out.length).toBe(256 * 1024);
    expect(nextFrom(out.toString())?.text).toBe("배포입니다.");
  } finally {
    await rm(dir, { recursive: true });
  }
});

// The header itself, without a window or a core.
class Element {
  nodes: any[] = [];
  calls: Record<string, any[]> = {};
  constructor() {
    const proxy: any = new Proxy(this, {
      get: (target, key: string) => key in target ? Reflect.get(target, key) : (...args: any[]) => {
        if (key === "child") target.nodes.push(args[0]);
        else if (key === "when") { if (args[0]) args[1](proxy); }
        else target.calls[key] = args;
        return proxy;
      },
    });
    return proxy;
  }
  find(id: string): any {
    if (this.calls.id?.[0] === id) return this;
    for (const node of this.nodes) {
      const found = node?.find?.(id);
      if (found) return found;
    }
  }
  text(): string { return this.nodes.map((n) => typeof n === "string" ? n : n?.text?.() ?? "").join(" "); }
}

// `next`: what the Agents list shared for terminal t1, at its turn 3.
async function header(pane: Record<string, unknown> = {}) {
  const source = await Bun.file(new URL("../defaults/mods/sheet-pane/main.js", import.meta.url)).text();
  const element = () => new Element();
  const state = {
    pane: { pane: "p1", terminal: "t1", status: "done", cwd: "/w", branch: "main", ...pane } as any,
    next: { text: "배포입니다.", context: "끝냈습니다. 다음은 배포입니다.", tag: "대기", session: "s1", turn: 3 } as any,
    turn: 3, sent: [] as string[][], reply: { code: 0, stderr: "" }, overlays: [] as any[], closed: [] as string[], props: { pane: "p1" } as any,
  };
  const values: Record<string, unknown> = {
    View: class {}, div: element, svg: element, image: element, h_flex: element, v_flex: element,
    theme: () => ({ accent: "#0000ff", blocked: "#ff0000" }), home: () => "/home/me",
    panes: () => [state.pane], terminals: () => [{ address: "t1", turn: state.turn }], props: () => state.props, run() {},
    shared: () => ({ t1: state.next }),
    hc: async (args: string[]) => { state.sent.push(args); return state.reply; },
    openOverlay: (spec: any) => { state.overlays.push(spec); }, closeOverlay: (id: string) => { state.closed.push(id); },
  };
  const Pane = new Function(...Object.keys(values), source.replace(/^import .*;\n/gm, "").replace("export default class Pane", "return class Pane"))(...Object.values(values));
  const cx: any = { notify() {}, stop_propagation() {}, spawn: (f: any) => f(cx) };
  const view = new Pane();
  view.init();
  return { state, view, text: () => view.render().text(), click: async (id: string) => { view.render().find(id).calls.on_click[0]({}, cx); await Bun.sleep(0); } };
}

test("the header shows it while Claude waits, until the next turn", async () => {
  const h = await header();
  expect(h.text()).toContain("배포입니다.");
  for (const status of ["working", "blocked"]) {
    h.state.pane.status = status;
    expect(h.text()).not.toContain("Do next");
  }
  h.state.pane.status = "done";
  h.state.turn = 4;
  expect(h.text()).toContain("/w · main");
  h.state.turn = 3;
  h.state.next = { ...h.state.next, text: null, tag: "완료" };
  expect(h.text()).not.toContain("Do next");
});

// The Agents list, which reads the conversations for both.
async function list() {
  const source = await Bun.file(new URL("../defaults/mods/agents/main.js", import.meta.url)).text();
  const state = {
    agents: [{ address: "t1", app: "claude-code", status: "done" }, { address: "t2", app: "codex", status: "done" }, { address: "box/t3", app: "claude-code", status: "done" }] as any[],
    turn: 3, session: "s1", tail: tail(recap("끝냈습니다. 다음은 배포할지 답해 주시는 것입니다.")), reads: 0, shared: {} as any,
  };
  const values: Record<string, unknown> = {
    View: class {}, div: () => new Element(), props: () => ({}), localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    checking: () => true, home: () => "/home/me", window: () => ({ platform: "linux" }), agents: () => state.agents,
    terminals: () => state.agents.map((a) => ({ address: a.address, turn: state.turn, foreground: { pid: 7 } })),
    shared: (key: string) => state.shared[key], setShared: (key: string, value: unknown) => { state.shared[key] = value; },
    readFile: async (path: string) => { expect(path).toBe("/home/me/.claude/sessions/7.json"); return JSON.stringify({ sessionId: state.session, cwd: "/w" }); },
    exec: async () => { state.reads++; return { code: 0, stdout: state.tail }; },
    nextFrom, tailOf, transcriptOf,
  };
  const Agents = new Function(...Object.keys(values), source.replace(/^import .*;\n/gm, "").replace("export default class Agents", "return class Agents"))(...Object.values(values));
  const view = new Agents();
  const poll = async () => { let done; view.pollNext({ spawn: (f: any) => { done = f(); } }); await done; };
  return { state, poll, tag: (i = 0) => view.tag({}, state.agents[i])?.text() ?? null };
}

test("the Agents list tags a waiting Claude on this computer, until its next turn", async () => {
  const l = await list();
  expect(l.tag()).toBeNull();
  await l.poll();
  await l.poll();
  expect(l.state.reads).toBe(1);
  expect(Object.keys(l.state.shared["agents.next"])).toEqual(["t1"]);
  expect(l.tag()).toBe("[확인필요]");
  expect(l.tag(1)).toBeNull();
  l.state.agents[0].status = "working";
  expect(l.tag()).toBeNull();
  l.state.agents[0].status = "idle";
  expect(l.tag()).toBe("[확인필요]");
  l.state.turn = 4;
  expect(l.tag()).toBeNull();
  l.state.tail += tail(answer());
  await l.poll();
  expect(l.state.shared["agents.next"]).toEqual({});
});

test("another session in the terminal ends the tag", async () => {
  const l = await list();
  await l.poll();
  l.state.session = "s2";
  l.state.tail = "";
  await l.poll();
  expect(l.tag()).toBeNull();
});

test("the button sends it to a waiting Claude, and a refusal is shown", async () => {
  const h = await header();
  h.state.reply = { code: 1, stderr: '{"error":{"kind":"blocked","message":"t1 is blocked"}}\n' };
  expect(h.text()).toContain("이어서 하기");
  await h.click("ph-resume-p1");
  expect(h.state.sent).toEqual([["send", "t1", "Do next: 배포입니다."]]);
  expect(h.text()).toContain("보내지 못했습니다: t1 is blocked");
});

test("a click opens all of it, and its button closes it", async () => {
  const h = await header();
  await h.click("ph-next-p1");
  h.state.props = { overlay: "o1", ...h.state.overlays[0].props };
  expect(h.text()).toContain("끝냈습니다. 다음은 배포입니다.");
  await h.click("do-next-resume");
  expect(h.state.sent.length).toBe(1);
  expect(h.state.closed).toEqual(["o1"]);
});
