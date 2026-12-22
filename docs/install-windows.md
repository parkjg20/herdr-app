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

## 5. 실행과 화면 선택

사용자에게 시작 메뉴에서 Herdr를 열어 달라고 한다. 이미 켜져 있었다면 완전히 종료했다가
다시 열어 달라고 한다. 창이 열리면 새 PowerShell에서 포크 기능이 붙은 `classic` 화면을 고른다.
선택은 저장되므로 한 번만 하면 된다.

```powershell
herdr-app do layout.switch --name classic
herdr-app status
```

확인: 현재 레이아웃이 `classic`이고 파일·모드 오류가 없다. 탭 바에 Floorplan 버튼,
창 아래에 사용량 상태 줄이 보인다.

## 6. 보고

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
