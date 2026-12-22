# Theo dõi GPS từ app tài xế đổ về, cập nhật mỗi 2 giây.
#
# Dùng khi kiểm thử tính năng "theo dõi xe thời gian thực": cầm điện thoại bật trực,
# nhìn màn hình này để biết bản tin GPS có thật sự tới backend hay không. Không đoán
# qua giao diện app - app vẫn vẽ chấm xanh từ GPS máy dù việc đẩy lên server đang hỏng.
#
#   .\tools\watch_gps.ps1          # theo dõi liên tục, Ctrl+C để dừng
#   .\tools\watch_gps.ps1 -Once    # in một lần rồi thoát

param(
    [switch]$Once,
    [int]$IntervalSeconds = 2
)

$ErrorActionPreference = 'Stop'
$container = 'smartems-db-1'

function Get-Snapshot {
    $sql = @"
SELECT a.id, a.plate_number, a.status,
       COALESCE(to_char(a.last_seen_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'HH24:MI:SS'), '--') AS seen,
       COALESCE(ROUND(EXTRACT(EPOCH FROM (now() - a.last_seen_at))::numeric, 0)::text, '--') AS ago_s,
       (SELECT count(*) FROM gps_locations g WHERE g.ambulance_id = a.id) AS points
FROM ambulances a ORDER BY a.id;
"@
    docker exec $container psql -U smartems -d smartems -t -A -F '|' -c $sql
}

function Show-Snapshot {
    $rows = Get-Snapshot
    Write-Host ''
    Write-Host ("  {0}   (Ctrl+C de dung)" -f (Get-Date -Format 'HH:mm:ss')) -ForegroundColor DarkGray
    Write-Host '  ID  BIEN SO      TRANG THAI   LAN CUOI   CACH DAY   SO DIEM'
    Write-Host '  --  -----------  -----------  ---------  ---------  -------'
    $total = 0
    foreach ($r in $rows) {
        if (-not $r.Trim()) { continue }
        $c = $r.Split('|')
        $ago = $c[4].Trim()
        $total += [int]$c[5].Trim()
        # Xanh = vua co ban tin (<15s), vang = cu, xam = chua bao gio
        $color = 'DarkGray'
        if ($ago -ne '--') { $color = if ([double]$ago -lt 15) { 'Green' } else { 'Yellow' } }
        $agoText = if ($ago -eq '--') { 'chua co' } else { "$ago s truoc" }
        Write-Host ("  {0,-3} {1,-12} {2,-12} {3,-10} {4,-10} {5,7}" -f `
            $c[0].Trim(), $c[1].Trim(), $c[2].Trim(), $c[3].Trim(), $agoText, $c[5].Trim()) -ForegroundColor $color
    }
    Write-Host ("  Tong diem GPS trong DB: {0}" -f $total) -ForegroundColor Cyan
    if ($total -eq 0) {
        Write-Host '  => Chua co diem nao. App chua bat truc, hoac chua cap quyen vi tri,' -ForegroundColor Red
        Write-Host '     hoac dien thoai khong goi duoc backend (kiem tra IP trong .env).' -ForegroundColor Red
    }
}

if ($Once) { Show-Snapshot; return }
while ($true) { Show-Snapshot; Start-Sleep -Seconds $IntervalSeconds }
