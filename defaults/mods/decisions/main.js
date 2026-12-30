// Every stopped agent's question or approval in one list, answered from here.
// `props.part` "bell" is the button with the count under the panes; without it, the list itself,
// floating over them. `decisions.open` in shared state opens it; mod.open (the palette, a key)
// flips that.

import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, ScrollHandle, TextView } from "gpui-base";
import { agents, terminals, run, theme, shared, setShared, props, settings, window, exec, hc, home, checking, closeOverlay } from "herdr";
import { readFile } from "fs/promises";
import { promptOf, readConversation, tailOf, transcriptOf } from "./read.js";

// What each stopped agent left, by address: `{stop, session, said, prompt, final}`. The bell and the list
// are copies in one VM and share it; `decisions.read` in shared state redraws both.
const store = globalThis[Symbol.for("herdr.decisions.left")] ??= { left: new Map(), reading: 0 };

const toggle = () => setShared("decisions.open", !shared("decisions.open"));

// Agents that stopped, and helpers waiting for an approval: a helper without a pane isn't in
// agents(), and its parent can't answer for the person. `stop` tells one stop from the next: a new
// turn, or a second approval in the same turn.
function stopped() {
  const listed = agents(), all = new Map(terminals().map((t) => [t.address, t]));
  const helpers = [...all.values()].filter((t) => t.parent && t.state === "live" && t.status === "blocked" && !listed.some((a) => a.address === t.address));
  return [...listed.filter((a) => a.status !== "working"), ...helpers.map((t) => ({ ...t, helper: true, since: t.status_ms ?? null }))].map((a) => ({
    ...a, pid: all.get(a.address)?.foreground?.pid, stop: [a.status === "blocked" ? "blocked" : "ended", a.since, all.get(a.address)?.turn].join("/"),
  }));
}

// The conversation a Claude's terminal shows. After ← it shows a background session's, while the
// process under it still names the one it was opened with; the job it moved to is in its file.
async function conversationOf(pid) {
  const read = async (path) => JSON.parse(await readFile(`${home()}/.claude/${path}`, "utf8"));
  const own = await read(`sessions/${pid}.json`);
  if (!own.parkedJobId) return own;
  const job = await read(`jobs/${own.parkedJobId}/state.json`);
  return { cwd: job.cwd, sessionId: job.resumeSessionId ?? job.sessionId };
}

// Reads what the agents that stopped since the last look left: a blocked one's prompt from its
// screen, a Claude's last answer from its conversation. The files are on this computer only. A
// session can also change without a turn (/clear, /resume, or ← to another conversation).
async function readStopped() {
  // A copy that closes while it reads (a layout switch) never gets to the end: not for good.
  if (Date.now() - store.reading < 60000) return;
  store.reading = Date.now();
  try {
    const old = store.left, next = new Map();
    let changed = false;
    for (const a of stopped()) {
      const known = old.get(a.address)?.stop === a.stop ? old.get(a.address) : null;
      try {
        if (a.status === "blocked") {
          next.set(a.address, known ?? { stop: a.stop, prompt: promptOf((await hc(["read", a.address, "--lines", "0"])).stdout) });
        } else if (a.app === "claude-code" && !a.address.includes("/")) {
          const s = await conversationOf(a.pid);
          if (known?.final && known.session === s.sessionId) { next.set(a.address, known); continue; }
          const [command, args] = tailOf(transcriptOf(home(), s.cwd, s.sessionId), window()?.platform === "windows");
          // The answer can reach the file after the stop shows: one read right then is checked again.
          const final = !(Date.now() - a.since < 5000);
          next.set(a.address, { stop: a.stop, session: s.sessionId, final, said: readConversation((await exec(command, args)).stdout) });
        }
      } catch {} // gone meanwhile, or no such session or conversation (yet)
      changed ||= next.get(a.address) !== old.get(a.address);
    }
    store.left = next;
    if (changed || next.size !== old.size) setShared("decisions.read", Date.now());
  } finally {
    store.reading = 0;
  }
}

