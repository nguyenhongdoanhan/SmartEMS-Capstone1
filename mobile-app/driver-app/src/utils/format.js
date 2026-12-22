/**
 * Định dạng số để hiển thị, chịu được dữ liệu THIẾU.
 *
 * Vì sao cần: backend hoàn toàn có thể trả `null` cho khoảng cách / ETA — xe chưa có
 * fix GPS, OSRM không tính được tuyến, hoặc message `reassign_offer` vốn không mang
 * trường đó. Màn hình gọi thẳng `caseData.distanceKm.toFixed(1)` thì **sập cả app**
 * (`Cannot read properties of undefined`). Xem tong_hop.md §6.0f.
 *
 * Quy ước: không có số thì hiện dấu gạch ngang, KHÔNG hiện "0 km" vì 0 là một giá trị
 * có nghĩa khác hẳn (xe đang ở ngay tại chỗ).
 */

const DASH = '—';

/** Số hữu hạn thật sự? (loại null, undefined, NaN, Infinity, chuỗi) */
export const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

/** `12.3 km` · `—` khi không có số. */
export const formatKm = (v, digits = 1) => (isNum(v) ? `${v.toFixed(digits)} km` : DASH);

/** `7 phút` · `—` khi không có số. */
export const formatMinutes = (v) => (isNum(v) ? `${Math.max(0, Math.round(v))} phút` : DASH);

/** Số nguyên để hiện trong ô thống kê; không có thì gạch ngang. */
export const formatCount = (v) => (isNum(v) ? String(Math.round(v)) : DASH);
