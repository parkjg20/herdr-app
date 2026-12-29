// What a stopped Claude Code session left for the person, read back from the end of its
// conversation file (~/.claude/projects/<its folder, every other character a dash>/<session id>.jsonl).

/** Files grow to tens of MB, and Claude's own records can put hundreds of KB after an answer. */
const TAIL = 1024 * 1024;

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

// A polite question, wherever it stands in the answer ("왜 느린가?" as a heading isn't one).
const QUESTION = /(까요|나요|가요|세요|는지요|습니까|십니까)\s*\?|\b(should|shall|may|can|could|do|would|which|want)\b[^.!?\n]*\?/i;
// Said without a question mark: only near the end, where it is what the session stopped on.
const REQUEST = /(답|답변|지시|승인|결정|확정|회신|확인)[을를]? ?기다(리고|리겠|립|려)|(정해|골라|선택해|확정해|결정해|승인해|답해|확인해|알려|말씀해|지정해|붙여|올려|실행해) ?주(세요|셔야|십시오)|(waiting for|need) your|let me know|please (confirm|choose|decide)/i;
// "필요하면 알려 주세요" offers, "지금 답하실 것은 없습니다" asks nothing.
const OFFER = /면[,\s][^.!?]*(알려|말씀해|답해|붙여|올려) ?주|if (you|needed|not|anything)/i;
const NOTHING = /(질문|답하실|결정하실|정하실|확인하실)[^.!?]*없/;

// The sentences that ask the person for something, in order.
function asksOf(text) {
  const blocks = text
    .replace(/^(```|~~~)[\s\S]*?^\1.*$/gm, "") // code
    .split(/\n\s*\n/)
    // Quoted lines are drafts of messages to someone else.
    .map((b) => b.split("\n").filter((l) => !/^\s*(>|\|)/.test(l)).join("\n").trim())
    .filter(Boolean);
  return blocks.flatMap((block, i) => block.split(/\n|(?<=[.!?])\s+/).filter((s) => !NOTHING.test(s)
    && (QUESTION.test(s) || (i >= blocks.length - 2 && REQUEST.test(s) && !OFFER.test(s)))))
    .map((s) => s.replace(/^\s*(#+|[-*]|\d+\.)\s+/, "").replace(/\*\*|`/g, "").trim());
}

// Whether a `user` line is the person writing, not a tool's result or Claude Code's own (a slash
// command, a notification: they start with a tag).
function written({ isMeta, isCompactSummary, message }) {
  if (isMeta || isCompactSummary) return false;
  const text = typeof message?.content === "string" ? message.content : message?.content?.find((b) => b.type === "text")?.text;
  return Boolean(text) && !/^\s*</.test(text);
}

/** What the end of a conversation file says: `text` is Claude's last answer, `asks` the sentences
 *  in it that ask the person for something. Null when nothing was said since the person last wrote. */
export function readConversation(tail) {
  let id = null, text = [];
  for (const line of tail.split("\n")) {
    if (!line.includes('"type":"assistant"') && (!line.includes('"type":"user"') || line.includes('"tool_result"'))) continue;
    let entry;
    try { entry = JSON.parse(line); } catch { continue; } // the tail starts inside a line
    if (entry.isSidechain) continue;
    // Answered, even when the turn was interrupted before Claude said anything.
    if (entry.type === "user" && written(entry)) text = [];
    // Claude Code's own notes (an interrupted turn, a local command) aren't an answer.
    if (entry.type !== "assistant" || entry.message?.model === "<synthetic>") continue;
    // An answer is written block by block, one line each, under one message id.
    for (const block of entry.message?.content ?? []) {
      if (block.type !== "text" || !block.text.trim()) continue;
      if (entry.message.id !== id) text = [];
      id = entry.message.id;
      text.push(block.text.trim());
    }
  }
  const said = text.join("\n\n");
  return said ? { text: said, asks: asksOf(said) } : null;
}

/** The prompt a blocked agent shows: what stands under the last line drawn across its screen, or
 *  the end of a screen without one. The conversation file doesn't have it: Claude Code writes a
 *  question with choices there only once it's answered. */
export function promptOf(screen) {
  const lines = screen.split("\n").map((l) => l.trimEnd());
  const under = lines.slice(lines.findLastIndex((l) => /^\s*[─━]{8,}/.test(l)) + 1);
  // Without the frame's own lines and the gaps between.
  const words = (ls) => ls.map((l) => l.replace(/^[│┃]|[│┃]$/g, "").trimEnd()).filter((l) => /[\p{L}\p{N}]/u.test(l));
  const prompt = words(under);
  return (prompt.length ? prompt : words(lines)).slice(-24).join("\n");
}
