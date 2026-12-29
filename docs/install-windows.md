# Herdr 포크 설치: Windows x64

새 컴퓨터에 이 포크를 설치하는 에이전트를 위한 지침입니다.
다른 플랫폼은 [macOS](install-macos.md), [Linux](install-linux.md)를 봅니다.

## 규칙

- PowerShell에서 순서대로 실행하고, 단계마다 "확인"을 통과한 뒤 넘어간다.
- 공식 앱 설치 스크립트(`app/install.ps1`)는 쓰지 않는다. 포크가 아닌 공식 빌드가 설치된다.
- 실행 중인 Herdr나 herdr-core를 종료하지 않는다.
- 관리자 승인 창이 뜨면 사용자에게 승인을 요청한다.
- 같은 단계가 두 번 실패하면 멈추고 오류 원문을 보고한다.

## 1. 저장소 받기

Git이 없으면 설치하고 새 PowerShell을 연다.

```powershell
winget install --id Git.Git --exact --accept-source-agreements --accept-package-agreements
```

```powershell
New-Item -ItemType Directory -Force "$env:USERPROFILE\workspace" | Out-Null
cd "$env:USERPROFILE\workspace"
git -c core.longpaths=true clone --branch custom --recurse-submodules https://github.com/parkjg20/herdr-app.git
cd herdr-app
git config core.longpaths true
```

인증을 요구하면 사용자에게 GitHub 로그인을 요청한다.
서브모듈만 실패했으면 `git submodule update --init --depth 1`을 실행한다.

확인: `git branch --show-current`가 `custom`이고, `git submodule status`의 줄이 `-`로 시작하지 않는다.

## 2. 빌드 도구

이미 있는 도구는 건너뛴다. Zig는 0.16.0, Rust는 1.95.0이어야 한다.

```powershell
winget install --id Microsoft.VisualStudio.2022.BuildTools --exact --accept-source-agreements --accept-package-agreements --override "--wait --passive --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"
winget install --id Rustlang.Rustup --exact --accept-package-agreements
winget install --id zig.zig --exact --version 0.16.0 --accept-package-agreements
winget install --id LLVM.LLVM --exact --accept-package-agreements
winget install --id Casey.Just --exact --accept-package-agreements
```

새 PowerShell을 열고 저장소 폴더에서 실행한다.

```powershell
rustup toolchain install 1.95.0
rustup override set 1.95.0
$env:LIBCLANG_PATH = "C:\Program Files\LLVM\bin"
```

확인: `rustc --version`은 1.95.0, `zig version`은 0.16.0이고, `just --version`이 출력되며,
`Test-Path "$env:LIBCLANG_PATH\libclang.dll"`은 `True`다.

## 3. herdr-core

없을 때만 설치한다. 이미 있으면 그대로 두고, 버전이 맞지 않으면 앱의 안내를 따른다.

```powershell
$core = "$env:LOCALAPPDATA\Programs\herdr-core\herdr-core.exe"
if (-not (Test-Path $core) -and -not (Get-Command herdr-core -ErrorAction SilentlyContinue)) {
    irm https://releases.herdr.dev/core/install.ps1 | iex
}
```

확인: 새 PowerShell에서 `herdr-core --version`이 출력된다.

## 4. 앱 빌드와 응용프로그램 등록

2단계에서 `LIBCLANG_PATH`를 설정한 창의 저장소 폴더에서 실행한다.

```powershell
just install
```

처음에는 전체를 컴파일하므로 오래 걸린다. 이 명령이 빌드, 설치, 시작 메뉴 등록,
사용자 PATH 추가, "설치된 앱" 등록까지 한다.

확인: 두 줄 모두 `True`다.

```powershell
Test-Path "$env:LOCALAPPDATA\Programs\herdr-app\herdr-app.exe"
Test-Path "$([Environment]::GetFolderPath('Programs'))\Herdr.lnk"
```

## 5. 실행과 확인

