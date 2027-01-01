# Install or update hcodex (Windows x64) from the GitHub Releases of hiepnhoc/codex.
#
#   irm https://github.com/hiepnhoc/codex/releases/latest/download/install.ps1 | iex
#
#   $env:HCODEX_RELEASE = "0.1.0"      install a specific version instead of latest
#   $env:HCODEX_INSTALL_DIR = "..."    where the binaries go (default %USERPROFILE%\.hcodex\bin)
#   $env:HCODEX_BACKUP_DIR = "..."     where the old binaries are kept; HCODEX_NO_BACKUP=1 to skip
#   $env:HCODEX_BASE_URL = "..."       download <asset> and <asset>.sha256 from this URL instead of
#                                      GitHub (a mirror, a local test server); HCODEX_RELEASE is ignored
#   $env:HCODEX_NO_PATH_UPDATE = "1"   do not add the install folder to the user PATH
#   $env:HCODEX_DRY_RUN = "1"          print the URL that would be downloaded and stop
#
# Binaries land in %USERPROFILE%\.hcodex\bin, which is added to the user PATH.
# The previous binaries are kept in %USERPROFILE%\.hcodex\backup. Works in
# Windows PowerShell 5.1 and PowerShell 7.

# Everything below runs in a scope of its own: `& {` here, closed on the last line. Under
# `irm | iex` this script runs in the user's own session, and "Stop" set there would stay for the
# rest of that session, with every variable and function of the script.
& {
$ErrorActionPreference = "Stop"
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

$Repo = "hiepnhoc/codex"
$Release = if ([string]::IsNullOrWhiteSpace($env:HCODEX_RELEASE)) { "latest" } else { $env:HCODEX_RELEASE }
$HcodexHome = Join-Path $env:USERPROFILE ".hcodex"
$InstallDir = if ([string]::IsNullOrWhiteSpace($env:HCODEX_INSTALL_DIR)) { Join-Path $HcodexHome "bin" } else { $env:HCODEX_INSTALL_DIR }
# HCODEX_BACKUP_DIR: where the previous binaries are copied (default %USERPROFILE%\.hcodex\backup).
# HCODEX_NO_BACKUP=1 skips the copy: the install is a ~500 MB write and a nearly full C: cannot hold two.
$BackupDir = if ([string]::IsNullOrWhiteSpace($env:HCODEX_BACKUP_DIR)) { Join-Path $HcodexHome "backup" } else { $env:HCODEX_BACKUP_DIR }
$NoBackup = ($env:HCODEX_NO_BACKUP -eq "1")
$NoPathUpdate = ($env:HCODEX_NO_PATH_UPDATE -eq "1")
$Binaries = @("hcodex", "codex-code-mode-host", "codex-windows-sandbox-setup", "codex-windows-sandbox-service", "codex-command-runner")

function Step([string]$Message) { Write-Host "==> $Message" }

# Windows PowerShell 5.1 turns a line on a program's stderr into an error, and "Stop" would end
# the install on it: hcodex prints a warning there when it cannot create its PATH aliases.
function Get-HcodexVersion([string]$Exe) {
    $ErrorActionPreference = "Continue"
    (& $Exe --version 2>$null | Out-String).Trim()
}

$arch = $env:PROCESSOR_ARCHITEW6432
if (-not $arch) { $arch = $env:PROCESSOR_ARCHITECTURE }
switch ($arch) {
    "AMD64" { $Target = "x86_64-pc-windows-msvc" }
    "ARM64" { throw "no hcodex build for Windows ARM64 yet; build from source (HCODEX.md)" }
    default { throw "unsupported architecture $arch" }
}

$Asset = "hcodex-$Target.zip"
if ($Release -eq "latest") {
    $Base = "https://github.com/$Repo/releases/latest/download"
} elseif ($Release.StartsWith("hcodex-v")) {
    $Base = "https://github.com/$Repo/releases/download/$Release"
} else {
    $Base = "https://github.com/$Repo/releases/download/hcodex-v$($Release.TrimStart('v'))"
}
if (-not [string]::IsNullOrWhiteSpace($env:HCODEX_BASE_URL)) { $Base = $env:HCODEX_BASE_URL.TrimEnd('/') }
if ($env:HCODEX_DRY_RUN -eq "1") {
    Step "dry run: would download $Base/$Asset"
    return
}

$Tmp = Join-Path ([System.IO.Path]::GetTempPath()) ("hcodex-install-" + [System.Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $Tmp | Out-Null
# The progress bar of Invoke-WebRequest makes a 60 MB download take minutes in PowerShell 5.1.
# Put back at the end: under `irm | iex` this script runs in the user's own session.
$OldProgress = $ProgressPreference
$ProgressPreference = "SilentlyContinue"
try {
    Step "download $Base/$Asset"
    $ZipPath = Join-Path $Tmp $Asset
    Invoke-WebRequest -UseBasicParsing -Uri "$Base/$Asset" -OutFile $ZipPath
    Invoke-WebRequest -UseBasicParsing -Uri "$Base/$Asset.sha256" -OutFile "$ZipPath.sha256"

    Step "verify checksum"
    $Expected = ((Get-Content -LiteralPath "$ZipPath.sha256" -Raw).Trim() -split '\s+')[0].ToLowerInvariant()
    $Actual = (Get-FileHash -LiteralPath $ZipPath -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($Expected -ne $Actual) { throw "sha256 mismatch: expected $Expected got $Actual" }

    Step "extract"
    $Extract = Join-Path $Tmp "x"
    Expand-Archive -LiteralPath $ZipPath -DestinationPath $Extract -Force
    foreach ($b in $Binaries) {
        if (-not (Test-Path -LiteralPath (Join-Path $Extract "$b.exe"))) { throw "archive is missing $b.exe" }
    }
    $NewVersion = Get-HcodexVersion (Join-Path $Extract "hcodex.exe")
    if (-not $NewVersion) { throw "downloaded hcodex.exe does not run" }

    New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null

    # Leftovers from a previous update (an .old is a renamed, then-running exe). One that is
    # still running stays, whatever its session: this update uses a name of its own.
    Get-ChildItem -LiteralPath $InstallDir -Filter "*.old" -ErrorAction SilentlyContinue | ForEach-Object {
        Remove-Item -LiteralPath $_.FullName -Force -ErrorAction SilentlyContinue
    }

    $CurrentExe = Join-Path $InstallDir "hcodex.exe"
    if ((Test-Path -LiteralPath $CurrentExe) -and -not $NoBackup) {
        $OldVersion = try { Get-HcodexVersion $CurrentExe } catch { "unknown" }
        Step "backup current ($OldVersion) -> $BackupDir"
        New-Item -ItemType Directory -Force -Path $BackupDir | Out-Null
        foreach ($b in $Binaries) {
            $src = Join-Path $InstallDir "$b.exe"
            if (Test-Path -LiteralPath $src) { Copy-Item -LiteralPath $src -Destination (Join-Path $BackupDir "$b.exe") -Force }
        }
    }

    Step "install -> $InstallDir"
    $Stamp = [System.Guid]::NewGuid().ToString("N").Substring(0, 8)
    $Replaced = @()
    try {
        foreach ($b in $Binaries) {
            $dest = Join-Path $InstallDir "$b.exe"
            if (Test-Path -LiteralPath $dest) {
                # A running exe cannot be overwritten but can be renamed; this is
                # what happens when hcodex itself launches the update.
                Move-Item -LiteralPath $dest -Destination "$dest.$Stamp.old"
                $Replaced += $dest
            }
            Move-Item -LiteralPath (Join-Path $Extract "$b.exe") -Destination $dest -Force
        }
    } catch {
        # The five programs belong together: put back the ones already replaced.
        foreach ($dest in $Replaced) {
            Move-Item -LiteralPath "$dest.$Stamp.old" -Destination $dest -Force -ErrorAction SilentlyContinue
        }
        throw
    }
    Get-ChildItem -LiteralPath $InstallDir -Filter "*.old" -ErrorAction SilentlyContinue | ForEach-Object {
        Remove-Item -LiteralPath $_.FullName -Force -ErrorAction SilentlyContinue
    }
    Get-ChildItem -LiteralPath $HcodexHome -Filter "models_cache*.json" -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue

    # User PATH (persistent) + this session.
    $UserPath = [Environment]::GetEnvironmentVariable("Path", "User")
    $segments = @()
    if ($UserPath) { $segments = $UserPath.Split(";", [System.StringSplitOptions]::RemoveEmptyEntries) }
    $onPath = $false
    foreach ($s in $segments) { if ($s.TrimEnd('\') -ieq $InstallDir.TrimEnd('\')) { $onPath = $true } }
    if (-not $onPath -and -not $NoPathUpdate) {
        [Environment]::SetEnvironmentVariable("Path", (($segments + $InstallDir) -join ";"), "User")
        Step "added $InstallDir to the user PATH (open a new terminal to pick it up)"
    }
    if (-not (($env:Path -split ";") -contains $InstallDir)) { $env:Path = "$InstallDir;$env:Path" }

    Step "installed $NewVersion"
    Write-Host "    $CurrentExe"
    Write-Host "    hooks and scripts of the harness are bash: install Git for Windows so 'bash' is on PATH."
} finally {
    $ProgressPreference = $OldProgress
    Remove-Item -LiteralPath $Tmp -Recurse -Force -ErrorAction SilentlyContinue
}
}
