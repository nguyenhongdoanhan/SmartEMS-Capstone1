/**
 * WebSocket client realtime.
 *
 * Backend: GET /ws?token=<JWT> - server xếp kênh theo role, caller nằm trên kênh user:{id}.
 * Message dạng JSON, ví dụ: {"type":"trip_status","trip_id":1,"status":"DRIVER_EN_ROUTE"}
 * Khi MOCK_MODE=true thì dùng mockEngine thay cho kết nối thật (cùng interface trả về).
 *
 * Kết nối thật TỰ NỐI LẠI: trước đây socket chết một lần (điện thoại ngủ, mạng chập chờn,
 * backend khởi động lại) là app im lặng mãi - người gọi kẹt ở "Đang tìm xe" dù xe đã chở
 * bệnh nhân tới viện. Giờ:
 *   - gửi `ping` mỗi 20 giây; 10 giây không có bất kỳ message nào thì coi là socket chết;
 *   - đóng bất thường thì nối lại với độ trễ 1s, 2s, 4s ... tối đa 10s;
 *   - 4401 (token hết hạn) và close() chủ động thì KHÔNG nối lại.
 *
 * @param {string} token JWT sau khi đăng nhập
 * @param {(msg: object) => void} onMessage nhận mỗi event JSON
 * @param {(status: 'connected'|'closed'|'error'|'unauthorized') => void} onStatusChange
 *   trạng thái kết nối; 'unauthorized' = token bị từ chối (mã close 4401 của backend).
 *   'connected' được gọi lại sau MỖI lần nối thành công, kể cả nối lại.
 * @returns {{ close: () => void }}
 */
import { ENV } from '../config/env';
import { mockEngine } from './mock/mockEngine';

const PING_EVERY_MS = 20000;
const DEAD_AFTER_MS = 10000;
const BACKOFF_MAX_MS = 10000;

export function connectSocket(token, onMessage, onStatusChange) {
  if (ENV.MOCK_MODE) {
    const unsubscribe = mockEngine.subscribe(onMessage);
    onStatusChange?.('connected');
    return {
      isMock: true,
      close: () => {
        unsubscribe();
        onStatusChange?.('closed');
      },
    };
  }

  let ws = null;
  let stopped = false;
  let attempt = 0;
  let retryTimer = null;
  let pingTimer = null;
  let deadTimer = null;

  const clearTimers = () => {
    clearInterval(pingTimer);
    clearTimeout(deadTimer);
    clearTimeout(retryTimer);
  };

  const armDeadline = () => {
    clearTimeout(deadTimer);
    deadTimer = setTimeout(() => {
      // Không nghe được gì từ server: kết nối treo ngầm. Đóng để kích hoạt nối lại.
      try { ws?.close(); } catch (err) { /* đã đóng */ }
    }, PING_EVERY_MS + DEAD_AFTER_MS);
  };

  const scheduleRetry = () => {
    if (stopped) return;
    const delay = Math.min(1000 * 2 ** attempt, BACKOFF_MAX_MS);
    attempt += 1;
    retryTimer = setTimeout(open, delay);
  };

  function open() {
    if (stopped) return;
    const socket = new WebSocket(`${ENV.WS_URL}?token=${encodeURIComponent(token)}`);
    ws = socket;

    socket.onopen = () => {
      attempt = 0;
      onStatusChange?.('connected');
      armDeadline();
      clearInterval(pingTimer);
      pingTimer = setInterval(() => {
        try { socket.send('ping'); } catch (err) { /* onclose sẽ xử lý */ }
      }, PING_EVERY_MS);
    };
    socket.onmessage = (event) => {
      armDeadline(); // pong hay message nghiệp vụ đều chứng tỏ kết nối còn sống
      try {
        const data = typeof event.data === 'string' ? JSON.parse(event.data) : event.data;
        if (data && data.type === 'pong') return;
        onMessage(data);
      } catch (err) {
        // message không phải JSON hợp lệ - bỏ qua, không làm sập client
      }
    };
    socket.onerror = () => onStatusChange?.('error');
    socket.onclose = (event) => {
      if (ws !== socket) return; // socket cũ đã bị thay thế
      clearInterval(pingTimer);
      clearTimeout(deadTimer);
      if (event?.code === 4401) {
        stopped = true;
        onStatusChange?.('unauthorized');
        return;
      }
      onStatusChange?.('closed');
      scheduleRetry();
    };
  }

  open();

  return {
    isMock: false,
    close: () => {
      stopped = true;
      clearTimers();
      try {
        ws?.close();
      } catch (err) {
        // đã đóng từ trước
      }
    },
  };
}
