/**
 * Cấu hình môi trường cho app SmartEMS (caller + driver, "1 app 2 vai trò").
 * Expo tự động expose biến EXPO_PUBLIC_* từ file .env vào process.env lúc build.
 *
 * ĐỊA CHỈ BACKEND TỰ DÒ - không cần sửa .env mỗi lần đổi mạng.
 *
 * Vì sao: máy chạy backend lấy IP qua DHCP nên đổi liên tục (đổi Wi-Fi, khởi động lại
 * router, chuyển giữa 2.4GHz/5GHz). Mỗi lần đổi mà .env ghi cứng IP cũ thì app gọi vào
 * một địa chỉ không tồn tại - lỗi này đã làm hỏng hai buổi chạy thử. Nhưng Expo Go
 * BUỘC phải biết IP thật mới tải được bundle, nên ta lấy luôn IP đó: Metro chạy cùng
 * máy với backend, chỉ khác cổng.
 *
 * Thứ tự ưu tiên:
 *   1. EXPO_PUBLIC_API_URL trong .env - chỉ định tay, dùng khi backend ở máy khác
 *   2. IP của Metro + BACKEND_PORT - mặc định, tự đúng mọi lúc
 *   3. 10.0.2.2 - đường lùi cho giả lập Android khi không dò được
 */
import Constants from 'expo-constants';

import { APP_ROLE } from './appRole';

/** Cổng backend FastAPI trên máy tính (docker-compose map 8001 -> 8000). */
const BACKEND_PORT = process.env.EXPO_PUBLIC_BACKEND_PORT || '8001';

/**
 * IP máy đang chạy Metro, moi từ URL mà Expo Go dùng để tải bundle.
 * Tên trường đổi theo phiên bản Expo nên thử lần lượt vài chỗ.
 * Trả null khi chạy bản build thật (không có dev server).
 */
function metroHost() {
  const raw =
    Constants.expoConfig?.hostUri ||
    Constants.expoGoConfig?.debuggerHost ||
    Constants.manifest2?.extra?.expoGo?.debuggerHost ||
    Constants.manifest?.debuggerHost ||
    '';
  const host = String(raw).split('/')[0].split('?')[0].split(':')[0].trim();
  // Chỉ nhận IPv4; 'localhost' trên điện thoại là chính nó, vô nghĩa ở đây.
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(host) ? host : null;
}

const HOST = metroHost();

const API_URL =
  process.env.EXPO_PUBLIC_API_URL ||
  (HOST ? `http://${HOST}:${BACKEND_PORT}/api/v1` : 'http://10.0.2.2:8000/api/v1');

const WS_URL =
  process.env.EXPO_PUBLIC_WS_URL ||
  (HOST ? `ws://${HOST}:${BACKEND_PORT}/ws` : 'ws://10.0.2.2:8000/ws');

export const ENV = {
  /** null (app gộp) | 'caller' | 'driver' - xem config/appRole.js */
  APP_ROLE,

  /** Địa chỉ REST API của backend FastAPI (tự dò, xem ghi chú đầu file). */
  API_URL,

  /** Endpoint WebSocket realtime của backend. */
  WS_URL,

  /** IP đã dò được, để màn Cài đặt hiện cho người dùng biết đang gọi vào đâu. */
  DETECTED_HOST: HOST,

  /** Google Maps API key (dùng khi build app thật trên Android; Expo Go vẫn chạy được khi trống). */
  GOOGLE_MAPS_API_KEY: process.env.EXPO_PUBLIC_GOOGLE_MAPS_API_KEY || '',

  /** true = chạy bằng dữ liệu giả lập (demo không cần backend). Mặc định true cho an toàn. */
  MOCK_MODE: (process.env.EXPO_PUBLIC_MOCK_MODE ?? 'true') !== 'false',
};
