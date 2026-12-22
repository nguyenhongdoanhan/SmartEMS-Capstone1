<#
.SYNOPSIS
  Generates the two role-locked apps (caller-app, driver-app) from the shared source.

.DESCRIPTION
  mobile-app/src is the ONE place the mobile code is written and tested. caller-app/ and
  driver-app/ are the same code with one file different, src/config/appRole.js, which
  locks the build to a single role (the login rejects the other kind of account).

  Run this after you change anything in mobile-app/src:

      powershell -File tools/sync_mobile_apps.ps1

  What it does for each app:
    - mirrors mobile-app/src into <app>/src   (anything else in <app>/src is deleted)
    - writes <app>/src/config/appRole.js with the app's role
    - copies App.js, index.js, metro.config.js
    - writes package.json from mobile-app's (same dependencies) with the app's name
    - writes .env.example, and .env if the app has none (copied from mobile-app/.env)
  It never touches <app>/app.json, <app>/assets or <app>/node_modules.

  Run `npm install` inside an app after its package.json changed.
#>
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$m = Join-Path $root "mobile-app"
$utf8 = New-Object System.Text.UTF8Encoding $false

$apps = @(
  @{ dir = "caller-app"; role = "caller"; pkg = "smartems-caller"; title = "SmartEMS Caller"; port = 8082 },
  @{ dir = "driver-app"; role = "driver"; pkg = "smartems-driver"; title = "SmartEMS Driver"; port = 8083 }
)

foreach ($a in $apps) {
  $dst = Join-Path $m $a.dir
  Write-Host "`n== $($a.dir)  (role = $($a.role)) ==" -ForegroundColor Cyan
  if (-not (Test-Path $dst)) { New-Item -ItemType Directory -Path $dst | Out-Null }

  # 1. source mirror
  robocopy (Join-Path $m "src") (Join-Path $dst "src") /MIR /NFL /NDL /NJH /NJS /NP | Out-Null
  if ($LASTEXITCODE -ge 8) { throw "robocopy failed for $($a.dir) (exit $LASTEXITCODE)" }
  $global:LASTEXITCODE = 0
  Write-Host "  src mirrored"

  # 2. the role lock
  $roleFile = Join-Path $dst "src\config\appRole.js"
  $text = [IO.File]::ReadAllText($roleFile)
  $text = $text.Replace("export const APP_ROLE = null;", "export const APP_ROLE = '$($a.role)';")
  if ($text -notmatch "APP_ROLE = '$($a.role)'") { throw "could not set the role in $roleFile" }
  [IO.File]::WriteAllText($roleFile, $text, $utf8)
  Write-Host "  APP_ROLE = '$($a.role)'"

  # 3. entry files
  foreach ($f in "App.js", "index.js", "metro.config.js") {
    Copy-Item (Join-Path $m $f) (Join-Path $dst $f) -Force
  }

  # 4. package.json: identical dependencies, only the name differs
  $pkg = [IO.File]::ReadAllText((Join-Path $m "package.json"))
  $pkg = [regex]::Replace($pkg, '"name":\s*"[^"]*"', "`"name`": `"$($a.pkg)`"", 1)
  [IO.File]::WriteAllText((Join-Path $dst "package.json"), $pkg, $utf8)
  Write-Host "  package.json -> $($a.pkg)"

  # 5. env
  $example = @"
# $($a.title) - environment
# Copy this file to .env and edit. .env is git-ignored.

# true = run on fake data with no backend | false = call the real backend below
EXPO_PUBLIC_MOCK_MODE=false

# Backend FastAPI. From a PHONE use your computer's LAN IP (ipconfig), not localhost;
# 10.0.2.2 is the computer as seen from the Android emulator; the port is BACKEND_PORT.
EXPO_PUBLIC_API_URL=http://10.0.2.2:8000/api/v1
EXPO_PUBLIC_WS_URL=ws://10.0.2.2:8000/ws

# Optional. Empty still runs in Expo Go.
EXPO_PUBLIC_GOOGLE_MAPS_API_KEY=
"@
  [IO.File]::WriteAllText((Join-Path $dst ".env.example"), $example, $utf8)
  $envFile = Join-Path $dst ".env"
  if (-not (Test-Path $envFile) -and (Test-Path (Join-Path $m ".env"))) {
    Copy-Item (Join-Path $m ".env") $envFile
    Write-Host "  .env created from mobile-app/.env"
  }
}

Write-Host "`nDone. Start each app on its own port:" -ForegroundColor Green
foreach ($a in $apps) {
  Write-Host ("  cd mobile-app/{0}; npx expo start --port {1}" -f $a.dir, $a.port)
}