// The agents list's name for it: the one a person gave, else its live title, else its tab's.
function nameOf(a) {
  const live = (a.title ?? "").replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "").trim();
  return shared("agents.summaries")?.[`summary/${a.address}`] ?? (a.helper && a.name || (live && live !== a.address ? live : a.tab_name || a.program?.name || a.address));
}

// Everything stopped: `approve` waits on a prompt in its terminal, `answer` asked something in its
// last answer, `rest` did neither, was put away, or can't be read (Codex, another machine).
function items() {
  const away = shared("decisions.away") ?? {}, order = { approve: 0, answer: 1, rest: 2 };
  return stopped().map((a) => {
    const left = store.left.get(a.address)?.stop === a.stop ? store.left.get(a.address) : null;
    const asks = left?.said?.asks ?? [];
    const kind = a.status === "blocked" ? "approve" : asks.length && away[a.address] !== a.stop ? "answer" : "rest";
    return { address: a.address, helper: a.helper, kind, stop: a.stop, since: a.since, program: a.program, name: nameOf(a),
      space: a.helper ? "하위 에이전트" : a.space_name, prompt: left?.prompt, text: left?.said?.text, asks };
  }).sort((a, b) => order[a.kind] - order[b.kind] || (b.since ?? 0) - (a.since ?? 0));
}

function age(since) {
  if (!since) return "";
  const m = Math.floor((Date.now() - since) / 60000);
  return m < 1 ? "방금" : m < 60 ? `${m}분` : m < 1440 ? `${Math.floor(m / 60)}시간` : `${Math.floor(m / 1440)}일`;
}

export default class Decisions extends View {
  init(_props, cx) {
    this.bell = props()?.part === "bell";
    this.open = new Set(); // whole answers shown
    this.showRest = false;
    this.reply = null; // the one answer being written: {address, stop, input, sending, error}
    this.scroll = ScrollHandle.new();
    if (checking()) return;
    const { overlay } = props() ?? {};
    if (overlay) {
      toggle();
      return void cx.timer.after(0, () => closeOverlay(overlay));
    }
    cx.timer.every(10000, (cx) => { if (window()?.visible) cx.spawn(readStopped); });
    cx.spawn(readStopped);
  }

  // A stop shows within a moment, not at the next look.
  watch(cx, list) {
    const stops = list.map((i) => `${i.address}/${i.stop}`).sort().join();
    if (stops === this.stops || checking()) return;
    this.stops = stops;
    cx.timer.after(400, (cx) => cx.spawn(readStopped));
  }

  startReply({ address, stop }) {
    const input = InputState.new({ placeholder: "답변을 쓰고 Enter" });
    input.on("submit", (_e, cx) => this.send(cx));
    this.reply = { address, stop, input, sending: false, error: null };
    input.focus();
  }

