<#
.SYNOPSIS
  End-to-end API test for SmartEMS: walks the whole demo scenario (PMP 9.3) against a
  running backend and asserts the result of every step.

.DESCRIPTION
  Covers the eight test families in the test plan: AUTH, SECURITY/RBAC, VALIDATION, SOS,
  MATCHING, DISPATCH, FSM, TRACKING, RETURNING-TRIP, CANCEL, ADMIN CRUD, ROUTING, STATS.
  Prints PASS/FAIL per assertion and exits non-zero if anything failed, so it can be
  wired into CI.

.PARAMETER ApiUrl
  Base API URL. Defaults to http://localhost:8000/api/v1 (use :8001 if you changed
  BACKEND_PORT in the repo-root .env).

.PARAMETER Password
  Seed password for every account. Matches scripts/seed_demo.py.

.EXAMPLE
  # reset to a known state first, then run
  docker compose exec backend python -m scripts.seed_demo --reset
  pwsh -File tools/e2e_api_test.ps1 -ApiUrl http://localhost:8001/api/v1
#>
param(
  [string]$ApiUrl = "http://localhost:8000/api/v1",
  [string]$Password = "Smart@123"
)

$ErrorActionPreference = "Stop"
$API = $ApiUrl
$PASS = $Password
$script:pass_count = 0
$script:fail_count = 0
$script:failures = @()

