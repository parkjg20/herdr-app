# Herdr 포크 설치: macOS

새 Mac에 이 포크를 설치하는 에이전트를 위한 지침입니다. Apple Silicon과 Intel을 다룹니다.
다른 플랫폼은 [Windows](install-windows.md), [Linux](install-linux.md)를 봅니다.

> 저장소의 설치 스크립트와 CI 설정을 근거로 썼고, 실제 기기에서 처음부터 실행해 보지는 않았다.
> 지침과 다르게 동작한 부분은 보고에 적는다.

## 규칙

- 터미널에서 순서대로 실행하고, 단계마다 "확인"을 통과한 뒤 넘어간다.
- 공식 앱 설치 방법(`app/install.sh`, Homebrew의 `herdr-app`, `Herdr.dmg`)은 쓰지 않는다. 포크가 아닌 공식 빌드가 설치된다.
- 실행 중인 Herdr나 herdr-core를 종료하지 않는다.
- 관리자 암호가 필요하면 사용자에게 직접 입력을 요청한다.
- 같은 단계가 두 번 실패하면 멈추고 오류 원문을 보고한다.

## 1. 저장소 받기

Git과 C 컴파일러가 들어 있는 Command Line Tools부터 확인한다.

```sh
xcode-select -p || xcode-select --install
```

설치 창이 뜨면 사용자에게 완료해 달라고 하고, 끝난 뒤 이어 간다.

```sh
mkdir -p ~/workspace && cd ~/workspace
git clone --branch custom --recurse-submodules https://github.com/parkjg20/herdr-app.git
cd herdr-app
```

인증을 요구하면 사용자에게 GitHub 로그인을 요청한다.
서브모듈만 실패했으면 `git submodule update --init --depth 1`을 실행한다.

확인: `git branch --show-current`가 `custom`이고, `git submodule status`의 줄이 `-`로 시작하지 않는다.

## 2. 빌드 도구

Rust는 1.95.0이어야 한다. `rustup`이 없으면 먼저 설치한다.

```sh
command -v rustup || curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y
. "$HOME/.cargo/env"
rustup toolchain install 1.95.0
rustup override set 1.95.0
```

Zig는 0.16.0이어야 한다. 패키지 관리자는 다른 버전을 줄 수 있으므로 공식 파일을 받는다.

```sh
case "$(uname -m)" in
  arm64) arch=aarch64 sum=b23d70deaa879b5c2d486ed3316f7eaa53e84acf6fc9cc747de152450d401489 ;;
  x86_64) arch=x86_64 sum=0387557ed1877bc6a2e1802c8391953baddba76081876301c522f52977b52ba7 ;;
  *) echo "지원하지 않는 CPU: $(uname -m)" ;;
esac
name=zig-$arch-macos-0.16.0
curl -fL "https://ziglang.org/download/0.16.0/$name.tar.xz" -o "/tmp/$name.tar.xz"
echo "$sum  /tmp/$name.tar.xz" | shasum -a 256 -c - &&
  mkdir -p ~/.local/opt && tar -xJf "/tmp/$name.tar.xz" -C ~/.local/opt
export PATH="$HOME/.local/opt/$name:$HOME/.local/bin:$PATH"
```

확인: `rustc --version`은 1.95.0, `zig version`은 0.16.0이다.

## 3. herdr-core

없을 때만 설치한다. 이미 있으면 그대로 두고, 버전이 맞지 않으면 앱의 안내를 따른다.

```sh
if [ ! -e ~/.local/bin/herdr-core ] && ! command -v herdr-core >/dev/null; then
  curl -fsSL https://releases.herdr.dev/core/install.sh | sh
fi
```

확인: `herdr-core --version`이 출력된다.

## 4. 앱 빌드와 응용프로그램 등록

2단계에서 PATH를 설정한 터미널의 저장소 폴더에서 실행한다.

```sh
bash scripts/install-macos
```

처음에는 전체를 컴파일하므로 오래 걸린다. 이 스크립트가 빌드, `~/Applications/Herdr.app` 생성,
서명(로컬용), 응용프로그램 등록, `~/.local/bin/herdr-app` 연결까지 한다.

확인: 두 명령 모두 오류 없이 끝난다.

```sh
codesign --verify ~/Applications/Herdr.app
test -x ~/.local/bin/herdr-app
```

새 터미널에서도 `herdr-app`과 `herdr-core`를 쓰려면 `~/.local/bin`이 PATH에 있어야 한다.
없으면 사용자에게 알리고 `~/.zshrc`에 `export PATH="$HOME/.local/bin:$PATH"`를 추가한다.

## 5. 실행과 확인

사용자에게 Finder의 홈 폴더 > 응용 프로그램(`~/Applications`)이나 Spotlight에서 Herdr를 열어 달라고 한다. 이미 켜져 있었다면 완전히 종료했다가
다시 열어 달라고 한다. 창이 열리면 상태를 확인한다.

```sh
herdr-app status
```

확인: 현재 레이아웃이 `main`이고 파일·모드 오류가 없다. 탭 바에 Floorplan 버튼,
창 아래에 사용량 상태 줄이 보인다. 사용자가 예전 화면을 원하면
`herdr-app do layout.switch --name classic`으로 바꾼다. 선택은 저장된다.

## 6. 에이전트 기본 브라우저 (Obscura)

