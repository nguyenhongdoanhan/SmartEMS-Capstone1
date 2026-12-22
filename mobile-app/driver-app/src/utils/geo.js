/**
 * Tiện ích hình học cho map (caller C-04 và driver D-03/D-05/D-07).
 */

const M_PER_DEG = 111320;

/** Khoảng cách 2 điểm {latitude, longitude} theo haversine (km). */
export function haversineKm(a, b) {
  if (!a || !b) return null;
  const rad = Math.PI / 180;
  const dLat = (b.latitude - a.latitude) * rad;
  const dLng = (b.longitude - a.longitude) * rad;
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.latitude * rad) * Math.cos(b.latitude * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(s));
}

/** Ước lượng phút cần đi - giả định tốc độ xe cấp cứu đô thị ~30 km/h. */
export function etaMinutes(km, speedKmh = 30) {
  if (km == null || Number.isNaN(km)) return null;
  return Math.max(1, Math.round((km / speedKmh) * 60));
}

/** Khoảng cách xấp xỉ (m) giữa 2 điểm gần nhau - đủ chính xác cho phạm vi vài km. */
export function approxMeters(a, b) {
  const dLat = (a.latitude - b.latitude) * M_PER_DEG;
  const dLng = (a.longitude - b.longitude) * M_PER_DEG * Math.cos((a.latitude * Math.PI) / 180);
  return Math.sqrt(dLat * dLat + dLng * dLng);
}

/**
 * Đoạn của tuyến gần `point` nhất: `index` là đỉnh ĐẦU của đoạn đó, `meters` là khoảng cách
 * từ điểm tới đoạn.
 *
 * Phải chiếu lên ĐOẠN chứ không phải lấy đỉnh gần nhất: đường thẳng dài thì hai đỉnh cách
 * nhau hàng trăm mét, xe đang chạy giữa đường vẫn bị tính là "lệch tuyến" và đường bị cắt
 * sai chỗ (đặc biệt khi xe gần đích, chỉ còn vài đoạn cuối).
 */
export function nearestOnRoute(point, route) {
  let best = 0;
  let bestD = Infinity;
  const cosLat = Math.cos((point.latitude * Math.PI) / 180);
  for (let i = 0; i < route.length - 1; i += 1) {
    const a = route[i];
    const b = route[i + 1];
    const abx = (b.longitude - a.longitude) * M_PER_DEG * cosLat;
    const aby = (b.latitude - a.latitude) * M_PER_DEG;
    const apx = (point.longitude - a.longitude) * M_PER_DEG * cosLat;
    const apy = (point.latitude - a.latitude) * M_PER_DEG;
    const len2 = abx * abx + aby * aby;
    const t = len2 > 0 ? Math.max(0, Math.min(1, (apx * abx + apy * aby) / len2)) : 0;
    const dx = apx - t * abx;
    const dy = apy - t * aby;
    const d = Math.sqrt(dx * dx + dy * dy);
    if (d < bestD) { bestD = d; best = i; }
  }
  return { index: best, meters: bestD };
}

/** Chiều dài (m) của một đường gấp khúc [{latitude, longitude}, ...]. */
export function pathMeters(path) {
  let len = 0;
  if (!Array.isArray(path)) return len;
  for (let i = 0; i < path.length - 1; i += 1) len += approxMeters(path[i], path[i + 1]);
  return len;
}

const NEAR_FIELD_M = 400;    // trong phạm vi này mới áp kiểm tra "đường vòng bất thường"
const DETOUR_FACTOR = 2.2;    // đường bộ còn lại tối đa 2,2 lần đường chim bay ...
const DETOUR_SLACK_M = 120;   // ... cộng thêm chừng này (hẻm cụt, quay đầu)

/**
 * Phần tuyến CÒN LẠI phía trước `from` để vẽ, hoặc null nếu không nên vẽ.
 *
 * Đầu đường nối đúng vào vị trí xe. Khi xe ở RẤT GẦN đích mà đường bộ còn lại dài vô lý so với
 * khoảng cách thẳng (vd hai điểm cách 30 m mà đường đi vòng 400 m quanh dãy nhà) thì đó gần như
 * chắc chắn là sai số: GPS lệch vài chục mét khiến OSRM "bám" xe hoặc đích vào hai con đường
 * khác nhau / ngược chiều đường một chiều, rồi bắt đi vòng cả khối. Vẽ ra chỉ làm người xem
 * tưởng xe đang chạy lòng vòng, nên bỏ qua; hai ghim vẫn nằm sát nhau trên bản đồ.
 * Ở cự ly xa hơn thì giữ nguyên đường OSRM, kể cả khi nó vòng (đường một chiều có thật).
 */
export function routeAhead(route, from, dest) {
  if (!Array.isArray(route) || route.length < 2 || !from) return null;
  const { index } = nearestOnRoute(from, route);
  const ahead = route.slice(index + 1);
  const path = [from, ...(ahead.length ? ahead : [route[route.length - 1]])];
  if (!dest) return path;
  const straight = approxMeters(from, dest);
  if (straight < NEAR_FIELD_M) {
    let len = 0;
    for (let i = 0; i < path.length - 1; i += 1) len += approxMeters(path[i], path[i + 1]);
    if (len > DETOUR_FACTOR * straight + DETOUR_SLACK_M) return null;
  }
  return path;
}
