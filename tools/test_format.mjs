/**
 * Kiểm các hàm định dạng số dùng chung (mobile-app/src/utils/format.js).
 *
 * Vì sao cần: màn D-02 từng gọi thẳng `caseData.distanceKm.toFixed(1)`. Backend trả
 * `null` (xe chưa có fix GPS, hoặc message reassign_offer không mang trường đó) là
 * **sập cả app** với `Cannot read properties of undefined (reading 'toFixed')`.
 * Bundle vẫn sạch, test API vẫn xanh. Xem tong_hop.md §6.0f.
 *
 * Chạy: node tools/test_format.mjs
 */
import { formatCount, formatKm, formatMinutes, isNum } from '../mobile-app/src/utils/format.js';

let pass = 0;
const failures = [];
const ok = (cond, label) => {
  if (cond) { pass++; console.log(`  PASS  ${label}`); }
  else { failures.push(label); console.log(`  FAIL  ${label}`); }
};

const DASH = '—';

console.log('\n=== giá trị THIẾU không được làm sập ===');
// Mỗi dòng dưới đây tương ứng một kiểu dữ liệu backend thật sự có thể trả về.
for (const [v, name] of [[null, 'null'], [undefined, 'undefined'], [NaN, 'NaN'],
                         [Infinity, 'Infinity'], ['12.3', 'chuỗi']]) {
  ok(formatKm(v) === DASH, `TC-FMT-01 formatKm(${name}) -> '${DASH}'`);
  ok(formatMinutes(v) === DASH, `TC-FMT-02 formatMinutes(${name}) -> '${DASH}'`);
  ok(formatCount(v) === DASH, `TC-FMT-03 formatCount(${name}) -> '${DASH}'`);
}

console.log('\n=== số hợp lệ vẫn hiển thị đúng ===');
ok(formatKm(12.34) === '12.3 km', 'TC-FMT-04 formatKm(12.34) -> 12.3 km');
ok(formatKm(1.25, 2) === '1.25 km', 'TC-FMT-05 formatKm có tham số số lẻ');
ok(formatMinutes(7.4) === '7 phút', 'TC-FMT-06 formatMinutes làm tròn');
ok(formatCount(3) === '3', 'TC-FMT-07 formatCount(3) -> 3');

console.log('\n=== số 0 là giá trị CÓ NGHĨA, không phải thiếu ===');
// Xe đang đứng ngay tại chỗ khác hẳn với "không biết ở đâu".
ok(formatKm(0) === '0.0 km', 'TC-FMT-08 formatKm(0) hiện 0.0 km, KHÔNG phải gạch ngang');
ok(formatMinutes(0) === '0 phút', 'TC-FMT-09 formatMinutes(0) hiện 0 phút');
ok(isNum(0) === true, 'TC-FMT-10 isNum(0) là true');
ok(isNum(null) === false, 'TC-FMT-11 isNum(null) là false');

console.log('\n======================================================');
if (failures.length === 0) console.log(` ALL PASSED   ${pass} assertions`);
else {
  console.log(` PASS: ${pass}   FAIL: ${failures.length}`);
  failures.forEach((f) => console.log(`   - ${f}`));
}
console.log('======================================================');
process.exit(failures.length ? 1 : 0);
