// What a Claude Code session said to do next, read back from the end of its conversation
// file (~/.claude/projects/<its folder, every other character a dash>/<session id>.jsonl).
// Claude writes it when the person has been away: its recap (an `away_summary` line) ends
// with the next action, and a compaction summary has a `Do next:` line where a PreCompact
// hook asks for one.

/** Files grow to tens of MB; the recap or summary is among the last lines. */
const TAIL = 256 * 1024;
const NOTHING = /^(없음|none|nothing)\b|^없음|(남은|다음|할) ?(일|작업|할 일)[은이]? ?(따로 |더 )?없|nothing (left|else|more)|no (next|further|remaining) /i;

/** Where Claude Code keeps the conversation of `session`, started in `cwd`. */
export function transcriptOf(home, cwd, session) {
  return `${home}/.claude/projects/${cwd.replace(/[^A-Za-z0-9]/g, "-")}/${session}.jsonl`;
}

/** The program and arguments that print the end of a file. */
export function tailOf(path, windows) {
  if (!windows) return ["tail", ["-c", String(TAIL), path]];
  // Windows has no tail. The bytes are copied as they are: PowerShell's own output would re-encode them.
  return ["powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
    `$f = [IO.File]::Open('${path.replace(/'/g, "''")}', 'Open', 'Read', 'ReadWrite, Delete'); ` +
    `[void]$f.Seek([Math]::Max(0, $f.Length - ${TAIL}), 'Begin'); $f.CopyTo([Console]::OpenStandardOutput())`]];
}

// What the recap says from its last "next is" on. One without it leads with where things
// stand, so the rest is what's left.
const NEXT = /(?:^|[\s,])(?:다음(?:은|으로는|으로| 작업은| 할 일은| 단계는)|next(?: step| action)?(?: is|:|,))\s+/gi;
function fromRecap(text) {
  const recap = text.replace(/\s*\([^()]*\/config\)\s*$/, "").trim();
  const mark = [...recap.matchAll(NEXT)].at(-1);
  const next = mark ? recap.slice(mark.index + mark[0].length) : recap.replace(/^.*?[.!?]\s+(?=\S)/s, "");
  return { text: next, context: recap };
}

// "할지", "될지", "지울지": a verb's ㄹ ending before 지 leaves something to decide ("까지" doesn't).
const undecided = (s) => [...s.matchAll(/([가-힣])지/g)].some((m) => (m[1].charCodeAt(0) - 0xac00) % 28 === 8);
// An honorific verb ("보내시는", "확인하세요") is something for the person; "표시는" isn't one.
const ASKS = /세요|(?<![표지게일동])시(는|면|길)|주시|주셔|하시|답을|답변|승인|여부|결정|확정|확인 ?(대기|필요|이 필요)|\?|let me know|confirm|decide|approv|whether|your (answer|call|go-ahead)/i;

// Which of the four a next step is: 확인필요 waits for the person, 리뷰 is about a review,
// 대기 is the rest (work Claude can go on with, or something still running).
function tagOf(text) {
  // "지금 답하실 질문은 없습니다" asks nothing.
  const said = text.replace(/[^.!?,]*(질문|답하실|결정하실|확인하실)[^.!?,]*없[^.!?]*/g, "");
  if (ASKS.test(said) || undecided(said)) return "확인필요";
  return /리뷰|검토|review/i.test(said) ? "리뷰" : "대기";
}

/** `{text, context, tag}` while it still stands (Claude has said nothing since), else null.
 *  `context` is the whole recap, null after a compaction. With nothing left to do `tag` is
 *  "완료" and `text` null. */
export function nextFrom(tail) {
  let next = null;
  for (const line of tail.split("\n")) {
    if (!/"away_summary"|"isCompactSummary"|"type":"assistant"/.test(line)) continue;
    let entry;
    try { entry = JSON.parse(line); } catch { continue; } // the tail starts inside a line
    if (entry.isSidechain) continue;
    if (entry.type === "assistant") {
      // Claude Code's own notes (an interrupted turn, a local command) aren't an answer.
      if (entry.message?.model !== "<synthetic>") next = null;
    } else if (entry.subtype === "away_summary" && typeof entry.content === "string") {
      next = fromRecap(entry.content);
    } else if (entry.isCompactSummary) {
      const content = entry.message?.content;
      const text = typeof content === "string" ? content : (content ?? []).map((c) => c.text ?? "").join("\n");
      const said = [...text.matchAll(/^[\s*_`-]*Do next:[\s*_`]*(.+)$/gim)].at(-1)?.[1].replace(/\*+$/, "").trim();
      if (said) next = { text: said, context: null };
    }
  }
  if (!next?.text) return null;
  return NOTHING.test(next.text) ? { ...next, text: null, tag: "완료" } : { ...next, tag: tagOf(next.text) };
}
