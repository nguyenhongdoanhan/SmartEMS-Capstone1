<#
.SYNOPSIS
  Sends one SOS as the demo caller, so you can test the Admin web and the Driver app
  without running the caller app.

.DESCRIPTION
  With AUTO_DISPATCH on (the default) the backend picks the nearest ambulance right
  away, so the assigned driver's phone rings a second or two after this runs. The
  script then prints which ambulance and which driver got it, so you know which
  account to log into on the driver app.

.EXAMPLE
  powershell -File tools/send_test_sos.ps1 -Port 8001
  powershell -File tools/send_test_sos.ps1 -Lat 16.0700 -Lng 108.2300 -Priority 1
#>
param(
  [int]$Port = 8001,
  [double]$Lat = 16.0544,
  [double]$Lng = 108.2022,
  [ValidateRange(1, 3)][int]$Priority = 1,
  [string]$Description = "Test SOS",
  [string]$Caller = "0905123456",
  [string]$Password = "Smart@123"
)

$ErrorActionPreference = "Stop"
$API = "http://localhost:$Port/api/v1"

function Get-Token($email, $pass) {
  (Invoke-RestMethod "$API/auth/login" -Method Post -Body @{ username = $email; password = $pass }).access_token
}
function Auth($tok) { @{ Authorization = "Bearer $tok" } }

# Callers log in with the phone number; the app maps it to the hidden email.
$callerEmail = if ($Caller -like "*@*") { $Caller } else { "$Caller@caller.smartems.app" }

try {
  $callerTok = Get-Token $callerEmail $Password
} catch {
  Write-Host "Khong dang nhap duoc caller $callerEmail." -ForegroundColor Red
  Write-Host "Backend da chay chua?  docker compose ps" -ForegroundColor Yellow
  exit 1
}

$body = @{
  latitude = $Lat; longitude = $Lng
  description = $Description; priority = $Priority
} | ConvertTo-Json

$sos = Invoke-RestMethod "$API/emergencies" -Method Post -Headers (Auth $callerTok) `
  -ContentType "application/json" -Body $body
Write-Host "`nSOS da gui:  id=$($sos.id)  priority=$Priority  ($Lat, $Lng)" -ForegroundColor Green

# Auto-dispatch runs in the background: poll briefly for the Dispatch row.
$disp = Get-Token "dispatcher@smartems.local" $Password
$admin = Get-Token "admin@smartems.local" $Password
$found = $null
foreach ($i in 1..16) {
  Start-Sleep -Milliseconds 500
  $board = @(Invoke-RestMethod "$API/dispatch" -Headers (Auth $disp))
  if ($board.Count -eq 1 -and $board[0] -is [array]) { $board = $board[0] }
  $found = @($board | Where-Object { $_.emergency_id -eq $sos.id })[0]
  if ($found) { break }
}

if (-not $found) {
  Write-Host "Chua co xe nao duoc phan cong." -ForegroundColor Yellow
  Write-Host "Co the auto-dispatch dang TAT, hoac khong con xe ranh." -ForegroundColor Yellow
  Write-Host "Bat lai:  Invoke-RestMethod $API/stats/auto-dispatch -Method Put ..." -ForegroundColor Yellow
  Write-Host "Hoac vao web dieu phoi chon xe bang tay." -ForegroundColor Yellow
  exit 0
}

$drivers = @(Invoke-RestMethod "$API/users?role=driver" -Headers (Auth $admin))
if ($drivers.Count -eq 1 -and $drivers[0] -is [array]) { $drivers = $drivers[0] }
$owner = @($drivers | Where-Object { $_.ambulance_id -eq $found.ambulance_id })[0]

Write-Host "`n==================== DA PHAN CONG ====================" -ForegroundColor Cyan
Write-Host ("  Dispatch id : {0}  ({1})" -f $found.id, $found.status)
Write-Host ("  Xe          : {0}" -f $found.plate_number)
if ($owner) {
  Write-Host ("  TAI XE      : {0}" -f $owner.email) -ForegroundColor Green
  Write-Host ("  Mat khau    : {0}" -f $Password) -ForegroundColor Green
  Write-Host "`n  -> Dang nhap driver-app bang tai khoan tren de thay man NHAN CA." -ForegroundColor Green
} else {
  Write-Host "  Xe nay chua gan tai xe nao - vao Admin web > Nguoi dung de gan." -ForegroundColor Yellow
}
Write-Host "======================================================`n" -ForegroundColor Cyan
Write-Host "Theo doi tren web:  http://localhost:5173  (dispatcher@smartems.local)"
