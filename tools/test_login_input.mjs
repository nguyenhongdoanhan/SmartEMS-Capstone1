/**
 * Kiểm tra quy tắc ô định danh ở màn đăng nhập (mobile-app/src/utils/identifier.js).
 *
 * Vì sao cần: app tài xế từng mở lên với bàn phím SỐ (không có chữ cái) và bộ lọc xoá
 * sạch chữ cho tới khi gõ được dấu '@' - tức là không bao giờ. Không ai đăng nhập nổi,
 * trong khi bundle sạch và toàn bộ test API vẫn xanh. Đây là logic thuần nên kiểm được
 * bằng máy; xem tong_hop.md §6.0d.
 *
 * Chạy: node tools/test_login_input.mjs
 */
import {
  isEmailMode, isIdentifierValid, keyboardTypeFor, maxLengthFor, sanitizeIdentifier,
} from '../mobile-app/src/utils/identifier.js';

let pass = 0;
const failures = [];
const ok = (cond, label) => {
  if (cond) { pass++; console.log(`  PASS  ${label}`); }
  else { failures.push(label); console.log(`  FAIL  ${label}`); }
};

const DRIVER_EMAIL = 'driver1@smartems.local';
const CALLER_PHONE = '0905123456';

console.log('\n=== driver-app (chỉ email) ===');
// Ô TRỐNG là trạng thái người dùng gặp đầu tiên - đây chính là chỗ bug cũ nằm.
ok(keyboardTypeFor('', 'driver') === 'email-address', 'TC-LOGIN-01 ô trống đã là bàn phím email (không phải phone-pad)');
ok(keyboardTypeFor('d', 'driver') === 'email-address', 'TC-LOGIN-02 gõ chữ đầu vẫn là bàn phím email');
ok(sanitizeIdentifier('driver1', 'driver') === 'driver1', 'TC-LOGIN-03 chữ cái KHÔNG bị bộ lọc xoá');
ok(sanitizeIdentifier(DRIVER_EMAIL, 'driver') === DRIVER_EMAIL, 'TC-LOGIN-04 gõ hết email thì giữ nguyên');
ok(maxLengthFor('driver') >= DRIVER_EMAIL.length, 'TC-LOGIN-05 giới hạn ký tự đủ dài cho email');
ok(isIdentifierValid(DRIVER_EMAIL, 'driver') === true, 'TC-LOGIN-06 email hợp lệ -> bật nút Đăng nhập');
ok(isIdentifierValid(CALLER_PHONE, 'driver') === false, 'TC-LOGIN-07 gõ SĐT vào app tài xế -> không hợp lệ');

console.log('\n=== caller-app (chỉ số) ===');
ok(keyboardTypeFor('', 'caller') === 'phone-pad', 'TC-LOGIN-08 người gọi được bàn phím số');
ok(sanitizeIdentifier('0905abc123456', 'caller') === '0905123456', 'TC-LOGIN-09 chữ bị lọc khỏi ô SĐT');
ok(maxLengthFor('caller') === 10, 'TC-LOGIN-10 SĐT giới hạn 10 số');
ok(isIdentifierValid(CALLER_PHONE, 'caller') === true, 'TC-LOGIN-11 SĐT hợp lệ');
ok(isIdentifierValid('090512', 'caller') === false, 'TC-LOGIN-12 SĐT thiếu số -> không hợp lệ');

console.log('\n=== app gộp (nhận cả hai) ===');
ok(keyboardTypeFor('', null) !== 'phone-pad', 'TC-LOGIN-13 ô trống KHÔNG dùng bàn phím số (tài xế vẫn gõ được chữ)');
ok(sanitizeIdentifier('driver1', null) === 'driver1', 'TC-LOGIN-14 chữ cái không bị xoá');
ok(keyboardTypeFor('driver1', null) === 'email-address', 'TC-LOGIN-15 gõ chữ -> chuyển sang bàn phím email');
ok(isEmailMode('0905123456', null) === false, 'TC-LOGIN-16 toàn chữ số -> chế độ SĐT');
ok(isIdentifierValid(DRIVER_EMAIL, null) === true, 'TC-LOGIN-17 email hợp lệ');
ok(isIdentifierValid(CALLER_PHONE, null) === true, 'TC-LOGIN-18 SĐT hợp lệ');

console.log('\n======================================================');
if (failures.length === 0) console.log(` ALL PASSED   ${pass} assertions`);
else {
  console.log(` PASS: ${pass}   FAIL: ${failures.length}`);
  failures.forEach((f) => console.log(`   - ${f}`));
}
console.log('======================================================');
process.exit(failures.length ? 1 : 0);
