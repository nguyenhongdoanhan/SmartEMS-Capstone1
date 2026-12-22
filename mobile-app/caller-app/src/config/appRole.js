/**
 * Vai trò mà BẢN BUILD này bị khóa vào.
 *
 *   null     -> app gộp "1 app 2 vai trò" (mobile-app/): đăng nhập theo tài khoản, không khóa
 *   'caller' -> caller-app/: chỉ tài khoản người gọi đăng nhập được
 *   'driver' -> driver-app/: chỉ tài khoản tài xế đăng nhập được
 *
 * File này là file DUY NHẤT khác nhau giữa ba app. caller-app/ và driver-app/ được sinh
 * ra từ mobile-app/src bằng tools/sync_mobile_apps.ps1, script đó ghi đè file này.
 * Đừng sửa tay trong caller-app/ hay driver-app/ - sửa ở mobile-app/src rồi chạy lại script.
 *
 * Khóa ở app chỉ để giao diện không cho người dùng vào nhầm; chốt chặn thật vẫn là RBAC
 * ở backend (tài khoản caller gọi endpoint của driver sẽ nhận 403).
 */
export const APP_ROLE = 'caller';