에이전트가 Chrome 대신 먼저 쓸 헤드리스 브라우저 [Obscura](https://github.com/h4ckf0r0day/obscura)를 설치한다.
Herdr 실행에는 필요 없으므로, 실패하면 건너뛰고 보고한다.

확인한 환경: 없음. 공식 설치 문서를 근거로 썼고, 실제 Mac에서 실행해 보지 않았다.

설치하기 전에 [최신 릴리스](https://github.com/h4ckf0r0day/obscura/releases/latest)를 확인한다. 아래보다 새 버전이면
`version`을 바꿔 설치한다. "확인"까지 통과하면 이 절을 실제로 동작한 버전과 명령으로 고치고,
"확인한 환경" 줄에 날짜, OS, 버전을 적는다. 새 버전이 실패하면 적혀 있던 버전으로 되돌리고 보고한다.
고친 문서의 커밋과 push는 사용자에게 묻는다.

```sh
version=v0.3.0
case "$(uname -m)" in
  arm64|aarch64) arch=aarch64 ;;
  x86_64) arch=x86_64 ;;
  *) echo "지원하지 않는 CPU: $(uname -m)" ;;
esac
file=obscura-$arch-macos.tar.gz
base=https://github.com/h4ckf0r0day/obscura/releases/download/$version
dir="$HOME/.local/opt/obscura"
mkdir -p "$dir/fonts"
curl -fL "$base/$file" -o "/tmp/$file"
curl -fL "$base/SHA256SUMS" -o /tmp/obscura-SHA256SUMS
(cd /tmp && grep " $file\$" obscura-SHA256SUMS | shasum -a 256 -c -) && tar -xzf "/tmp/$file" -C "$dir"
cp /System/Library/Fonts/AppleSDGothicNeo.ttc "$dir/fonts/"
"$dir/obscura" --version
```

Gatekeeper가 실행을 막으면 체크섬이 맞는지 다시 확인하고, 사용자에게 알린 뒤 격리 표시를 지운다.

```sh
xattr -d com.apple.quarantine "$HOME/.local/opt/obscura/obscura" "$HOME/.local/opt/obscura/obscura-worker"
```

Obscura는 시스템 글꼴을 읽지 않는다. `fonts` 폴더를 지정하지 않으면 화면 캡처의 한글이 네모로 나온다.

설치된 에이전트에만 등록한다. `--allow-private-network`는 로컬 개발 서버(`localhost`)를 열 때 필요하며,
사내망 주소 접근도 함께 허용한다. 필요 없으면 뺀다.

```sh
dir="$HOME/.local/opt/obscura"
claude mcp add --scope user obscura -- "$dir/obscura" mcp --allow-private-network --font-dir "$dir/fonts"
codex mcp add obscura -- "$dir/obscura" mcp --allow-private-network --font-dir "$dir/fonts"
```

등록만으로는 기본값이 되지 않는다. 사용자에게 알리고 `~/.claude/CLAUDE.md`와 `~/.codex/AGENTS.md`의 끝에 추가한다.

```markdown
## 기본 브라우저: Obscura
- 브라우저 작업은 Chrome보다 `obscura` MCP 서버의 `browser_*` 도구를 먼저 쓴다. `mcp__claude-in-chrome__*`부터 쓰라는 지침보다 우선한다.
- Chrome은 사용자가 요청했을 때, 로그인된 세션이나 열린 탭이 필요할 때, Obscura가 실패하거나 화면을 잘못 그릴 때만 쓰고 이유를 알린다.
- WebSocket과 SSE는 연결된 것처럼 보이지만 데이터가 오가지 않는다(v0.3.0). 실시간 갱신, 스트리밍 응답, 영상·음성, WebGL, 서비스 워커를 확인할 때는 처음부터 Chrome을 쓴다.
- 배치가 Chrome과 다를 수 있으므로 픽셀 단위 UI 확인과 최종 캡처는 Chrome으로 한다.
```

확인: `claude mcp get obscura`가 `Connected`이고 `codex mcp get obscura`가 `enabled: true`다.
새 세션에 "브라우저로 https://react.dev/ 의 h1을 알려줘"라고 하면 `obscura` 도구를 쓴다.
처음 쓸 때 도구 승인을 물을 수 있다.

## 7. WeKnora 스택과 스킬

[에이전트 환경](agent-setup.md)을 따라 문서 보관·검색용 WeKnora 스택과 스킬을 설치한다.
Herdr 실행에는 필요 없으므로, 실패하면 건너뛰고 보고한다.

## 8. 보고

단계별 확인 결과, 설치한 도구의 버전, 건너뛴 단계, 남은 문제를 보고한다.

## 이미 설치한 컴퓨터를 업데이트할 때

`custom`은 upstream 릴리스 위로 rebase되어 이력이 바뀔 수 있다. 저장소 폴더에서 로컬 작업부터 확인한다.

```sh
git fetch origin
git status --short
git log --oneline '@{upstream}..HEAD'
```

- 두 번째와 세 번째 명령의 출력이 비어 있으면 `git reset --hard origin/custom`과
  `git submodule update --init`을 실행하고, 2단계의 PATH를 설정한 뒤 4단계로 간다.
- 출력이 있으면 멈추고 사용자에게 보여 준다. 원격 이력이 바뀌었다면 이전 원격 커밋도
  로컬 커밋처럼 나올 수 있으므로, 버려도 되는지 확인을 받는다.
