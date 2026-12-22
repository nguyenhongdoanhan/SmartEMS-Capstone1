<#
.SYNOPSIS
  Runs every automated test for SmartEMS in one go and prints a single verdict.

.DESCRIPTION
  1. Backend unit tests        (pure FSM / matching / schema logic, in the container)
  2. Reset demo data           (so the E2E runs against a known state)
  3. E2E API test              (the whole demo scenario over REST, with assertions)
  4. WebSocket realtime test   (channels, heartbeat, and the < 1.5 s latency target)
  5. Frontend build            (dispatcher web: catches syntax / import errors)
  6. Mobile bundle             (Expo web export: catches syntax / import errors)

  Steps 5 and 6 are skipped with -SkipBuilds when you only changed the backend.

.EXAMPLE
  pwsh -File tools/run_all_tests.ps1 -Port 8001
#>
param(
  [int]$Port = 8000,
  [switch]$SkipBuilds
)

$ErrorActionPreference = "Continue"
$root = Split-Path -Parent $PSScriptRoot
$api = "http://localhost:$Port/api/v1"
$results = [ordered]@{}

function Step($name, $block) {
  Write-Host "`n########## $name ##########" -ForegroundColor Cyan
  $ok = $false
  try { $ok = & $block } catch { Write-Host $_.Exception.Message -ForegroundColor Red }
  $results[$name] = $ok
  Write-Host "---> $name : $(if ($ok) { 'OK' } else { 'FAILED' })" `
             -ForegroundColor $(if ($ok) { "Green" } else { "Red" })
}

Push-Location $root

Step "1. Backend unit tests" {
  $out = docker compose exec -T backend python -m pytest tests/unit -q 2>&1
  $text = $out -join "`n"
  if ($text -match "No module named pytest") {
    # Happens on an image built from requirements.txt only (e.g. a production build).
    Write-Host "  pytest missing in the container - installing dev requirements once" -ForegroundColor Yellow
    docker compose exec -T backend pip install -q -r requirements-dev.txt 2>&1 | Out-Null
    $out = docker compose exec -T backend python -m pytest tests/unit -q 2>&1
    $text = $out -join "`n"
  }
  $out | Select-String -Pattern "passed|failed|error" | ForEach-Object { Write-Host "  $($_.Line)" }
  $text -match "\d+ passed" -and $text -notmatch "\d+ failed"
}

Step "2. Reset demo data" {
  $out = docker compose exec -T backend python -m scripts.seed_demo --reset 2>&1
  ($out -join "`n") -match "Seed complete"
}

Step "3. E2E API test" {
  & "$root\tools\e2e_api_test.ps1" -ApiUrl $api | ForEach-Object {
    if ($_ -match "FAIL|ALL PASSED|PASS:") { Write-Host "  $_" }
  }
  $LASTEXITCODE -eq 0
}

Step "4. WebSocket + latency test" {
  # The E2E run leaves waiting emergencies behind, and with auto-dispatch on they would be
  # handed to whichever ambulance this suite picks. Start the WS suite from clean data.
  docker compose exec -T backend python -m scripts.seed_demo --reset 2>&1 | Out-Null
  $out = node "$root\tools\ws_realtime_test.mjs" "http://localhost:$Port" 2>&1
  $out | Select-String -Pattern "FAIL|ALL PASSED|PASS:|samples=" | ForEach-Object {
    Write-Host "  $($_.Line)"
  }
  $LASTEXITCODE -eq 0
}

