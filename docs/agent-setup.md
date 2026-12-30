# 에이전트 환경: WeKnora 스택과 스킬 동기화

이 포크와 함께 쓰는 에이전트 환경을 새 컴퓨터에 맞추는 에이전트를 위한 지침입니다.
앱 설치는 [Windows](install-windows.md), [macOS](install-macos.md), [Linux](install-linux.md)를 먼저 봅니다.

## 규칙

- 단계마다 "확인"을 통과한 뒤 넘어간다. 같은 단계가 두 번 실패하면 멈추고 오류 원문을 보고한다.
- 이 저장소는 공개되어 있다. 스킬 내용, 토큰, 비밀번호, 회사 정보를 여기에 커밋하지 않는다.
- `~/.claude/settings.json`과 `~/.claude/CLAUDE.md`는 덮어쓰지 않고 필요한 항목만 합친다. 고치기 전에 백업한다.
- Windows의 `sh` 블록은 Git Bash에서 실행한다.

## 1. WeKnora 스택

[WeKnora](https://github.com/Tencent/WeKnora)를 로컬 도커에 띄워 세 가지로 쓴다.

| 용도 | 위치 | 채우는 것 |
|---|---|---|
| 에이전트 메모리 검색 | 지식베이스 `claude-memory` | `sync.mjs` (세션 시작 훅) |
| 문서 보관함 | 화면의 산출물(`/platform/artifacts`) | `artifact.mjs` (Stop 훅) |
| 보관한 문서 검색 | 지식베이스 `claude-artifacts` | `artifact.mjs` |

Docker(Compose 포함), Git, Node.js 22 이상이 필요하다. 디스크는 10GB 이상 비워 둔다.

```sh
node stack/weknora/up.mjs --install
```

WeKnora v0.9.1을 `~/workspace/weknora`에 받고(다른 곳은 `WEKNORA_STACK_DIR`), 비밀값을 만들고, 컨테이너를 띄우고,
임베딩 모델(약 1.2GB)과 계정, 지식베이스를 준비한다. 스크립트는 `~/.weknora`에 복사된다.
로그인 정보와 토큰은 `~/.weknora/config.json`에만 있으며 공유하지 않는다.

확인: <http://127.0.0.1:8090/platform/artifacts>에 `config.json`의 계정으로 로그인된다.

### 이미지

기본은 공식 이미지(`wechatopenai/weknora-*`)다. 고친 것은 화면(`frontend`) 하나로, LLM을 연결하지 않은 지식베이스의
카드를 누르면 설정 창 대신 문서 목록이 열리게 한다(`stack/weknora/patches/open-kb-without-llm.patch`). 아직 Docker Hub에 올리지
않아 `--install`에는 들어 있지 않다. 다른 컴퓨터에서는 WeKnora 폴더에서 패치를 적용하고
`docker build -t weknora-ui:v0.9.1-1 frontend/`로 만든 뒤, 그 폴더의 `docker-compose.override.yml`에서 `frontend`에
`image: weknora-ui:v0.9.1-1`을 적는다.

WeKnora를 고칠 일이 생기면 고친 서비스만
개인 Docker Hub에 올리고, `stack/weknora/docker-compose.override.yml`의 그 서비스에 `image:`를 적는다.
태그는 `v0.9.1-1`처럼 바탕 버전에 번호를 붙인다. 이미지에 비밀값과 `.env`를 넣지 않는다.

```yaml
services:
  app:
    image: <Docker Hub 계정>/weknora-app:v0.9.1-1
```

### Herdr와 함께 켜기

따로 할 일이 없다. `~/.weknora/up.mjs`가 있으면 Herdr가 켜질 때 스택을 올리고, 도커가 꺼져 있으면
Docker Desktop부터 켠다. Linux에서는 도커 서비스를 부팅 때 켜 둔다. Herdr를 꺼도 스택은 내리지 않는다.
`WEKNORA_STACK_DIR`로 다른 곳에 설치했다면 Herdr가 읽는 사용자 환경 변수로도 지정한다.

확인: `docker compose stop`으로 스택을 멈추고 Herdr를 다시 열면 `docker ps`에 `WeKnora-app`이 나온다.

### Claude Code에 연결

```sh
node -e 'const c=require(require("os").homedir()+"/.weknora/config.json");const r=require("child_process").spawnSync("claude",["mcp","add","--scope","user","--transport","http","weknora",c.mcp_url,"--header",`"Authorization: Bearer ${c.mcp_token}"`],{shell:true,encoding:"utf8"});process.exit(r.status)'
```

`~/.claude/settings.json`의 `hooks`에 합친다. `<홈>`은 실제 홈 폴더의 절대 경로로 바꾼다(Windows도 `/`를 쓴다).

```json
{
  "SessionStart": [{ "hooks": [{ "type": "command", "command": "node \"<홈>/.weknora/sync.mjs\" --quiet", "timeout": 60 }] }],
  "Stop": [{ "hooks": [{ "type": "command", "command": "node \"<홈>/.weknora/artifact.mjs\" hook", "timeout": 300, "async": true }] }]
}
```

`~/.claude/CLAUDE.md`의 끝에 추가한다.

```markdown
## 문서 보관: WeKnora 산출물
- 작성한 문서는 로컬 파일로만 두지 않고 WeKnora 산출물에도 등록한다. Write·Edit로 쓴 문서는 Stop 훅이 자동으로 등록한다.
- 셸이나 스크립트로 만든 문서는 `node ~/.weknora/artifact.mjs add <파일...>`로 직접 등록한다.
- 임시 폴더, `~/.claude`, `~/.codex`, `changelog.d`는 자동 등록에서 빠진다. 남길 문서는 프로젝트 폴더에 쓴다.
- `.md`에 넣는 스크린샷은 문서 옆 폴더에 저장하고 상대 경로로 연결한다(`![설명](./images/a.png)`). 등록할 때 사본에 이미지를 심으므로 산출물 화면에서도 보인다.
- 지난 작업이나 결정을 물으면 `weknora`의 `search_knowledge`로 먼저 찾는다.
```

확인: `claude mcp get weknora`가 `Connected`이고, 새 세션에서 `.md` 문서를 하나 만들면 산출물 화면에 나온다.
등록에 실패한 기록은 `~/.weknora/artifact.log`에 남는다.

### 산출물 다루기

```sh
node ~/.weknora/artifact.mjs add 보고서.pdf     # 직접 등록
node ~/.weknora/artifact.mjs backfill --dry     # 지난 세션에서 만든 문서 목록만 보기
node ~/.weknora/artifact.mjs backfill           # 그 문서를 모두 등록
node ~/.weknora/artifact.mjs rename 메모.md "[ABC-12]_(분석)_원인.md"   # 산출물 이름을 직접 정하기
```

산출물 이름은 `[이슈번호]_(목적)_파일명`으로 자동으로 붙는다. 예: `[ABC-12]_(HANDOFF)_.md`, `[ABC-12]_(Git)_develop-재맞춤.md`.
로컬 파일 이름은 바꾸지 않는다. 규칙은 `stack/weknora/naming.mjs`에 있고, 고친 뒤 `rename --all`로 다시 적용한다.

- **이슈번호**: 파일 이름, 제목, 상위 폴더, GitHub PR 순으로 찾는다. 없으면 `[PR-번호]`나 `[프로젝트]`를 쓴다.
  찾는 접두사는 `~/.weknora/config.json`에 `"issue_keys": ["ABC"]`처럼 적는다. 저장소에는 적지 않는다.
- **목적**: HANDOFF, Git, 확인요청, 리뷰대응, PR본문, 리뷰, Notion, Linear, 작업지시, 보고, 설계, 가이드, 분석, 참고.
  파일 이름, 폴더, 제목에서 정하고 맞는 것이 없으면 참고로 둔다.
- 이름이 겹치면 `-2`를 붙인다.

- 같은 파일의 내용이 바뀌면 새 버전이 된다. 로컬 파일을 지워도 산출물은 남는다.
- `md`, `html`, `csv`, `txt`만 검색된다. `pdf`와 Office 파일은 보관만 한다.
- WeKnora v0.9.1에는 산출물 업로드 API가 없어 DB와 파일 저장소에 직접 넣는다. 버전을 올릴 때는
  `artifact.mjs add`와 화면의 다운로드·삭제가 되는지 먼저 확인한다.

### 산출물 사용 전후 성능 비교

`~/.weknora/bench-queries.json`에 질문과, 답이 맞다면 검색 결과에 있어야 할 문구(정규식)를 적는다.
문서에만 답이 있는 질문과 메모리로 이미 답할 수 있던 질문을 섞는다. 뒤의 질문은 문서가 늘면서 기존 검색이 나빠지는지 보여 준다.

```json
[{ "group": "문서", "q": "기한 초과 처리는 몇 시에 실행되나?", "answer": "매일 0?6:00" }]
```

```sh
node ~/.weknora/bench.mjs
```

메모리만 검색할 때(전)와 산출물까지 검색할 때(후)의 적중 수, 순위, 응답 시간, 결과 길이를 `~/.weknora/bench-report.md`에 쓰고
`bench-history.jsonl`에 쌓는다. 검색 단계만 재며, 에이전트가 내는 최종 답은 재지 않는다.

## 2. 스킬 동기화

### 공개 플러그인

```sh
claude plugin marketplace add forrestchang/andrej-karpathy-skills
claude plugin marketplace add haydenschmitty/floorplan
claude plugin marketplace add mksglu/context-mode
claude plugin marketplace add LilMGenius/paperthin
claude plugin install andrej-karpathy-skills@karpathy-skills
claude plugin install floorplan@floorplan
claude plugin install context-mode@context-mode
claude plugin install paperthin@paperthin
```

확인: `claude plugin list`에 네 개가 모두 나온다. 바뀐 플러그인은 `claude plugin update <이름>`으로 올린다.

### 직접 만든 스킬

`~/.claude/skills` 폴더 자체를 **비공개** Git 저장소로 쓴다. 링크나 복사 스크립트 없이 `git pull`로 맞춘다.
`synced`(claude.ai가 관리)와 `.trash`는 제외한다.

**처음 한 번, 스킬이 있는 컴퓨터에서:**

```sh
cd ~/.claude/skills
printf '%s\n' /synced/ /.trash/ '*.zip' __pycache__/ .ruff_cache/ node_modules/ '.env*' > .gitignore
echo '* text=auto eol=lf' > .gitattributes   # Windows에서 셸 스크립트가 CRLF로 바뀌지 않게
git init -b main
git add .
git status --short
git grep --cached -nIiE '(password|passwd|비밀번호|secret|token|api[_-]?key)["'\'' ]*[:=]'
```

마지막 두 명령의 결과를 사용자에게 보여 주고 확인을 받는다. 실제 비밀값이 있으면 환경 변수나 로컬 파일로 옮긴 뒤
다시 `git add`한다. 비공개 저장소라도 비밀값은 올리지 않는다.

`git config user.email`이 비어 있으면 커밋이 막힌다. 사용자에게 이름과 이메일을 물어 이 저장소에만 설정한다
(`git config user.name "..."`, `git config user.email "..."`). 다른 컴퓨터에서 커밋할 때도 같다.

```sh
git commit -m "chore: add skills"
gh repo create claude-skills --private --source . --push
gh repo view --json visibility -q .visibility
```

확인: 마지막 명령이 `PRIVATE`를 출력한다.

**다른 컴퓨터에서:**

```sh
mkdir -p ~/.claude/skills && cd ~/.claude/skills
git init -b main
git remote add origin "https://github.com/$(gh api user -q .login)/claude-skills.git"
git fetch origin
git checkout -t origin/main
```

같은 이름의 스킬이 이미 있으면 `checkout`이 덮어쓰지 않고 멈춘다. 사용자에게 보여 주고, 옮기거나 합친 뒤 다시 실행한다.

확인: `git status`가 깨끗하고, 새 Claude Code 세션에서 `/`를 입력하면 스킬이 나온다.

**평소에는** 고친 컴퓨터에서 올리고, 다른 컴퓨터에서 받는다.

```sh
cd ~/.claude/skills && git add . && git commit -m "docs: update skills" && git pull --rebase && git push
cd ~/.claude/skills && git pull --rebase
```

스킬 안의 절대 경로와 셸 명령은 컴퓨터마다 다를 수 있다. 홈 폴더는 `~`나 `$HOME`으로 쓴다.
스킬이 부르는 훅, `settings.json`, `CLAUDE.md`는 함께 옮겨지지 않는다.
