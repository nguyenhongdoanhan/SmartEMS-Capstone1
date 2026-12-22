/**
 * CỔNG RA DUY NHẤT của tầng dữ liệu.
 * Store/UI chỉ import từ đây, không import trực tiếp api.js hay mockApi.js.
 * Khi chuyển giữa demo (mock) và backend thật, chỉ cần đổi EXPO_PUBLIC_MOCK_MODE trong .env.
 */
import { ENV } from '../config/env';
import * as real from './api';
import * as mock from './mock/mockApi';

const impl = ENV.MOCK_MODE ? mock : real;

export const authApi = impl.authApi;
export const emergencyApi = impl.emergencyApi;
export const hospitalsApi = impl.hospitalsApi;

// Token chỉ có ý nghĩa với backend thật; mock bỏ qua nhưng vẫn an toàn khi gọi.
export const setAuthToken = real.setAuthToken;
export const setUnauthorizedHandler = real.setUnauthorizedHandler;

/**
 * Endpoint phía TÀI XẾ. Chỉ tồn tại ở backend thật - mock không có bản tương ứng.
 * store/driverShift.js gọi chúng khi ENV.MOCK_MODE = false; khi MOCK_MODE = true
 * nó dùng scheduler giả lập nội bộ và KHÔNG chạm tới các hàm này.
 * Giữ đường lùi này có chủ đích: nếu backend sập ngay trước buổi bảo vệ, bật
 * MOCK_MODE=true là có demo đầy đủ (giảm thiểu rủi ro R2/R3 trong PMP 6.2).
 */
export const dispatchApi = real.dispatchApi;
export const ambulanceApi = real.ambulanceApi;
export const usersApi = real.usersApi;
export const routingApi = real.routingApi;
