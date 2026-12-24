import { View, div, svg, image } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { panes, props, run, theme, home, terminals, shared, hc, openOverlay, closeOverlay } from "herdr";

function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}

function folder(cwd) {
  if (!cwd) return "";
  const h = home();
  return cwd === h ? "~" : cwd.startsWith(h + "/") ? "~" + cwd.slice(h.length) : cwd;
}

function programInk(theme, background) {
  const rgb = [1, 3, 5].map(i => parseInt(background.slice(i, i + 2), 16));
  const linear = channel => {
    const srgb = channel / 255;
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  };
  const light = 0.2126 * linear(rgb[0]) + 0.7152 * linear(rgb[1]) + 0.0722 * linear(rgb[2]);
  const black = (light + 0.05) / 0.05;
  const white = 1.05 / (light + 0.05);
  const ink = black >= white ? 0 : 255;
  const mix = weight => "#" + rgb.map(channel =>
    Math.round(channel + (ink - channel) * weight).toString(16).padStart(2, "0")
  ).join("");
  const foreground = mix(1);
  return {
    ...theme, foreground, muted: foreground, dim: mix(0.78), hover: mix(0.12),
    accent: foreground, working: foreground, blocked: foreground, done: foreground,
  };
}

export default class Pane extends View {
  init() {
    this.hovered = false;
    this.sending = false;
    this.error = null;
  }

  // What the Claude waiting in this pane said to do next: the Agents list reads it (`agents.next`).
  next(p) {
    if (!p.terminal || p.status === "working" || p.status === "blocked") return null;
    const next = shared("agents.next")?.[p.terminal];
    return next?.text && terminals().find((t) => t.address === p.terminal)?.turn === next.turn ? next : null;
  }

