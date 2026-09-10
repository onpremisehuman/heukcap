param(
    [string]$RuntimeRoot = "",
    [string]$CacheRoot = ""
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$scriptRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$repoRoot = [System.IO.Path]::GetFullPath((Join-Path $scriptRoot ".."))
if ([string]::IsNullOrWhiteSpace($RuntimeRoot)) {
    $RuntimeRoot = Join-Path $repoRoot "src-tauri\runtime\windows-x86_64"
}
if ([string]::IsNullOrWhiteSpace($CacheRoot)) {
    $CacheRoot = Join-Path $env:LOCALAPPDATA "heukcap-build-cache\runtime-v1"
}

$runtimeRootFull = [System.IO.Path]::GetFullPath($RuntimeRoot)
$runtimeParentFull = [System.IO.Path]::GetFullPath((Join-Path $repoRoot "src-tauri\runtime"))
$repoPrefix = $repoRoot.TrimEnd([System.IO.Path]::DirectorySeparatorChar) + [System.IO.Path]::DirectorySeparatorChar
if (-not $runtimeRootFull.StartsWith($repoPrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
    throw "RuntimeRoot must stay inside the repository: $runtimeRootFull"
}
if ((Split-Path -Leaf $runtimeRootFull) -ne "windows-x86_64") {
    throw "Refusing to replace an unexpected runtime directory: $runtimeRootFull"
}

$bundleId = "heukcap-windows-runtime-20260830-v2"
$pythonVersion = "3.11.9"
$ffmpegVersion = "8.0.1"
$whisperVersion = "b4938"
$pythonArchiveName = "python-$pythonVersion-embed-amd64.zip"
$ffmpegArchiveName = "ffmpeg-$ffmpegVersion-essentials_build.zip"
$whisperArchiveName = "whisper-bin-x64-$whisperVersion.zip"
$pythonUrl = "https://www.python.org/ftp/python/$pythonVersion/$pythonArchiveName"
$ffmpegUrl = "https://github.com/GyanD/codexffmpeg/releases/download/$ffmpegVersion/$ffmpegArchiveName"
$whisperUrl = "https://github.com/ggml-org/whisper.cpp/releases/download/$whisperVersion/whisper-bin-x64.zip"
$pythonSha256 = "009D6BF7E3B2DDCA3D784FA09F90FE54336D5B60F0E0F305C37F400BF83CFD3B"
$ffmpegSha256 = "E2AAEAA0FDBC397D4794828086424D4AAA2102CEF1FB6874F6FFD29C0B88B673"
$whisperSha256 = "C2A4B60EDB11F7E11A9191FFB50929535527D4D91C9903DBE3E554583BBBC63D"
$requirements = Join-Path $repoRoot "requirements-render-lock.txt"

function Get-VerifiedDownload {
    param(
        [string]$Url,
        [string]$Destination,
        [string]$ExpectedSha256
    )

    if (-not (Test-Path -LiteralPath $Destination)) {
        Write-Host "Downloading $Url"
        Invoke-WebRequest -Uri $Url -OutFile $Destination -UseBasicParsing
    }
    $stream = [System.IO.File]::OpenRead($Destination)
    try {
        $sha256 = [System.Security.Cryptography.SHA256]::Create()
        try {
            $actual = ([System.BitConverter]::ToString($sha256.ComputeHash($stream))).Replace("-", "")
        }
        finally {
            $sha256.Dispose()
        }
    }
    finally {
        $stream.Dispose()
    }
    if ($actual -ne $ExpectedSha256) {
        Remove-Item -LiteralPath $Destination -Force
        throw "SHA-256 mismatch for $Destination. Expected $ExpectedSha256, got $actual"
    }
}

function Test-Runtime {
    param([string]$Root)

    $ffmpeg = Join-Path $Root "ffmpeg.exe"
    $ffprobe = Join-Path $Root "ffprobe.exe"
    $python = Join-Path $Root "python\python.exe"
    $whisper = Join-Path $Root "whisper\whisper-cli.exe"
    foreach ($required in @($ffmpeg, $ffprobe, $python, $whisper, (Join-Path $Root "runtime-manifest.json"))) {
        if (-not (Test-Path -LiteralPath $required)) {
            throw "Bundled runtime file is missing: $required"
        }
    }
    $ffmpegOutput = & $ffmpeg -version 2>&1
    if ($LASTEXITCODE -ne 0) {
        throw "Bundled FFmpeg smoke test failed"
    }
    $ffmpegOutput | Select-Object -First 1
    $ffprobeOutput = & $ffprobe -version 2>&1
    if ($LASTEXITCODE -ne 0) {
        throw "Bundled FFprobe smoke test failed"
    }
    $ffprobeOutput | Select-Object -First 1
    & $python -c "import cv2, numpy, PIL; print('Python runtime OK: cv2=' + cv2.__version__ + ', numpy=' + numpy.__version__ + ', Pillow=' + PIL.__version__)"
    if ($LASTEXITCODE -ne 0) {
        throw "Bundled Python module smoke test failed"
    }
    $whisperStartInfo = [System.Diagnostics.ProcessStartInfo]::new()
    $whisperStartInfo.FileName = $whisper
    $whisperStartInfo.Arguments = "--version"
    $whisperStartInfo.UseShellExecute = $false
    $whisperStartInfo.CreateNoWindow = $true
    $whisperStartInfo.RedirectStandardOutput = $true
    $whisperStartInfo.RedirectStandardError = $true
    $whisperProcess = [System.Diagnostics.Process]::Start($whisperStartInfo)
    $whisperOutput = $whisperProcess.StandardOutput.ReadToEnd()
    $whisperProcess.StandardError.ReadToEnd() | Out-Null
    $whisperProcess.WaitForExit()
    if ($whisperProcess.ExitCode -ne 0) {
        throw "Bundled whisper.cpp smoke test failed"
    }
    $whisperOutput.Trim().Split([Environment]::NewLine) | Select-Object -First 1
}

$existingManifest = Join-Path $runtimeRootFull "runtime-manifest.json"
if (Test-Path -LiteralPath $existingManifest) {
    try {
        $existing = Get-Content -Raw -LiteralPath $existingManifest | ConvertFrom-Json
        if ($existing.bundleId -eq $bundleId) {
            Test-Runtime -Root $runtimeRootFull
            Write-Host "Bundled runtime is already prepared: $runtimeRootFull"
            exit 0
        }
    }
    catch {
        Write-Warning "Existing runtime is incomplete and will be rebuilt: $($_.Exception.Message)"
    }
}

New-Item -ItemType Directory -Force -Path $CacheRoot | Out-Null
$pythonArchive = Join-Path $CacheRoot $pythonArchiveName
$ffmpegArchive = Join-Path $CacheRoot $ffmpegArchiveName
$whisperArchive = Join-Path $CacheRoot $whisperArchiveName
Get-VerifiedDownload -Url $pythonUrl -Destination $pythonArchive -ExpectedSha256 $pythonSha256
Get-VerifiedDownload -Url $ffmpegUrl -Destination $ffmpegArchive -ExpectedSha256 $ffmpegSha256
Get-VerifiedDownload -Url $whisperUrl -Destination $whisperArchive -ExpectedSha256 $whisperSha256

$wheelCache = Join-Path $CacheRoot "wheels"
New-Item -ItemType Directory -Force -Path $wheelCache | Out-Null
$buildPython = (Get-Command python -ErrorAction Stop).Source
& $buildPython -m pip download --disable-pip-version-check --only-binary=:all: --platform win_amd64 --implementation cp --python-version 311 --abi cp311 --require-hashes --dest $wheelCache -r $requirements
if ($LASTEXITCODE -ne 0) {
    throw "Failed to download verified Python wheels"
}

New-Item -ItemType Directory -Force -Path $runtimeParentFull | Out-Null
$staging = Join-Path $runtimeParentFull (".staging-windows-x86_64-" + $PID)
if (Test-Path -LiteralPath $staging) {
    Remove-Item -LiteralPath $staging -Recurse -Force
}
New-Item -ItemType Directory -Force -Path $staging | Out-Null

$pythonRoot = Join-Path $staging "python"
New-Item -ItemType Directory -Force -Path $pythonRoot | Out-Null
Expand-Archive -LiteralPath $pythonArchive -DestinationPath $pythonRoot -Force
$sitePackages = Join-Path $pythonRoot "Lib\site-packages"
New-Item -ItemType Directory -Force -Path $sitePackages | Out-Null
& $buildPython -m pip install --disable-pip-version-check --no-index --find-links $wheelCache --only-binary=:all: --require-hashes --no-deps --target $sitePackages -r $requirements
if ($LASTEXITCODE -ne 0) {
    throw "Failed to install Python wheels into the embedded runtime"
}
[System.IO.File]::WriteAllText(
    (Join-Path $pythonRoot "python311._pth"),
    "python311.zip`r`n.`r`nLib`r`nLib\site-packages`r`nimport site`r`n",
    [System.Text.UTF8Encoding]::new($false)
)

$ffmpegExtract = Join-Path $staging ".ffmpeg-extract"
Expand-Archive -LiteralPath $ffmpegArchive -DestinationPath $ffmpegExtract -Force
$ffmpegBase = Get-ChildItem -LiteralPath $ffmpegExtract -Directory | Select-Object -First 1
if ($null -eq $ffmpegBase) {
    throw "FFmpeg archive layout is not recognized"
}
Copy-Item -LiteralPath (Join-Path $ffmpegBase.FullName "bin\ffmpeg.exe") -Destination (Join-Path $staging "ffmpeg.exe")
Copy-Item -LiteralPath (Join-Path $ffmpegBase.FullName "bin\ffprobe.exe") -Destination (Join-Path $staging "ffprobe.exe")

$whisperExtract = Join-Path $staging ".whisper-extract"
Expand-Archive -LiteralPath $whisperArchive -DestinationPath $whisperExtract -Force
$whisperRelease = Join-Path $whisperExtract "Release"
if (-not (Test-Path -LiteralPath (Join-Path $whisperRelease "whisper-cli.exe"))) {
    throw "whisper.cpp archive layout is not recognized"
}
$whisperRoot = Join-Path $staging "whisper"
New-Item -ItemType Directory -Force -Path $whisperRoot | Out-Null
Copy-Item -LiteralPath (Join-Path $whisperRelease "whisper-cli.exe") -Destination $whisperRoot
Copy-Item -LiteralPath (Join-Path $whisperRelease "whisper.dll") -Destination $whisperRoot
Copy-Item -LiteralPath (Join-Path $whisperRelease "ggml.dll") -Destination $whisperRoot
Copy-Item -LiteralPath (Join-Path $whisperRelease "ggml-base.dll") -Destination $whisperRoot
Get-ChildItem -LiteralPath $whisperRelease -Filter "ggml-cpu-*.dll" | Copy-Item -Destination $whisperRoot

$licenses = Join-Path $staging "licenses"
New-Item -ItemType Directory -Force -Path $licenses | Out-Null
Copy-Item -LiteralPath (Join-Path $pythonRoot "LICENSE.txt") -Destination (Join-Path $licenses "Python-3.11.9-LICENSE.txt")
Copy-Item -LiteralPath (Join-Path $ffmpegBase.FullName "LICENSE") -Destination (Join-Path $licenses "FFmpeg-build-LICENSE.txt")
Copy-Item -LiteralPath (Join-Path $repoRoot "third_party\whisper.cpp-LICENSE.txt") -Destination (Join-Path $licenses "whisper.cpp-MIT-LICENSE.txt")
Remove-Item -LiteralPath $ffmpegExtract -Recurse -Force
Remove-Item -LiteralPath $whisperExtract -Recurse -Force

$manifest = [ordered]@{
    bundleId = $bundleId
    architecture = "x86_64-pc-windows-msvc"
    python = [ordered]@{
        version = $pythonVersion
        archive = $pythonArchiveName
        sha256 = $pythonSha256
        packages = [ordered]@{
            numpy = "2.2.6"
            opencvPythonHeadless = "4.13.0.90"
            Pillow = "12.1.0"
        }
    }
    ffmpeg = [ordered]@{
        version = $ffmpegVersion
        archive = $ffmpegArchiveName
        sha256 = $ffmpegSha256
    }
    whisperCpp = [ordered]@{
        version = $whisperVersion
        archive = $whisperArchiveName
        sha256 = $whisperSha256
        modelBundled = $false
    }
}
$manifestJson = $manifest | ConvertTo-Json -Depth 8
[System.IO.File]::WriteAllText(
    (Join-Path $staging "runtime-manifest.json"),
    $manifestJson,
    [System.Text.UTF8Encoding]::new($false)
)
Test-Runtime -Root $staging

if (Test-Path -LiteralPath $runtimeRootFull) {
    Remove-Item -LiteralPath $runtimeRootFull -Recurse -Force
}
Move-Item -LiteralPath $staging -Destination $runtimeRootFull
Write-Host "Prepared self-contained Windows runtime: $runtimeRootFull"
