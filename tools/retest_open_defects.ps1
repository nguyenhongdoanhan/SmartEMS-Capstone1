# Re-test of the open defects from the Test Report (section 3.3).
#   Sprint 4 / Security_Testing TC_10   - token signing key
#   Sprint 5 / Deployment_Packaging TC_08 - routing service starts with the usual command
# Run AFTER: docker compose down ; docker compose up -d   (from the repo root)
# Usage:     powershell -ExecutionPolicy Bypass -File tools\retest_open_defects.ps1
param([int]$Port = 8001, [string]$Email = "admin@smartems.local", [string]$Password = "Smart@123")

$ErrorActionPreference = "Stop"
$root = Split-Path $PSScriptRoot -Parent
$api = "http://localhost:$Port/api/v1"
$results = @()
function Add-Result($id, $ok, $detail) {
  $script:results += [pscustomobject]@{ TestCase = $id; Result = $(if ($ok) { "PASS" } else { "FAIL" }); Detail = $detail }
}
function ConvertTo-B64Url([byte[]]$b) { [Convert]::ToBase64String($b).TrimEnd('=').Replace('+', '-').Replace('/', '_') }
function New-ForgedToken($sub, $role, $key) {
  $h = ConvertTo-B64Url ([Text.Encoding]::UTF8.GetBytes('{"alg":"HS256","typ":"JWT"}'))
  $exp = [DateTimeOffset]::UtcNow.AddHours(1).ToUnixTimeSeconds()
  $p = ConvertTo-B64Url ([Text.Encoding]::UTF8.GetBytes("{`"sub`":`"$sub`",`"role`":`"$role`",`"exp`":$exp}"))
  $hmac = New-Object System.Security.Cryptography.HMACSHA256 (, [Text.Encoding]::UTF8.GetBytes($key))
  "$h.$p." + (ConvertTo-B64Url $hmac.ComputeHash([Text.Encoding]::UTF8.GetBytes("$h.$p")))
}
function Get-Status($url, $token) {
  try { Invoke-WebRequest $url -Headers @{ Authorization = "Bearer $token" } -UseBasicParsing | Out-Null; 200 }
  catch { if ($_.Exception.Response) { [int]$_.Exception.Response.StatusCode } else { 0 } }
}

# ---------------- TC_10: signing key is long and random, old placeholder no longer accepted
$line = Get-Content "$root\backend\.env" | Where-Object { $_ -match '^\s*SECRET_KEY\s*=' } | Select-Object -First 1
$key = if ($line) { ($line -split '=', 2)[1].Trim() } else { "" }
$weak = @("change-me", "change-me-to-a-long-random-string", "secret", "")
$keyOk = ($weak -notcontains $key) -and $key.Length -ge 32
try {
  $tok = (Invoke-RestMethod "$api/auth/login" -Method Post -ContentType "application/x-www-form-urlencoded" `
      -Body @{ username = $Email; password = $Password }).access_token
  $me = Invoke-RestMethod "$api/auth/me" -Headers @{ Authorization = "Bearer $tok" }
  $realOk = $true
} catch { $realOk = $false; $me = $null }
$forgedCodes = foreach ($k in "change-me-to-a-long-random-string", "change-me") {
  Get-Status "$api/auth/me" (New-ForgedToken $(if ($me) { $me.id } else { "1" }) "admin" $k)
}
$forgedRejected = -not ($forgedCodes | Where-Object { $_ -ne 401 })
Add-Result "S4 Security TC_10" ($keyOk -and $realOk -and $forgedRejected) `
  ("key length $($key.Length), placeholder: $(-not $keyOk); real login: $realOk; forged tokens -> HTTP " + ($forgedCodes -join "/") + " (expect 401)")

# ---------------- TC_08: all required services up with the usual command
$running = docker compose -f "$root\docker-compose.yml" ps --services --filter "status=running"
$need = "db", "redis", "backend", "dispatcher-web", "osrm"
$missing = $need | Where-Object { $running -notcontains $_ }
$mode = if ($realOk) { try { (Invoke-RestMethod "$api/routing/status" -Headers @{ Authorization = "Bearer $tok" }).mode } catch { "unreachable" } } else { "no login" }
Add-Result "S5 Deployment TC_08" (-not $missing -and $mode -eq "road") `
  ("running: " + ($running -join ", ") + $(if ($missing) { "; missing: " + ($missing -join ", ") } else { "" }) + "; routing mode: $mode")

$results | Format-Table -AutoSize -Wrap
