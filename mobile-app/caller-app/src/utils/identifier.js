/**
 * Quy tắc cho ô "định danh" ở màn đăng nhập (SĐT hoặc email).
 *
 * Tách khỏi màn hình để kiểm được bằng máy: bug từng xảy ra là app tài xế mở lên
 * với BÀN PHÍM SỐ (không có chữ cái) và bộ lọc xoá sạch chữ cho tới khi có '@',
 * nên không ai gõ nổi `driver1@smartems.local`. Bundle vẫn sạch, test API vẫn xanh.
 * Xem tong_hop.md §6.0d.
 *
 * `role`: null (app gộp) | 'caller' (chỉ SĐT) | 'driver' (chỉ email).
 */

export const isPhoneValid = (v) => /^0\d{9}$/.test(String(v));
export const isEmailValid = (v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(v));

/**
 * Ô đang ở chế độ email hay số?
 * Dựa vào "có ký tự KHÔNG phải chữ số", KHÔNG dựa vào dấu '@': ô trống mà coi là số
 * thì bàn phím số hiện lên và người dùng không có chữ cái để gõ dấu '@'.
 */
export const isEmailMode = (v, role) => {
  if (role === 'driver') return true;
  if (role === 'caller') return false;
  return /[^\d]/.test(String(v || ''));
};

/** Lọc ký tự khi gõ. Chỉ bản chỉ-SĐT mới được lọc; lọc sớm là nguyên nhân của bug. */
export const sanitizeIdentifier = (v, role) =>
  role === 'caller' ? String(v).replace(/\D/g, '') : String(v).trim();

/** Kiểu bàn phím. 'phone-pad' chỉ dành cho bản chỉ-SĐT. */
export const keyboardTypeFor = (v, role) => {
  if (role === 'caller') return 'phone-pad';
  return isEmailMode(v, role) ? 'email-address' : 'default';
};

/** Giới hạn ký tự: email dài hơn SĐT nhiều. */
export const maxLengthFor = (role) => (role === 'caller' ? 10 : 120);

/** Đủ điều kiện bấm Đăng nhập chưa (chưa tính mật khẩu). */
export const isIdentifierValid = (v, role) =>
  isEmailMode(v, role) ? isEmailValid(v) : isPhoneValid(v);