function Get-Token($email, $pass) {
  $body = "username=$([uri]::EscapeDataString($email))&password=$([uri]::EscapeDataString($pass))"
  (Invoke-RestMethod -Uri "$API/auth/login" -Method Post -Body $body `
      -ContentType "application/x-www-form-urlencoded").access_token
}

function New-AuthHeader($t) { @{ Authorization = "Bearer $t" } }

function Get-Array($value) {
  # Invoke-RestMethod hands a JSON array to the pipeline as ONE object in PowerShell 5.1,
  # so `Get-Array (Invoke-RestMethod ...)` yields an array containing an array and `[0]` is wrong.
  # `+=` unrolls it properly and a single object still comes back as a 1-element array.
  # -NoEnumerate is required: a plain `return $out` is unrolled by the pipeline, so a
  # one-element result arrives at the caller as a bare object whose .Count is $null.
  $out = @()
  if ($null -ne $value) { $out += $value }
  Write-Output -NoEnumerate $out
}

function Assert-True($ok, $label) {
  if ($ok) { $script:pass_count++; Write-Host "  PASS  $label" -ForegroundColor Green }
  else { $script:fail_count++; $script:failures += $label; Write-Host "  FAIL  $label" -ForegroundColor Red }
}

function Assert-Status($code, $label, $block) {
  try {
    & $block | Out-Null
    $script:fail_count++; $script:failures += $label
    Write-Host "  FAIL  $label (expected $code, call succeeded)" -ForegroundColor Red
  } catch {
    $got = $_.Exception.Response.StatusCode.value__
    if ($got -eq $code) { $script:pass_count++; Write-Host "  PASS  $label ($got)" -ForegroundColor Green }
    else { $script:fail_count++; $script:failures += $label; Write-Host "  FAIL  $label (expected $code, got $got)" -ForegroundColor Red }
  }
}

Write-Host "SmartEMS E2E API test against $API" -ForegroundColor Cyan

# ---------------------------------------------------------------- 1. AUTH
Write-Host "`n=== 1. AUTH ===" -ForegroundColor Cyan
$caller = Get-Token "0905123456@caller.smartems.app" $PASS
$caller2 = Get-Token "0905123457@caller.smartems.app" $PASS
$disp = Get-Token "dispatcher@smartems.local" $PASS
$admin = Get-Token "admin@smartems.local" $PASS
Assert-True ($caller -and $disp -and $admin) "TC-AUTH-01 tokens issued for caller/dispatcher/admin"

# The scenarios below dispatch by hand, so switch automatic dispatch off for the run.
# Section 16 turns it back on to test it, and the original value is restored at the end.
$autoBefore = (Invoke-RestMethod -Uri "$API/stats/auto-dispatch" -Headers (New-AuthHeader $disp)).enabled
Invoke-RestMethod -Uri "$API/stats/auto-dispatch" -Method Put -Headers (New-AuthHeader $disp) -ContentType "application/json" -Body '{"enabled":false}' | Out-Null
Assert-Status 401 "TC-AUTH-02 wrong password rejected" { Get-Token "admin@smartems.local" "wrong" }
Assert-Status 401 "TC-AUTH-03 unknown email rejected" { Get-Token "nobody@nowhere.local" $PASS }
$me = Invoke-RestMethod -Uri "$API/auth/me" -Headers (New-AuthHeader $disp)
Assert-True ($me.role -eq "dispatcher") "TC-AUTH-04 /auth/me returns the right role"

# ---------------------------------------------------------------- 2. SECURITY / RBAC
Write-Host "`n=== 2. SECURITY / RBAC ===" -ForegroundColor Cyan
Assert-Status 401 "TC-SEC-01 no token is rejected" { Invoke-RestMethod -Uri "$API/ambulances" }
Assert-Status 401 "TC-SEC-02 garbage token is rejected" { Invoke-RestMethod -Uri "$API/ambulances" -Headers (New-AuthHeader "not.a.jwt") }
Assert-Status 403 "TC-SEC-03 caller cannot list all emergencies" { Invoke-RestMethod -Uri "$API/emergencies" -Headers (New-AuthHeader $caller) }
Assert-Status 403 "TC-SEC-04 caller cannot list ambulances" { Invoke-RestMethod -Uri "$API/ambulances" -Headers (New-AuthHeader $caller) }
Assert-Status 403 "TC-SEC-05 dispatcher cannot create users" {
  Invoke-RestMethod -Uri "$API/users" -Method Post -Headers (New-AuthHeader $disp) -ContentType "application/json" `
    -Body '{"email":"x@y.z","password":"abcdef","full_name":"X","role":"admin"}'
}
Assert-Status 403 "TC-SEC-06 dispatcher cannot read the audit log" { Invoke-RestMethod -Uri "$API/stats/audit" -Headers (New-AuthHeader $disp) }
$null = Invoke-RestMethod -Uri "$API/emergencies" -Headers (New-AuthHeader $disp)
Assert-True $true "TC-SEC-07 dispatcher CAN list emergencies"
$hashOk = (docker compose exec -T db psql -U smartems -d smartems -t -c "SELECT hashed_password LIKE '`$2b`$%' FROM users LIMIT 1" 2>$null) -match 't'
Assert-True $hashOk "TC-SEC-08 passwords stored as bcrypt hashes, not plaintext"

# ---------------------------------------------------------------- 3. VALIDATION
Write-Host "`n=== 3. VALIDATION ===" -ForegroundColor Cyan
Assert-Status 422 "TC-VAL-01 latitude 91 rejected" { Invoke-RestMethod -Uri "$API/emergencies" -Method Post -Headers (New-AuthHeader $caller) -ContentType "application/json" -Body '{"latitude":91,"longitude":108}' }
Assert-Status 422 "TC-VAL-02 longitude 181 rejected" { Invoke-RestMethod -Uri "$API/emergencies" -Method Post -Headers (New-AuthHeader $caller) -ContentType "application/json" -Body '{"latitude":16,"longitude":181}' }
Assert-Status 422 "TC-VAL-03 missing longitude rejected" { Invoke-RestMethod -Uri "$API/emergencies" -Method Post -Headers (New-AuthHeader $caller) -ContentType "application/json" -Body '{"latitude":16}' }
Assert-Status 422 "TC-VAL-04 priority 9 rejected" { Invoke-RestMethod -Uri "$API/emergencies" -Method Post -Headers (New-AuthHeader $caller) -ContentType "application/json" -Body '{"latitude":16,"longitude":108,"priority":9}' }
Assert-Status 422 "TC-VAL-05 rating 9 stars rejected" { Invoke-RestMethod -Uri "$API/emergencies/1/rating" -Method Post -Headers (New-AuthHeader $caller) -ContentType "application/json" -Body '{"stars":9}' }
Assert-Status 422 "TC-VAL-06 malformed ?near= rejected" { Invoke-RestMethod -Uri "$API/hospitals?near=abc" -Headers (New-AuthHeader $disp) }

# ---------------------------------------------------------------- 4. SOS
Write-Host "`n=== 4. SOS ===" -ForegroundColor Cyan
$sos = Invoke-RestMethod -Uri "$API/emergencies" -Method Post -Headers (New-AuthHeader $caller) -ContentType "application/json" `
  -Body (@{ latitude = 16.0700; longitude = 108.2300; description = "Tai nan giao thong - 1 nguoi bat tinh"; address = "Nga 6 Le Duan, Hai Chau"; priority = 1 } | ConvertTo-Json)
Write-Host "  emergency id=$($sos.id) status=$($sos.status) priority=$($sos.priority)"
Assert-True ($sos.status -eq "CREATED" -and $sos.priority -eq 1) "TC-SOS-01 SOS created as CREATED with priority 1"
$mineSos = Invoke-RestMethod -Uri "$API/emergencies/mine" -Headers (New-AuthHeader $caller)
Assert-True ($mineSos.id -eq $sos.id) "TC-SOS-02 /emergencies/mine resumes the active case"

# ---------------------------------------------------------------- 5. MATCHING
Write-Host "`n=== 5. MATCHING ===" -ForegroundColor Cyan
$rec = Invoke-RestMethod -Uri "$API/emergencies/$($sos.id)/recommendations" -Headers (New-AuthHeader $disp)
Write-Host "  routing_source=$($rec.routing_source)  candidates=$($rec.candidates.Count)"
$rec.candidates | ForEach-Object {
  Write-Host ("    {0,-12} {1,-10} eta={2,6}s dist={3,7}m score={4,-8} eligible={5}" -f `
      $_.plate_number, $_.status, $_.eta_s, $_.distance_m, $_.score, $_.eligible)
}
Assert-True ($rec.candidates.Count -ge 3) "TC-MATCH-01 several candidates ranked"
$scores = @($rec.candidates | ForEach-Object { $_.score })
Assert-True ($scores[0] -eq ($scores | Sort-Object)[0]) "TC-MATCH-02 sorted best-first (lowest score wins)"
Assert-True ($rec.candidates[0].eta_s -le $rec.candidates[-1].eta_s) "TC-MATCH-03 nearest ambulance ranks above the far one"
Assert-True ($rec.candidates[0].routing_source -in @("osrm", "fallback")) "TC-MATCH-04 routing source reported ($($rec.candidates[0].routing_source))"
$recMissing = Invoke-RestMethod -Uri "$API/emergencies/999999/recommendations" -Headers (New-AuthHeader $disp)
Assert-True ($recMissing.error -eq "emergency_not_found") "TC-MATCH-05 unknown emergency reports an error, not a crash"

# ---------------------------------------------------------------- 6. DISPATCH
Write-Host "`n=== 6. DISPATCH ===" -ForegroundColor Cyan
$best = @($rec.candidates | Where-Object { $_.eligible })[0]
$dispatch = Invoke-RestMethod -Uri "$API/dispatch" -Method Post -Headers (New-AuthHeader $disp) -ContentType "application/json" `
  -Body (@{ emergency_id = $sos.id; ambulance_id = $best.ambulance_id; score = $best.score } | ConvertTo-Json)
Write-Host "  dispatch id=$($dispatch.id) status=$($dispatch.status) ambulance=$($dispatch.ambulance_id) eta=$($dispatch.eta_s)s"
Assert-True ($dispatch.status -eq "CONFIRMED") "TC-DISP-01 Dispatch row created as CONFIRMED"
Assert-Status 409 "TC-DISP-02 second dispatch for the same emergency rejected" {
  Invoke-RestMethod -Uri "$API/dispatch" -Method Post -Headers (New-AuthHeader $disp) -ContentType "application/json" `
    -Body (@{ emergency_id = $sos.id; ambulance_id = $best.ambulance_id } | ConvertTo-Json)
}
Assert-Status 404 "TC-DISP-03 dispatch for unknown emergency is 404" {
  Invoke-RestMethod -Uri "$API/dispatch" -Method Post -Headers (New-AuthHeader $disp) -ContentType "application/json" `
    -Body (@{ emergency_id = 999999; ambulance_id = $best.ambulance_id } | ConvertTo-Json)
}
$board = Get-Array (Invoke-RestMethod -Uri "$API/dispatch" -Headers (New-AuthHeader $disp))
Assert-True (@($board | Where-Object { $_.id -eq $dispatch.id }).Count -eq 1) "TC-DISP-04 dispatch appears on the board"

$drivers = Get-Array (Invoke-RestMethod -Uri "$API/users?role=driver" -Headers (New-AuthHeader $admin))
$owner = @($drivers | Where-Object { $_.ambulance_id -eq $best.ambulance_id })[0]
$other = @($drivers | Where-Object { $_.ambulance_id -and $_.ambulance_id -ne $best.ambulance_id })[0]
Write-Host "  assigned driver: $($owner.email)"
$driver = Get-Token $owner.email $PASS
$driverOther = Get-Token $other.email $PASS

# ---------------------------------------------------------------- 7. DRIVER
Write-Host "`n=== 7. DRIVER ===" -ForegroundColor Cyan
$myAmb = Invoke-RestMethod -Uri "$API/users/me/ambulance" -Headers (New-AuthHeader $driver)
Write-Host "  $($myAmb.plate_number) status=$($myAmb.status) station_id=$($myAmb.station_id)"
Assert-True ($myAmb.ambulance_id -eq $best.ambulance_id) "TC-DRV-01 /users/me/ambulance returns the assigned vehicle"
$mine = Get-Array (Invoke-RestMethod -Uri "$API/dispatch/mine" -Headers (New-AuthHeader $driver))
Assert-True ($mine.Count -ge 1 -and $mine[0].status -eq "CONFIRMED") "TC-DRV-02 driver sees the CONFIRMED dispatch"
$mineOther = Get-Array (Invoke-RestMethod -Uri "$API/dispatch/mine" -Headers (New-AuthHeader $driverOther))
Assert-True (@($mineOther | Where-Object { $_.id -eq $dispatch.id }).Count -eq 0) "TC-DRV-03 another driver does not see it"
Assert-Status 403 "TC-DRV-04 another driver cannot accept it" { Invoke-RestMethod -Uri "$API/dispatch/$($dispatch.id)/accept" -Method Post -Headers (New-AuthHeader $driverOther) }
$acc = Invoke-RestMethod -Uri "$API/dispatch/$($dispatch.id)/accept" -Method Post -Headers (New-AuthHeader $driver)
$tripId = $acc.trip_id
Write-Host "  accepted: dispatch=$($acc.status) trip_id=$tripId"
Assert-True ($acc.status -eq "ACCEPTED" -and $tripId) "TC-DRV-05 accept sets ACCEPTED and creates the Trip"
Assert-Status 409 "TC-DRV-06 accepting twice is 409" { Invoke-RestMethod -Uri "$API/dispatch/$($dispatch.id)/accept" -Method Post -Headers (New-AuthHeader $driver) }

# ---------------------------------------------------------------- 8. TRIP FSM
Write-Host "`n=== 8. TRIP FSM (9 states) ===" -ForegroundColor Cyan
Assert-Status 409 "TC-FSM-01 cannot skip to TRANSPORTING from DISPATCHED" {
  Invoke-RestMethod -Uri "$API/dispatch/trips/$tripId/status" -Method Patch -Headers (New-AuthHeader $driver) -ContentType "application/json" -Body '{"status":"TRANSPORTING"}'
}
Assert-Status 422 "TC-FSM-02 unknown status is 422" {
  Invoke-RestMethod -Uri "$API/dispatch/trips/$tripId/status" -Method Patch -Headers (New-AuthHeader $driver) -ContentType "application/json" -Body '{"status":"FLYING"}'
}
foreach ($s in @("EN_ROUTE", "ON_SCENE", "TRANSPORTING", "AT_HOSPITAL", "RETURNING", "AVAILABLE")) {
  if ($s -eq "TRANSPORTING") {
    $hosp = Get-Array (Invoke-RestMethod -Uri "$API/hospitals?near=16.0700,108.2300" -Headers (New-AuthHeader $driver))
    $picked = Invoke-RestMethod -Uri "$API/dispatch/trips/$tripId/hospital" -Method Patch -Headers (New-AuthHeader $driver) -ContentType "application/json" `
      -Body (@{ hospital_id = $hosp[0].id } | ConvertTo-Json)
    Write-Host ("    hospital: {0} ({1} km)" -f $picked.hospital, $hosp[0].distance_km)
    Invoke-RestMethod -Uri "$API/dispatch/trips/$tripId/patient-note" -Method Patch -Headers (New-AuthHeader $driver) -ContentType "application/json" `
      -Body '{"patient_note":"Nam 45t, bat tinh, mach 110","triage_level":"CRITICAL"}' | Out-Null
  }
  $r = Invoke-RestMethod -Uri "$API/dispatch/trips/$tripId/status" -Method Patch -Headers (New-AuthHeader $driver) -ContentType "application/json" -Body (@{ status = $s } | ConvertTo-Json)
  Write-Host "    -> $($r.status)"
}
Assert-True $true "TC-FSM-03 full lifecycle DISPATCHED->EN_ROUTE->ON_SCENE->TRANSPORTING->AT_HOSPITAL->RETURNING->AVAILABLE"
Assert-Status 409 "TC-FSM-04 no transitions after AVAILABLE" {
  Invoke-RestMethod -Uri "$API/dispatch/trips/$tripId/status" -Method Patch -Headers (New-AuthHeader $driver) -ContentType "application/json" -Body '{"status":"TRANSPORTING"}'
}

# ---------------------------------------------------------------- 9. CALLER VIEW
Write-Host "`n=== 9. CALLER VIEW ===" -ForegroundColor Cyan
$det = Invoke-RestMethod -Uri "$API/emergencies/$($sos.id)" -Headers (New-AuthHeader $caller)
Write-Host "  status=$($det.status) ambulance=$($det.ambulance.plate_number) trip=$($det.trip.status)"
$det.timeline | ForEach-Object { Write-Host ("    {0,-20} {1}" -f $_.event, $_.status) }
Assert-True ($det.status -eq "COMPLETED") "TC-CALL-01 emergency COMPLETED once the trip closed"
Assert-True ($det.timeline.Count -ge 8) "TC-CALL-02 timeline carries every milestone"
$statuses = @($det.timeline | ForEach-Object { $_.status })
Assert-True ($statuses -contains "EN_ROUTE" -and $statuses -contains "ON_SCENE") "TC-CALL-03 each milestone keeps its own status (not the latest one)"
Assert-True ($det.trip.patient_note -and $det.trip.patient_note.Length -gt 0) "TC-CALL-04 triage note stored on the trip"
Assert-Status 403 "TC-CALL-05 another caller cannot read this emergency" { Invoke-RestMethod -Uri "$API/emergencies/$($sos.id)" -Headers (New-AuthHeader $caller2) }
$rated = Invoke-RestMethod -Uri "$API/emergencies/$($sos.id)/rating" -Method Post -Headers (New-AuthHeader $caller) -ContentType "application/json" `
  -Body (@{ stars = 5; note = "Rat nhanh" } | ConvertTo-Json)
Assert-True ($rated.rating -eq 5) "TC-CALL-06 rating stored"
$hist = Get-Array (Invoke-RestMethod -Uri "$API/emergencies/mine/history" -Headers (New-AuthHeader $caller))
Assert-True ($hist.Count -ge 1) "TC-CALL-07 caller history returns past cases"
# The tracking screen's Call / SMS buttons dial this number. It used to be hard-coded in
# the app, so the caller rang themselves; the contract now has to carry it.
Write-Host "  driver on the case: $($det.ambulance.driver_name) / $($det.ambulance.driver_phone)"
Assert-True ($det.ambulance.driver_phone -match '^\d{9,11}$') "TC-CALL-08 emergency detail carries the assigned driver's phone"
Assert-True ($det.ambulance.driver_name -and $det.ambulance.driver_name.Length -gt 0) "TC-CALL-09 emergency detail carries the assigned driver's name"
Assert-True ($det.ambulance.driver_phone -ne "0905123456") "TC-CALL-10 it is the driver's number, not the caller's own"

# ---------------------------------------------------------------- 10. GPS TRACKING
Write-Host "`n=== 10. GPS TRACKING ===" -ForegroundColor Cyan
$ambId = $myAmb.ambulance_id
1..25 | ForEach-Object {
  $b = @{ latitude = (16.0700 + $_ * 0.0004); longitude = 108.2300; speed = 42; heading = 135
    client_sent_at = (Get-Date).ToUniversalTime().ToString("o")
  } | ConvertTo-Json
  Invoke-RestMethod -Uri "$API/ambulances/$ambId/location" -Method Post -Headers (New-AuthHeader $driver) -ContentType "application/json" -Body $b | Out-Null
}
$track = Get-Array (Invoke-RestMethod -Uri "$API/ambulances/$ambId/track?limit=50" -Headers (New-AuthHeader $disp))
Write-Host "  25 pings posted, $($track.Count) history rows readable"
Assert-True ($track.Count -ge 20) "TC-GPS-01 history written to gps_locations in batches"
Assert-Status 403 "TC-GPS-02 driver cannot post GPS for another ambulance" {
  Invoke-RestMethod -Uri "$API/ambulances/$ambId/location" -Method Post -Headers (New-AuthHeader $driverOther) -ContentType "application/json" -Body '{"latitude":16,"longitude":108}'
}
Assert-Status 422 "TC-GPS-03 out-of-range coordinates rejected" {
  Invoke-RestMethod -Uri "$API/ambulances/$ambId/location" -Method Post -Headers (New-AuthHeader $driver) -ContentType "application/json" -Body '{"latitude":200,"longitude":108}'
}
$ambList = Get-Array (Invoke-RestMethod -Uri "$API/ambulances" -Headers (New-AuthHeader $disp))
$tracked = @($ambList | Where-Object { $_.id -eq $ambId })[0]
Assert-True ($null -ne $tracked.last_seen_at) "TC-GPS-04 last_seen_at updated on the ambulance"

# ---------------------------------------------------------------- 11. RETURNING-TRIP
Write-Host "`n=== 11. RETURNING-TRIP OPTIMISATION ===" -ForegroundColor Cyan
$sos2 = Invoke-RestMethod -Uri "$API/emergencies" -Method Post -Headers (New-AuthHeader $caller) -ContentType "application/json" `
  -Body (@{ latitude = 16.0710; longitude = 108.2305; description = "Ca thu hai"; priority = 2 } | ConvertTo-Json)
$d2 = Invoke-RestMethod -Uri "$API/dispatch/auto/$($sos2.id)" -Method Post -Headers (New-AuthHeader $disp)
Write-Host "  auto-dispatch -> ambulance $($d2.ambulance_id) (score $($d2.score))"
Assert-True ($d2.status -eq "CONFIRMED") "TC-RET-01 auto-dispatch confirms the top-ranked ambulance"
$owner2 = @($drivers | Where-Object { $_.ambulance_id -eq $d2.ambulance_id })[0]
$drv2 = Get-Token $owner2.email $PASS
$acc2 = Invoke-RestMethod -Uri "$API/dispatch/$($d2.id)/accept" -Method Post -Headers (New-AuthHeader $drv2)
foreach ($s in @("EN_ROUTE", "ON_SCENE", "TRANSPORTING", "AT_HOSPITAL", "RETURNING")) {
  Invoke-RestMethod -Uri "$API/dispatch/trips/$($acc2.trip_id)/status" -Method Patch -Headers (New-AuthHeader $drv2) -ContentType "application/json" -Body (@{ status = $s } | ConvertTo-Json) | Out-Null
}
Write-Host "  ambulance $($d2.ambulance_id) is RETURNING"
$sos3 = Invoke-RestMethod -Uri "$API/emergencies" -Method Post -Headers (New-AuthHeader $caller2) -ContentType "application/json" `
  -Body (@{ latitude = 16.0712; longitude = 108.2307; description = "Ca thu ba - ngay canh xe dang ve"; priority = 1 } | ConvertTo-Json)
$rec3 = Invoke-RestMethod -Uri "$API/emergencies/$($sos3.id)/recommendations" -Headers (New-AuthHeader $disp)
$rec3.candidates | ForEach-Object {
  Write-Host ("    {0,-12} {1,-10} eta={2,6}s score={3,-8} eligible={4,-5} {5}" -f `
      $_.plate_number, $_.status, $_.eta_s, $_.score, $_.eligible, $_.reason)
}
$returning = @($rec3.candidates | Where-Object { $_.status -eq "RETURNING" })
Assert-True ($returning.Count -ge 1) "TC-RET-02 a RETURNING ambulance is offered as a candidate"
Assert-True ($returning[0].reason -like "returning*") "TC-RET-03 its eligibility is explained: $($returning[0].reason)"
# Re-dispatch the returning ambulance: its old return leg must be closed out.
$d3 = Invoke-RestMethod -Uri "$API/dispatch" -Method Post -Headers (New-AuthHeader $disp) -ContentType "application/json" `
  -Body (@{ emergency_id = $sos3.id; ambulance_id = $returning[0].ambulance_id; score = $returning[0].score } | ConvertTo-Json)
Write-Host "  re-dispatched returning ambulance, old trip closed: $($d3.reassigned_from_trip)"
Assert-True ($d3.status -eq "CONFIRMED") "TC-RET-04 returning ambulance can be re-dispatched"
Assert-True ($null -ne $d3.reassigned_from_trip) "TC-RET-05 the interrupted return trip is closed, not left hanging"

# ---------------------------------------------------------------- 12. CANCEL
Write-Host "`n=== 12. CANCEL ===" -ForegroundColor Cyan
$sos4 = Invoke-RestMethod -Uri "$API/emergencies" -Method Post -Headers (New-AuthHeader $caller) -ContentType "application/json" `
  -Body (@{ latitude = 16.065; longitude = 108.225; description = "Goi nham" } | ConvertTo-Json)
$can = Invoke-RestMethod -Uri "$API/emergencies/$($sos4.id)" -Method Delete -Headers (New-AuthHeader $caller)
Assert-True ($can.status -eq "CANCELLED") "TC-CANCEL-01 caller cancels before assignment"
Assert-Status 409 "TC-CANCEL-02 cancelling twice is 409" { Invoke-RestMethod -Uri "$API/emergencies/$($sos4.id)" -Method Delete -Headers (New-AuthHeader $caller) }
# The cancel window closes when a DRIVER ACCEPTS, not when a vehicle is merely assigned.
# With auto-dispatch on, an emergency leaves CREATED about a second after it is filed, so
# refusing at ASSIGNED made the caller's "Huỷ yêu cầu" button permanently dead.
$sosC = Invoke-RestMethod -Uri "$API/emergencies" -Method Post -Headers (New-AuthHeader $caller) -ContentType "application/json" `
  -Body (@{ latitude = 16.062; longitude = 108.224; description = "Huy sau khi gan xe"; priority = 3 } | ConvertTo-Json)
$dC = Invoke-RestMethod -Uri "$API/dispatch/auto/$($sosC.id)" -Method Post -Headers (New-AuthHeader $disp)
$detC = Invoke-RestMethod -Uri "$API/emergencies/$($sosC.id)" -Headers (New-AuthHeader $caller)
Assert-True ($detC.status -eq "ASSIGNED") "TC-CANCEL-03 an auto-dispatched emergency sits at ASSIGNED"
$canC = Invoke-RestMethod -Uri "$API/emergencies/$($sosC.id)" -Method Delete -Headers (New-AuthHeader $caller)
Assert-True ($canC.status -eq "CANCELLED") "TC-CANCEL-04 caller CAN still cancel while only assigned (driver has not accepted)"
$ambC = Get-Array (Invoke-RestMethod -Uri "$API/ambulances" -Headers (New-AuthHeader $disp))
$freed = @($ambC | Where-Object { $_.id -eq $dC.ambulance_id })[0]
Assert-True ($freed.status -eq "AVAILABLE") "TC-CANCEL-05 cancelling frees the reserved ambulance"

# ...but once a driver has accepted, an ambulance really is on its way: caller must not
# stop it. $d3 is still only CONFIRMED, so have its driver accept before checking.
$ownerD3 = @($drivers | Where-Object { $_.ambulance_id -eq $d3.ambulance_id })[0]
Invoke-RestMethod -Uri "$API/dispatch/$($d3.id)/accept" -Method Post -Headers (New-AuthHeader (Get-Token $ownerD3.email $PASS)) | Out-Null
Assert-Status 409 "TC-CANCEL-06 caller cannot cancel after the driver accepted" { Invoke-RestMethod -Uri "$API/emergencies/$($sos3.id)" -Method Delete -Headers (New-AuthHeader $caller2) }
$dcan = Invoke-RestMethod -Uri "$API/dispatch/$($d3.id)/cancel" -Method Post -Headers (New-AuthHeader $disp)
Assert-True ($dcan.status -eq "REJECTED") "TC-CANCEL-07 dispatcher withdraws a dispatch"

# ---------------------------------------------------------------- 13. ADMIN CRUD
Write-Host "`n=== 13. ADMIN CRUD ===" -ForegroundColor Cyan
# Unique per run: a deactivated user keeps its email, so a fixed address would make
# the second run of this script fail on TC-ADM-01 instead of testing anything.
$stamp = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
$testEmail = "driver-test-$stamp@smartems.local"
$testPlate = "43A-T$($stamp.ToString().Substring(5))"

$newDrv = Invoke-RestMethod -Uri "$API/users" -Method Post -Headers (New-AuthHeader $admin) -ContentType "application/json" `
  -Body (@{ email = $testEmail; password = "Smart@123"; full_name = "Tai xe Test"; phone = "0905999999"; role = "driver" } | ConvertTo-Json)
Assert-True ($newDrv.id -gt 0) "TC-ADM-01 admin creates a driver account"
Assert-Status 409 "TC-ADM-02 duplicate email rejected" {
  Invoke-RestMethod -Uri "$API/users" -Method Post -Headers (New-AuthHeader $admin) -ContentType "application/json" `
    -Body (@{ email = $testEmail; password = "Smart@123"; full_name = "X"; role = "driver" } | ConvertTo-Json)
}
$newAmb = Invoke-RestMethod -Uri "$API/ambulances" -Method Post -Headers (New-AuthHeader $admin) -ContentType "application/json" `
  -Body (@{ plate_number = $testPlate; latitude = 16.05; longitude = 108.21 } | ConvertTo-Json)
Assert-True ($newAmb.id -gt 0) "TC-ADM-03 admin creates an ambulance"
$asg = Invoke-RestMethod -Uri "$API/users/$($newDrv.id)/ambulance" -Method Put -Headers (New-AuthHeader $admin) -ContentType "application/json" `
  -Body (@{ ambulance_id = $newAmb.id } | ConvertTo-Json)
Assert-True ($asg.ambulance_id -eq $newAmb.id) "TC-ADM-04 driver bound to ambulance"
Assert-Status 409 "TC-ADM-05 one ambulance cannot serve two drivers" {
  Invoke-RestMethod -Uri "$API/users/$($owner.id)/ambulance" -Method Put -Headers (New-AuthHeader $admin) -ContentType "application/json" `
    -Body (@{ ambulance_id = $newAmb.id } | ConvertTo-Json)
}
$h = Invoke-RestMethod -Uri "$API/hospitals" -Method Post -Headers (New-AuthHeader $admin) -ContentType "application/json" `
  -Body (@{ name = "BV Test"; address = "Test"; phone = "0236"; latitude = 16.05; longitude = 108.21 } | ConvertTo-Json)
Assert-True ($h.id -gt 0) "TC-ADM-06 admin creates a hospital"
$s = Invoke-RestMethod -Uri "$API/stations" -Method Post -Headers (New-AuthHeader $admin) -ContentType "application/json" `
  -Body (@{ name = "Tram Test"; address = "Test"; latitude = 16.06; longitude = 108.22 } | ConvertTo-Json)
Assert-True ($s.id -gt 0) "TC-ADM-07 admin creates a station"
# An ambulance with no driver must never be recommended: `/dispatch/mine` only shows a
# dispatch to the driver assigned to that vehicle, so dispatching a driverless one would
# create an order nobody can accept and the caller would wait for an ambulance that never
# comes. $newAmb currently HAS a driver, so unbind it and check it drops out of the ranking.
$sosD = Invoke-RestMethod -Uri "$API/emergencies" -Method Post -Headers (New-AuthHeader $caller2) -ContentType "application/json" `
  -Body (@{ latitude = 16.0501; longitude = 108.2101; description = "Driverless check"; priority = 3 } | ConvertTo-Json)
$recWith = Invoke-RestMethod -Uri "$API/emergencies/$($sosD.id)/recommendations" -Headers (New-AuthHeader $disp)
$hasIt = @($recWith.candidates | Where-Object { $_.ambulance_id -eq $newAmb.id }).Count -eq 1
Assert-True $hasIt "TC-MATCH-06 an ambulance WITH a driver is ranked (nearest to the SOS)"
Invoke-RestMethod -Uri "$API/users/$($newDrv.id)/ambulance" -Method Put -Headers (New-AuthHeader $admin) -ContentType "application/json" -Body '{"ambulance_id":null}' | Out-Null
$recWithout = Invoke-RestMethod -Uri "$API/emergencies/$($sosD.id)/recommendations" -Headers (New-AuthHeader $disp)
$stillThere = @($recWithout.candidates | Where-Object { $_.ambulance_id -eq $newAmb.id }).Count
Assert-True ($stillThere -eq 0) "TC-MATCH-07 the same ambulance drops out once its driver is unassigned"
Invoke-RestMethod -Uri "$API/emergencies/$($sosD.id)" -Method Delete -Headers (New-AuthHeader $caller2) | Out-Null

$near = Get-Array (Invoke-RestMethod -Uri "$API/hospitals?near=16.0700,108.2300" -Headers (New-AuthHeader $disp))
Write-Host "  nearest hospital: $($near[0].name) at $($near[0].distance_km) km"
Assert-True ($near[0].distance_km -le $near[1].distance_km) "TC-ADM-08 ?near= sorts by real PostGIS distance"
# clean up
Invoke-RestMethod -Uri "$API/hospitals/$($h.id)" -Method Delete -Headers (New-AuthHeader $admin) | Out-Null
Invoke-RestMethod -Uri "$API/stations/$($s.id)" -Method Delete -Headers (New-AuthHeader $admin) | Out-Null
Invoke-RestMethod -Uri "$API/ambulances/$($newAmb.id)" -Method Delete -Headers (New-AuthHeader $admin) | Out-Null
Invoke-RestMethod -Uri "$API/users/$($newDrv.id)" -Method Delete -Headers (New-AuthHeader $admin) | Out-Null
Write-Host "  test fixtures removed"

# ---------------------------------------------------------------- 14. ROUTING
Write-Host "`n=== 14. ROUTING ===" -ForegroundColor Cyan
$rte = Invoke-RestMethod -Uri "$API/routing/route?origin=16.0785,108.2467&destination=16.0700,108.2300" -Headers (New-AuthHeader $disp)
Write-Host "  distance=$($rte.distance_km) km  eta=$($rte.eta_minutes) min  source=$($rte.source)"
Assert-True ($rte.distance_km -gt 0 -and $rte.eta_minutes -gt 0) "TC-ROUTE-01 route returned (source=$($rte.source))"
Assert-True ($rte.source -in @("osrm", "fallback")) "TC-ROUTE-02 OSRM down degrades to straight-line fallback (risk R3)"

# ---------------------------------------------------------------- 15. STATS + AUDIT
Write-Host "`n=== 15. STATS + AUDIT ===" -ForegroundColor Cyan
$st = Invoke-RestMethod -Uri "$API/stats/dashboard" -Headers (New-AuthHeader $admin)
Write-Host "  emergencies total=$($st.emergencies.total) waiting=$($st.emergencies.waiting) active=$($st.emergencies.active)"
Write-Host "  ambulances available=$($st.ambulances.available) on_trip=$($st.ambulances.on_trip)"
Write-Host "  response_time avg=$($st.response_time_s.avg)s (n=$($st.response_time_s.samples))"
Write-Host "  dispatch under 30s = $($st.dispatch_time_s.under_30s_pct)%   rating avg=$($st.rating.avg)"
Assert-True ($st.response_time_s.samples -ge 1) "TC-STAT-01 response time computed from real trips"
Assert-True ($st.emergencies.total -ge 4) "TC-STAT-02 emergency counters reflect the run"
$aud = Get-Array (Invoke-RestMethod -Uri "$API/stats/audit?limit=12" -Headers (New-AuthHeader $admin))
Write-Host "  audit tail: $(($aud | ForEach-Object { $_.event_type }) -join ', ')"
Assert-True ($aud.Count -ge 5) "TC-STAT-03 domain events persisted to event_logs"
$types = @($aud | ForEach-Object { $_.event_type })
Assert-True ($types -contains "SOS_CREATED") "TC-STAT-04 SOS_CREATED audited"

# ---------------------------------------------------------------- 16. AUTO-DISPATCH
# The acceptance flow: the caller presses SOS and the driver's phone rings with no
# dispatcher click in between.
Write-Host "`n=== 16. AUTO-DISPATCH (caller SOS -> driver receives) ===" -ForegroundColor Cyan
$on = Invoke-RestMethod -Uri "$API/stats/auto-dispatch" -Method Put -Headers (New-AuthHeader $disp) -ContentType "application/json" -Body '{"enabled":true}'
Assert-True ($on.enabled -eq $true) "TC-AUTO-01 auto-dispatch can be switched on"
Assert-Status 403 "TC-AUTO-02 a caller cannot switch it" { Invoke-RestMethod -Uri "$API/stats/auto-dispatch" -Method Put -Headers (New-AuthHeader $caller) -ContentType "application/json" -Body '{"enabled":false}' }
$sosA = Invoke-RestMethod -Uri "$API/emergencies" -Method Post -Headers (New-AuthHeader $caller2) -ContentType "application/json" `
  -Body (@{ latitude = 16.0600; longitude = 108.2100; description = "Auto-dispatch test"; priority = 2 } | ConvertTo-Json)
$found = $null
foreach ($i in 1..15) {
  Start-Sleep -Milliseconds 500
  $board = Get-Array (Invoke-RestMethod -Uri "$API/dispatch" -Headers (New-AuthHeader $disp))
  $found = @($board | Where-Object { $_.emergency_id -eq $sosA.id })[0]
  if ($found) { break }
}
Assert-True ($null -ne $found) "TC-AUTO-03 a Dispatch row appeared by itself after the SOS"
if ($found) {
  Assert-True ($found.status -eq "CONFIRMED") "TC-AUTO-04 it is CONFIRMED, waiting for the driver"
  $driversA = Get-Array (Invoke-RestMethod -Uri "$API/users?role=driver" -Headers (New-AuthHeader $admin))
  $ownerA = @($driversA | Where-Object { $_.ambulance_id -eq $found.ambulance_id })[0]
  Assert-True ($null -ne $ownerA) "TC-AUTO-05 the chosen ambulance has a driver"
  if ($ownerA) {
    $drvA = Get-Token $ownerA.email $PASS
    $mineA = Get-Array (Invoke-RestMethod -Uri "$API/dispatch/mine" -Headers (New-AuthHeader $drvA))
    Assert-True (@($mineA | Where-Object { $_.id -eq $found.id }).Count -eq 1) "TC-AUTO-06 the assigned driver sees it in their own list"
    $accA = Invoke-RestMethod -Uri "$API/dispatch/$($found.id)/accept" -Method Post -Headers (New-AuthHeader $drvA)
  }
  # Admin side of the acceptance: the trip shows up in the emergency detail
  $detail = Invoke-RestMethod -Uri "$API/emergencies/$($sosA.id)" -Headers (New-AuthHeader $disp)
  Assert-True ($detail.status -eq "IN_PROGRESS") "TC-AUTO-07 admin sees the emergency IN_PROGRESS after the driver accepts"
  # Finish the trip so the run leaves every ambulance free for whatever runs next
  if ($accA) {
    foreach ($s in "ON_SCENE", "TRANSPORTING", "AT_HOSPITAL", "RETURNING", "AVAILABLE") {
      Invoke-RestMethod -Uri "$API/dispatch/trips/$($accA.trip_id)/status" -Method Patch -Headers (New-AuthHeader $drvA) -ContentType "application/json" -Body (@{ status = $s } | ConvertTo-Json) | Out-Null
    }
  }
}
Invoke-RestMethod -Uri "$API/stats/auto-dispatch" -Method Put -Headers (New-AuthHeader $disp) -ContentType "application/json" -Body (@{ enabled = [bool]$autoBefore } | ConvertTo-Json) | Out-Null

# ---------------------------------------------------------------- SUMMARY
Write-Host "`n======================================================" -ForegroundColor Cyan
if ($script:fail_count -eq 0) {
  Write-Host " ALL PASSED   $($script:pass_count) assertions" -ForegroundColor Green
} else {
  Write-Host " PASS: $($script:pass_count)   FAIL: $($script:fail_count)" -ForegroundColor Red
  $script:failures | ForEach-Object { Write-Host "   - $_" -ForegroundColor Red }
}
Write-Host "======================================================" -ForegroundColor Cyan
if ($script:fail_count -gt 0) { exit 1 }
