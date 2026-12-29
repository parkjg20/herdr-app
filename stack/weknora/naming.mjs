// 산출물 이름: [이슈번호]_(목적)_파일명.확장자
//   [ABC-12]_(HANDOFF)_.md, [ABC-12]_(Git)_develop-재맞춤.md
// 이슈번호는 파일 이름 → 제목 → 상위 폴더 → PR(gh) 순으로 찾는다. 없으면 [PR-번호], 그것도 없으면 [프로젝트]를 쓴다.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

// 목적 분류. 위에서부터 먼저 맞는 것을 쓴다: 파일 이름 → 바로 위 폴더 → 문서 제목.
// drop 은 목적과 겹쳐 파일명에서 뺄 말.
const PURPOSES = [
  { name: "HANDOFF", file: /hand-?off|인수인계|인계/i, drop: /hand-?off/gi },
  { name: "Git", file: /rebase|merge-prep|integrate|conflict|develop-(재)?맞춤|위로$/i, title: /(?!)/, drop: /-report$/gi },
  { name: "확인요청", file: /question|confirm|^DM-|확인-?요청/i, title: /확인 요청/ },
  { name: "리뷰대응", file: /response|reply|after-push|review-fix/i, title: /리뷰.?(반영|보완|대응)|조치 결과/, drop: /-?response(?!\d)|response(?=\d)|^reply$/gi },
  { name: "PR본문", file: /pr\b.*(body|draft)|-body$/i, folder: /^(bodies|pr)$/i, title: /PR 본문/, drop: /-?body$|^pr(?=-(body|draft))/gi },
  { name: "리뷰", file: /review|교차검증/i, folder: /^pr-review$/i, title: /리뷰|교차검증/, drop: /^review-|-review$/gi },
  { name: "Notion", file: /notion/i, folder: /notion/i, title: /(?!)/, drop: /^notion-/gi },
  { name: "Linear", file: /linear|issue-?s?-?draft|(result|investigation|implementation)-comment/i, folder: /linear/i, title: /이슈 초안|게시 초안/, drop: /linear-?(drafts?)?/gi },
  { name: "작업지시", file: /brief|dispatch|rework$|prompt|지시/i, folder: /brief/i, title: /지시서|지시문/ },
  { name: "보고", file: /report|record|screen-check/i, title: /보고/, drop: /-?report$|report(?=\d+$)/gi },
  { name: "설계", file: /design|plan|prd|spec|설계|계획|기획/i, title: /설계|계획|기획/, drop: /^(design|plan)$/gi },
  { name: "가이드", file: /readme|guide|checklist|setup|^agents|^claude$|가이드|체크리스트|규칙/i, title: /가이드|체크리스트|절차|규칙/, drop: /^(\d+-)?readme$|^(agents|claude|guide)$/gi },
  { name: "분석", file: /analysis|assessment|investigation|tuning|survey|threat|-map$|분석|조사/i, title: /분석|조사|사전 검토|판단|메모/ },
  { name: "참고", file: /(?:)/ },
];
// 이슈 접두사는 회사 정보라 저장소가 아니라 config.json 의 issue_keys 에 둔다. 없으면 이슈번호를 찾지 않는다.
const { issue_keys: KEYS = [] } = JSON.parse(fs.readFileSync(new URL("./config.json", import.meta.url), "utf8"));
const ISSUE = new RegExp(`(?<![A-Z])(${KEYS.join("|") || "(?!)"})[-_ ]?(\\d{2,5})(?!\\d)`, "i");

const issueIn = (s) => { const m = s.match(ISSUE); return m && `${m[1].toUpperCase()}-${m[2]}`; };
// pr3650-response, pr-3379-review, 3670-report, review-3650. 날짜(2026-12-15)는 PR 이 아니다.
const prIn = (s) => s.match(/(?:^|[-_])(?:pr|review)[-_ #]*(\d{3,5})(?!\d|-\d\d-\d\d)/i)?.[1] ?? s.match(/^(\d{4})-(?!\d\d(-\d\d)?\b)/)?.[1];

const prCache = new Map();
function issueOfPr(pr, dirs) {
  if (!prCache.has(pr)) {
    let found = null;
    for (const cwd of dirs) {
      const r = spawnSync("gh", ["pr", "view", pr, "--json", "title,headRefName,body", "-q", '.title+"\\n"+.headRefName+"\\n"+.body'], { cwd, encoding: "utf8", windowsHide: true, timeout: 15_000 });
      if (r.status === 0) { found = issueIn(r.stdout); break; }
    }
    prCache.set(pr, found);
  }
  return prCache.get(pr);
}

export function artifactName(abs, title, project, workspace) {
  const ext = path.extname(abs), base = path.basename(abs, ext);
  const parents = path.relative(workspace, path.dirname(abs)).split(path.sep).reverse();
  const bare = base.replace(new RegExp(ISSUE.source, "gi"), "").replace(/^[-_]+|[-_]+$/g, "");
  const purpose = PURPOSES.find((p) => p.name !== "참고" && p.file.test(bare)) ?? PURPOSES.find((p) => p.folder?.test(parents[0])) ??
    PURPOSES.find((p) => (p.title ?? p.file).test(title));

  let id = issueIn(base) ?? issueIn(title) ?? parents.map(issueIn).find(Boolean);
  const pr = prIn(base) ?? title.match(/#(\d{3,5})(?!\d)/)?.[1];
  if (!id && pr) id = issueOfPr(pr, [path.dirname(abs), path.join(workspace, project, project)]) ?? `PR-${pr}`;
  id ??= project;

  const tidy = (s) => s.replace(/[\s_]+/g, "-").replace(/-{2,}/g, "-").replace(/^-|-$/g, "");
  let rest = tidy(base.replace(new RegExp(ISSUE.source, "gi"), (m) => (issueIn(m) === id ? "" : m)));
  rest = tidy(rest.replace(purpose.drop ?? /(?!)/, "").replace(new RegExp(`^${id.split("-").pop()}(?=-|$)`), ""));
  if (!rest && id === project && parents[0] !== project) rest = tidy(parents[0].replace(/^\./, "")); // README 등은 폴더 이름으로 구분
  return `[${id}]_(${purpose.name})_${rest}${ext.toLowerCase()}`;
}