  // Sends it to Claude as the next message. `hc send` waits for a half-typed draft and refuses
  // a blocked Claude. No `--if idle`: a Claude that finished its turn is "done", not "idle".
  resume(cx, terminal, text, sent) {
    if (this.sending) return;
    this.sending = true;
    this.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      const r = await hc(["send", terminal, `Do next: ${text}`]).catch((e) => ({ code: 1, stderr: String(e) }));
      this.sending = false;
      if (r.code === 0) sent?.();
      else {
        let why = r.stderr.trim();
        try { why = JSON.parse(why).error.message; } catch {} // hc's own errors are JSON
        this.error = { text, why: `보내지 못했습니다: ${why}` };
      }
      cx.notify();
    });
  }

  resumeButton(t, id, terminal, text, sent) {
    return h_flex().id(id).flex_none().h(20).px(7).items_center().rounded(6).bg(t.accent + "24").text_size(11).font_medium().text_color(t.accent)
      .cursor_pointer().hover((s) => s.bg(t.accent + "38")).tooltip("이 내용을 Claude에게 보냅니다")
      .on_click((_e, cx) => { cx.stop_propagation(); this.resume(cx, terminal, text, sent); })
      .child(this.sending ? "보내는 중…" : "이어서 하기");
  }

  // The header's "Do next": a click shows all of it, with the recap it came from.
  doNext(t, id, terminal, { text, context }) {
    const error = this.error?.text === text ? this.error.why : null;
    return h_flex().id(`ph-next-${id}`).flex_1().min_w(0).gap(8).items_center().cursor_pointer()
      .on_click((_e, cx) => {
        cx.stop_propagation();
        openOverlay({ mod: "sheet-pane", kind: "popup", width: 460, height: context ? 230 : 150, props: { next: { text, context, terminal } } });
      })
      .child(div().flex_none().font_semibold().text_color(t.accent).child("Do next"))
      .child(div().min_w(0).truncate().text_color(error ? t.blocked : t.foreground).child(error ?? text))
      .child(this.resumeButton(t, `ph-resume-${id}`, terminal, text));
  }

  // The same mod as the popup.
  popup(t) {
    const { overlay, next: { text, context, terminal } } = props();
    return v_flex().id("do-next").size_full().p(14).gap(10).text_size(12.5)
      .child(h_flex().flex_none().items_center().child(div().flex_1().font_semibold().text_color(t.accent).child("Do next"))
        .child(this.resumeButton(t, "do-next-resume", terminal, text, () => closeOverlay(overlay))))
      .child(v_flex().id("do-next-body").flex_1().min_h(0).gap(10).overflow_y_scrollbar()
        .child(div().text_color(t.foreground).child(text))
        .when(Boolean(context), (el) => el.child(div().text_color(t.muted).child(context))))
      .when(Boolean(this.error), (el) => el.child(div().flex_none().text_color(t.blocked).child(this.error?.why)));
  }

  button(t, id, icon, command, args) {
    return div()
      .id(id)
      .p(3)
      .rounded(4)
      .text_color(t.dim)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        run(command, args);
      })
      .child(svg(`mods/pane/${icon}.svg`).size(14));
  }

  render() {
    if (props()?.next) return this.popup(theme());
    const pane = props()?.pane;
    const all = panes();
    const p = all.find(p => p.pane === pane);
    if (!p) return div();
    const base = theme();
    const background = p.program_background;
    const t = background ? programInk(base, background) : base;
    // A program that sets no title leaves the terminal's address ("t16"): that isn't a name.
    const title = p.title && p.title !== p.terminal && !/^t\d+$/.test(p.title) ? p.title : null;
    const name = p.name || ((p.program?.agent || p.program?.shell) && p.program.name) || title || p.program?.name || "terminal";
    const pic = icon(p.program, 14, p.focused ? t.foreground : t.dim);
    const st = p.status;
    const next = this.next(p);
    return h_flex()
      .id(`pane-head-${pane}`)
      .size_full()
      .px(14)
      .gap(8)
      .items_center()
      .when(!background, el => el.bg(t.background))
      .text_size(12.5)
      .on_hover((hovered, cx) => { this.hovered = hovered; cx.notify(); })
      .on_click(() => run("pane.focus", { pane }))
      .when(Boolean(pic), (el) => el.child(div().flex_none().opacity(p.focused || background ? 1 : 0.6).child(pic)))
      .child(div().flex_none().truncate().max_w(260).font_medium().text_color(p.focused ? t.foreground : t.muted).child(name))
      .when(p.zoomed, el => el.child(h_flex().id(`ph-zoomed-${pane}`).flex_none().h(20).px(7).gap(5).items_center().rounded(6)
        .bg(t.accent + "24").text_size(11).font_medium().text_color(t.accent).cursor_pointer()
        .hover(s => s.bg(t.accent + "38")).tooltip("Show all panes")
        .on_click((_e, cx) => { cx.stop_propagation(); run("pane.zoom", { pane }); })
        .child(svg("mods/pane/unzoom.svg").size(12))
        .child(`Zoomed · ${all.filter(o => o.tab === p.tab).length} panes`)))
      .when(Boolean(next), el => el.child(this.doNext(t, pane, p.terminal, next)))
      .when(!next, el => el.child(div().flex_1().truncate().text_color(t.dim).child(p.branch ? `${folder(p.cwd)} · ${p.branch}` : folder(p.cwd))))
      .when(st === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
      .when(st === "blocked", el => el.child(div().flex_none().px(6).h(18).flex().items_center().rounded(5).bg(t.blocked + "26").text_size(10.5).font_semibold().text_color(t.blocked).child("Needs you")))
      .when(st === "done", el => el.child(div().size(7).flex_none().rounded(4).bg(t.done)))
      .when(this.hovered, el => el
        .child(this.button(t, `ph-r-${pane}`, "split-right", "pane.split", { direction: "right", pane }))
        .child(this.button(t, `ph-d-${pane}`, "split-down", "pane.split", { direction: "down", pane }))
        .child(this.button(t, `ph-z-${pane}`, p.zoomed ? "unzoom" : "zoom", "pane.zoom", { pane }))
        .child(this.button(t, `ph-x-${pane}`, "close", "pane.close", { pane })));
  }
}
