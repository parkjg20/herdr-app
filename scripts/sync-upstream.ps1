# Moves this fork's own commits onto the latest upstream release, then builds and installs it.
# Usage: scripts\sync-upstream.ps1 [-Tag v0.1.17] [-NoInstall]
param([string]$Tag, [switch]$NoInstall)
$ErrorActionPreference = "Stop"
Push-Location "$PSScriptRoot\.."
try {
    if (git status --porcelain --untracked-files=no) { throw "Commit or stash your changes first." }
    git fetch upstream --tags --prune
    if ($LASTEXITCODE) { throw "git fetch upstream failed." }
    if (-not $Tag) { $Tag = git tag --list "v*" --sort=-v:refname | Select-Object -First 1 }
    # Where our commits currently start: the newest upstream commit under HEAD.
    $base = git merge-base HEAD upstream/master
    git merge-base --is-ancestor $Tag $base
    if (-not $LASTEXITCODE) {
        Write-Host "Already on $Tag or newer (base $(git describe --tags $base))."
    } else {
        Write-Host "Rebasing $(git rev-list --count "$base..HEAD") commit(s) onto $Tag..."
        # rerere replays conflict resolutions recorded in earlier syncs.
        git -c rerere.enabled=true -c rerere.autoUpdate=true rebase --onto $Tag $base
        if ($LASTEXITCODE) { throw "Rebase stopped on a conflict: resolve, 'git rebase --continue', then rerun." }
    }
    git submodule update --init --depth 1
    if ($LASTEXITCODE) { throw "git submodule update failed." }
    if (-not $NoInstall) {
        # Build needs: cargo, Zig (version pinned in .github/workflows/ci.yml) and libclang.
        $env:Path += ";$env:USERPROFILE\.cargo\bin"
        if (-not $env:ZIG) {
            $zig = Get-ChildItem "$env:LOCALAPPDATA\Microsoft\WinGet\Packages\zig.zig*" -Recurse -Filter zig.exe -ErrorAction SilentlyContinue | Select-Object -First 1
            if ($zig) { $env:ZIG = $zig.FullName }
        }
        if (-not $env:LIBCLANG_PATH) { $env:LIBCLANG_PATH = "C:\Program Files\LLVM\bin" }
        & "$PSScriptRoot\install-windows.ps1"
        Write-Host "Installed. Quit and reopen Herdr; push with: git push --force-with-lease origin HEAD"
    }
} finally {
    Pop-Location
}