if (-not $SkipBuilds) {
  Step "5. Dispatcher web build" {
    Push-Location "$root\dispatcher-web"
    $out = npm run build 2>&1
    Pop-Location
    $out | Select-String -Pattern "built in|error" | ForEach-Object { Write-Host "  $($_.Line)" }
    ($out -join "`n") -match "built in"
  }

  Step "6a. JSX imports (web/mobile)" {
    # A component used in JSX but never imported is NOT a bundler error - Metro packs the
    # file and it only throws "Property 'X' doesn't exist" when that screen renders on a
    # device. The web export never renders screens, so this slipped past every other step
    # (caller/SOS crashed on Android with the whole suite green).
    $ok = $true
    foreach ($dir in "$root\mobile-app\src", "$root\dispatcher-web\src") {
      $out = node "$root\tools\check_jsx_imports.js" $dir 2>&1
      if ($LASTEXITCODE -ne 0) { $ok = $false }
      $out | ForEach-Object { Write-Host "  $_" }
    }
    $ok
  }

  Step "6c. Number formatting (missing data must not crash)" {
    # Screens print distance / ETA that the backend may legitimately not have. Calling
    # .toFixed() straight on those values crashed the driver app on every dispatch alert.
    $out = node "$root\tools\test_format.mjs" 2>&1
    $out | Select-String -Pattern "FAIL|ALL PASSED|PASS:" | ForEach-Object { Write-Host "  $($_.Line)" }
    $LASTEXITCODE -eq 0
  }

  Step "6b. Login input rules (per app role)" {
    # The login field decides which keyboard appears and which characters survive typing.
    # Get it wrong and a whole app becomes unusable while every other step stays green -
    # driver-app once opened with a numeric keypad and stripped every letter, so nobody
    # could type their email. Pure logic, so it is checked directly.
    $out = node "$root\tools\test_login_input.mjs" 2>&1
    $out | Select-String -Pattern "FAIL|ALL PASSED|PASS:" | ForEach-Object { Write-Host "  $($_.Line)" }
    $LASTEXITCODE -eq 0
  }

  Step "6. Mobile bundle (Expo web export)" {
    Push-Location "$root\mobile-app"
    $tmp = Join-Path $env:TEMP "smartems-expo-check"
    $out = npx --yes expo export --platform web --output-dir $tmp --clear 2>&1
    Pop-Location
    Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
    $out | Select-String -Pattern "web bundles|Unable to resolve|SyntaxError" |
      ForEach-Object { Write-Host "  $($_.Line)" }
    ($out -join "`n") -match "web bundles"
  }

  Step "7. caller-app + driver-app (in sync, role-locked, bundle)" {
    $ok = $true
    $src = "$root\mobile-app\src"
    $hash = { param($p) Get-FileHash $p -Algorithm SHA256 | Select-Object -ExpandProperty Hash }
    foreach ($a in @(@{ d = "caller-app"; r = "caller" }, @{ d = "driver-app"; r = "driver" })) {
      $app = "$root\mobile-app\$($a.d)"
      # 1. every file of the shared source is identical in the app, except the role lock
      $drift = @()
      foreach ($f in Get-ChildItem $src -Recurse -File) {
        $rel = $f.FullName.Substring($src.Length)
        if ($rel -eq "\config\appRole.js") { continue }
        $t = "$app\src$rel"
        if (-not (Test-Path $t) -or (& $hash $f.FullName) -ne (& $hash $t)) { $drift += $rel }
      }
      if ($drift.Count -gt 0) {
        Write-Host "  $($a.d): OUT OF SYNC ($($drift.Count) files, e.g. $($drift[0])) - run tools/sync_mobile_apps.ps1" -ForegroundColor Red
        $ok = $false
      }
      # 2. the role lock is the right one
      $lock = Get-Content "$app\src\config\appRole.js" -Raw
      if ($lock -notmatch "APP_ROLE = '$($a.r)'") {
        Write-Host "  $($a.d): APP_ROLE is not '$($a.r)'" -ForegroundColor Red
        $ok = $false
      }
      # 3. it bundles
      Push-Location $app
      $tmp = Join-Path $env:TEMP "smartems-expo-check-$($a.d)"
      $out = npx --yes expo export --platform web --output-dir $tmp --clear 2>&1
      Pop-Location
      Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
      $bundled = ($out -join "`n") -match "web bundles"
      Write-Host "  $($a.d): in-sync=$($drift.Count -eq 0)  role=$($a.r)  bundle=$bundled"
      if (-not $bundled) { $ok = $false }
    }
    $ok
  }
}

Pop-Location

Write-Host "`n==================== SUMMARY ====================" -ForegroundColor Cyan
$failed = 0
foreach ($k in $results.Keys) {
  $ok = $results[$k]
  if (-not $ok) { $failed++ }
  Write-Host ("  {0,-34} {1}" -f $k, $(if ($ok) { "OK" } else { "FAILED" })) `
             -ForegroundColor $(if ($ok) { "Green" } else { "Red" })
}
Write-Host "=================================================" -ForegroundColor Cyan
if ($failed -gt 0) {
  Write-Host " $failed step(s) failed" -ForegroundColor Red
  exit 1
}
Write-Host " Everything passed" -ForegroundColor Green