  // `hc send` waits for a half-typed draft in the terminal and refuses a blocked agent. It goes
  // out only while the question it answers is still the last thing said.
  send(cx) {
    const reply = this.reply, text = reply?.input.value().trim();
    if (!text || reply.sending) return;
    const before = items().filter((i) => i.kind === "answer");
    const at = before.findIndex((i) => i.address === reply.address && i.stop === reply.stop);
    if (at < 0) {
      reply.error = "그사이 세션이 움직여 보내지 않았습니다. 터미널에서 확인하세요.";
      return cx.notify();
    }
    reply.sending = true;
    reply.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      const r = await hc(["send", reply.address, text]).catch((e) => ({ code: 1, stderr: String(e) }));
      reply.sending = false;
      if (r.code !== 0) {
        let why = r.stderr.trim();
        try { why = JSON.parse(why).error.message; } catch {} // hc's own errors are JSON
        reply.error = `보내지 못했습니다: ${why}`;
      } else {
        this.putAway(reply); // until its status says it's working
        // On to the next question, unless the person has moved to another one meanwhile.
        const next = before[at + 1] ?? before[at - 1];
        if (this.reply === reply) {
          reply.input.blur();
          this.reply = null;
          if (next) this.startReply(next);
        }
      }
      cx.notify();
    });
  }

  // Moves it to the rest until the agent stops again. Agents that are gone drop out.
  putAway({ address, stop }) {
    const live = new Set(agents().map((a) => a.address));
    const kept = Object.entries(shared("decisions.away") ?? {}).filter(([a]) => live.has(a));
    setShared("decisions.away", { ...Object.fromEntries(kept), [address]: stop });
  }

  goTo(item) {
    run(item.helper ? "terminal.peek" : "pane.focus", { terminal: item.address });
  }

  button(t, id, label, action, strong = false) {
    return h_flex().id(id).h(24).px(9).flex_none().items_center().rounded(6).text_size(11.5).font_medium().cursor_pointer()
      .bg(strong ? t.accent + "24" : t.hover).text_color(strong ? t.accent : t.muted)
      .hover((s) => s.bg(strong ? t.accent + "38" : t.selected)).on_click((_e, cx) => { cx.stop_propagation(); action(cx); }).child(label);
  }

  replyBox(t, item) {
    const { input, sending, error } = this.reply;
    return v_flex().gap(6)
      .on_key_down((e, cx) => {
        if (e.key !== "escape") return;
        cx.stop_propagation();
        input.blur();
        this.reply = null;
        cx.notify();
      })
      .child(h_flex().gap(6).items_center()
        .child(div().flex_1().min_w(0).child(Input.new(input).h(30).w_full().px(8).rounded(6).border_1().border_color(t.accent).bg(t.background)))
        .child(this.button(t, `send-${item.address}`, sending ? "보내는 중…" : "보내기", (cx) => this.send(cx), true)))
      .when(Boolean(error), (el) => el.child(div().text_size(11.5).text_color(t.blocked).child(error ?? "")));
  }

  card(t, item) {
    const { address, kind, prompt, text, asks, program } = item;
    const whole = this.open.has(address), approve = kind === "approve";
    const replying = this.reply?.address === address && !approve;
    return v_flex().id(`decision-${address}`).flex_none().p(11).gap(8).rounded(9).bg(t.surface).border_1().border_color(t.border)
      .child(h_flex().gap(7).items_center()
        .when(Boolean(program?.icon), (el) => el.child(program.tint ? svg(program.icon).size(14).flex_none().text_color(t.muted) : image(program.icon).size(14).flex_none()))
        .child(div().flex_1().min_w(0).truncate().font_semibold().text_color(t.foreground).child(item.name))
        .when(approve, (el) => el.child(div().flex_none().px(6).rounded(5).bg(t.blocked + "26").text_size(10.5).font_semibold().text_color(t.blocked).child("승인·선택")))
        .child(div().flex_none().text_size(11).text_color(t.dim).child([item.space, age(item.since)].filter(Boolean).join(" · "))))
      .when(!whole, (el) => el.children(asks.map((ask) => div().text_color(t.foreground).line_height("19px").child(ask))))
      .when(approve, (el) => el.child(v_flex().p(8).rounded(6).bg(t.background).font_family(settings().font_family ?? "JetBrains Mono").text_size(11.5).line_height("17px").text_color(t.foreground)
        .children((prompt || "터미널에서 내용을 확인하세요.").split("\n").map((line) => div().child(line)))))
      .when(whole && Boolean(text), (el) => el.child(TextView.markdown(`decision-text-${address}`, text ?? "").raw_html(false).selectable(true)))
      .when(replying, (el) => el.child(this.replyBox(t, item)))
      .child(h_flex().gap(6).items_center()
        // An approval is given where all of it shows: in its terminal.
        .when(!approve && !replying, (el) => el.child(this.button(t, `reply-${address}`, "답하기", (cx) => { this.startReply(item); cx.notify(); }, true)))
        .child(this.button(t, `go-${address}`, approve ? "터미널에서 답하기" : "터미널로", () => this.goTo(item), approve))
        .when(Boolean(text), (el) => el.child(this.button(t, `whole-${address}`, whole ? "접기" : "답변 전체", (cx) => {
          if (!this.open.delete(address)) this.open.add(address);
          cx.notify();
        })))
        .when(kind === "answer", (el) => el.child(div().flex_1()).child(this.button(t, `away-${address}`, "치우기", () => this.putAway(item)))));
  }

  restRow(t, item) {
    const last = item.text?.split(/\n+/).at(-1)?.replace(/\*\*|`/g, "") ?? "";
    return h_flex().id(`rest-${item.address}`).h(28).px(8).gap(7).flex_none().items_center().rounded(6).cursor_pointer()
      .hover((s) => s.bg(t.hover)).when(Boolean(last), (el) => el.tooltip(last)).on_click(() => this.goTo(item))
      .child(div().flex_none().max_w(150).truncate().text_color(t.muted).child(item.name))
      .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.muted).child(last))
      .child(div().flex_none().text_size(11).text_color(t.muted).child(age(item.since)));
  }

  renderBell(t, count) {
    return h_flex().size_full().pr(10).justify_end().items_center().bg(t.chrome)
      .child(h_flex().id("decisions-toggle").h(24).px(6).gap(4).items_center().rounded(6).cursor_pointer()
        .when(Boolean(shared("decisions.open")), (el) => el.bg(t.selected)).hover((s) => s.bg(t.hover))
        .tooltip(count ? `답이나 승인을 기다리는 세션 ${count}개` : "기다리는 질문이 없습니다")
        .on_click(toggle)
        .child(svg("mods/decisions/bell.svg").size(14).flex_none().text_color(count ? t.blocked : t.muted))
        .when(count > 0, (el) => el.child(div().text_size(11).font_semibold().text_color(t.blocked).child(String(count)))));
  }

  render(cx) {
    const t = theme();
    shared("decisions.read"); // redraws when a conversation has been read
    const list = items();
    this.watch(cx, list);
    const waiting = list.filter((i) => i.kind !== "rest"), rest = list.filter((i) => i.kind === "rest");
    if (this.bell) return this.renderBell(t, waiting.length);
    if (!shared("decisions.open") || props()?.overlay) return div();
    const at = this.reply ? waiting.findIndex((i) => i.address === this.reply.address) : -1;
    if (at >= 0 && this.reply !== this.revealed) { this.revealed = this.reply; this.scroll.scroll_to_item(at); }
    // Darker than the sidebars on a light and a dark theme, so only the cards stand out.
    // Over the strips Herdr's frame keeps above and below.
    return div().w(380).my(-5).rounded(11).overflow_hidden().bg(t.chrome).child(v_flex().id("decisions").w_full().py(5).bg("#0000000f").text_size(12.5)
      .child(h_flex().h(32).flex_none().px(12).gap(7).items_center()
        .child(div().font_semibold().text_color(t.foreground).child("결정함"))
        .child(div().flex_1().text_color(t.muted).child(String(waiting.length)))
        .child(div().id("decisions-close").p(4).rounded(5).text_color(t.muted).cursor_pointer().tooltip("닫기").hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_click(toggle).child(svg("mods/workspace-chrome/x.svg").size(13))))
      .child(v_flex().id("decisions-list").max_h(520).px(8).pb(8).gap(8).overflow_y_scrollbar().mode("hover").track_scroll(this.scroll)
        .children(waiting.map((i) => this.card(t, i)))
        .when(!waiting.length, (el) => el.child(div().px(4).py(8).text_color(t.muted).child("기다리는 질문이나 승인이 없습니다.")))
        .when(rest.length > 0, (el) => el.child(h_flex().id("decisions-rest").h(28).flex_none().px(8).gap(6).items_center().rounded(6).cursor_pointer()
          .text_size(11.5).font_medium().text_color(t.muted).hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => { this.showRest = !this.showRest; cx.notify(); })
          .child(div().flex_1().child(`그 밖에 멈춘 세션 ${rest.length}`))
          .child(svg(`mods/workspace-chrome/chevron-${this.showRest ? "down" : "right"}.svg`).size(13)))
          .children(this.showRest ? rest.map((i) => this.restRow(t, i)) : []))));
  }
}
