$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$BridgeDir = Join-Path $ScriptDir "tsnet-bridge"
$OutDir = Join-Path $ScriptDir "app\libs"
$OutAar = Join-Path $OutDir "tsnetbridge.aar"

New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

Write-Host "==> Checking Go & gomobile..." -ForegroundColor Cyan
if (-not (Get-Command go -ErrorAction SilentlyContinue)) {
    throw "Go belum terpasang. Install Go 1.24+ terlebih dahulu."
}

$GoBin = Join-Path (go env GOPATH) "bin"
if (-not (Get-Command gomobile -ErrorAction SilentlyContinue)) {
    Write-Host "==> Installing gomobile..." -ForegroundColor Cyan
    go install golang.org/x/mobile/cmd/gomobile@latest
    $env:PATH = "$GoBin;$env:PATH"
}

Push-Location $BridgeDir
try {
    Write-Host "==> Tidying Go module dependencies..." -ForegroundColor Cyan
    go get -tool golang.org/x/mobile/cmd/gobind@latest
    go mod tidy
    gomobile init

    Write-Host "==> Building $OutAar (arm64, arm, androidapi=26)..." -ForegroundColor Cyan
    gomobile bind `
        -v `
        -target=android/arm64,android/arm `
        -androidapi 26 `
        -javapkg=com.mylightpanel `
        -o "$OutAar" `
        .
} finally {
    Pop-Location
}

Get-Item $OutAar | Select-Object Name, @{Name='SizeMB';Expression={[math]::Round($_.Length / 1MB, 2)}}
Write-Host "==> Selesai! $OutAar siap dipakai oleh Gradle." -ForegroundColor Green
