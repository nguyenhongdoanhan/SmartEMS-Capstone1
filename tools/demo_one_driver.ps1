<#
.SYNOPSIS
  Demo with ONE driver phone: switch every other ambulance OFFLINE so matching can only
  pick the ambulance whose driver app is actually open.

.DESCRIPTION
  Matching only considers ambulances that are AVAILABLE or RETURNING (and have a driver).
  The seeded ambulances are all AVAILABLE, so without this the SOS may be assigned to an
  ambulance nobody is operating. This script logs in as admin and uses
  PATCH /ambulances/{id}/status. Ambulances in the middle of a trip are skipped.

.PARAMETER KeepPlate
  The ambulance whose driver phone is running (driver1 = 43A-00001, driver2 = 43A-00002 ...).

.PARAMETER Restore
  Put every ambulance back to AVAILABLE after the demo.

.EXAMPLE
  pwsh -File tools/demo_one_driver.ps1 -KeepPlate 43A-00001
  pwsh -File tools/demo_one_driver.ps1 -Restore
#>
param(
  [string]$ApiUrl = "http://localhost:8000/api/v1",
  [string]$KeepPlate = "43A-00001",
  [string]$AdminEmail = "admin@smartems.local",
  [string]$Password = "Smart@123",
  [switch]$Restore
)

$ErrorActionPreference = "Stop"
$body = "username=$([uri]::EscapeDataString($AdminEmail))&password=$([uri]::EscapeDataString($Password))"
$token = (Invoke-RestMethod -Uri "$ApiUrl/auth/login" -Method Post -Body $body `
    -ContentType "application/x-www-form-urlencoded").access_token
$h = @{ Authorization = "Bearer $token" }

$ambs = @(Invoke-RestMethod -Uri "$ApiUrl/ambulances" -Headers $h)
if ($ambs.Count -eq 1 -and $ambs[0] -is [array]) { $ambs = $ambs[0] }   # PowerShell 5.1 array quirk

$inTrip = "DISPATCHED", "EN_ROUTE", "ON_SCENE", "TRANSPORTING", "AT_HOSPITAL"
foreach ($a in $ambs) {
  $want = if ($Restore -or $a.plate_number -eq $KeepPlate) { "AVAILABLE" } else { "OFFLINE" }
  if ($a.status -eq $want) { Write-Host ("= {0,-10} already {1}" -f $a.plate_number, $want); continue }
  if ($inTrip -contains $a.status) { Write-Host ("! {0,-10} is {1}, skipped" -f $a.plate_number, $a.status); continue }
  $json = @{ status = $want } | ConvertTo-Json
  Invoke-RestMethod -Uri "$ApiUrl/ambulances/$($a.id)/status" -Method Patch -Headers $h `
      -Body $json -ContentType "application/json" | Out-Null
  Write-Host ("> {0,-10} {1} -> {2}" -f $a.plate_number, $a.status, $want)
}
if (-not $Restore) { Write-Host "`nOnly $KeepPlate can be dispatched now." }