사용자에게 시작 메뉴에서 Herdr를 열어 달라고 한다. 이미 켜져 있었다면 완전히 종료했다가
다시 열어 달라고 한다. 창이 열리면 새 PowerShell에서 상태를 확인한다.

```powershell
herdr-app status
```

확인: 현재 레이아웃이 `main`이고 파일·모드 오류가 없다. 탭 바에 Floorplan 버튼,
창 아래에 사용량 상태 줄이 보인다. 사용자가 예전 화면을 원하면
`herdr-app do layout.switch --name classic`으로 바꾼다. 선택은 저장된다.

## 6. 에이전트 기본 브라우저 (Obscura)

에이전트가 Chrome 대신 먼저 쓸 헤드리스 브라우저 [Obscura](https://github.com/h4ckf0r0day/obscura)를 설치한다.
Herdr 실행에는 필요 없으므로, 실패하면 건너뛰고 보고한다.

확인한 환경: 2026-12-28, Windows 11, v0.3.0.

설치하기 전에 [최신 릴리스](https://github.com/h4ckf0r0day/obscura/releases/latest)를 확인한다. 아래보다 새 버전이면
`$version`을 바꿔 설치한다. "확인"까지 통과하면 이 절을 실제로 동작한 버전과 명령으로 고치고,
"확인한 환경" 줄에 날짜, OS, 버전을 적는다. 새 버전이 실패하면 적혀 있던 버전으로 되돌리고 보고한다.
고친 문서의 커밋과 push는 사용자에게 묻는다.

업데이트할 때 파일이 사용 중이라고 나오면 Obscura를 쓰는 세션을 닫아 달라고 사용자에게 요청한다.

```powershell
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
$version = "v0.3.0"
$zip = "obscura-x86_64-windows.zip"
$base = "https://github.com/h4ckf0r0day/obscura/releases/download/$version"
$dir = "$env:LOCALAPPDATA\Programs\obscura"
$tmp = "$env:TEMP\obscura-$version"
New-Item -ItemType Directory -Force $tmp, "$dir\fonts" | Out-Null
Invoke-WebRequest "$base/$zip" -OutFile "$tmp\$zip"
Invoke-WebRequest "$base/SHA256SUMS" -OutFile "$tmp\SHA256SUMS"
$want = ((Select-String -Path "$tmp\SHA256SUMS" -Pattern "\s\*?$([regex]::Escape($zip))$").Line -split "\s+")[0]
if ((Get-FileHash "$tmp\$zip").Hash -ne $want) { throw "체크섬이 다르다" }
Expand-Archive "$tmp\$zip" $dir -Force
Copy-Item "$env:WINDIR\Fonts\malgun*.ttf" "$dir\fonts"
```

Obscura는 시스템 글꼴을 읽지 않는다. `fonts` 폴더를 지정하지 않으면 화면 캡처의 한글이 네모로 나온다.

설치된 에이전트에만 등록한다. `--allow-private-network`는 로컬 개발 서버(`localhost`)를 열 때 필요하며,
사내망 주소 접근도 함께 허용한다. 필요 없으면 뺀다.

```powershell
$dir = "$env:LOCALAPPDATA\Programs\obscura"
claude mcp add --scope user obscura -- "$dir\obscura.exe" mcp --allow-private-network --font-dir "$dir\fonts"
codex mcp add obscura -- "$dir\obscura.exe" mcp --allow-private-network --font-dir "$dir\fonts"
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

```powershell
git fetch origin
git status --short
git log --oneline '@{upstream}..HEAD'
```

- 두 번째와 세 번째 명령의 출력이 비어 있으면 `git reset --hard origin/custom`과
  `git submodule update --init`을 실행하고 4단계로 간다.
- 출력이 있으면 멈추고 사용자에게 보여 준다. 원격 이력이 바뀌었다면 이전 원격 커밋도
  로컬 커밋처럼 나올 수 있으므로, 버려도 되는지 확인을 받는다.
