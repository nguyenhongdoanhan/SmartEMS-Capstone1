/**
 * Tắt hai cảnh báo chạm vô hại của React Native khi thao tác trên bản đồ.
 *
 * Hiện tượng: phóng to/thu nhỏ bản đồ bằng hai ngón thì Metro xả liên tục
 *   "Cannot record touch end without a touch start" + "Touch Bank: [...]"
 *
 * Nguyên nhân: react-native-maps là view NATIVE, nó nuốt luôn sự kiện touch start
 * của ngón thứ hai; phía JS chỉ nhận được touch end nên sổ theo dõi chạm
 * (ResponderTouchHistoryStore) không tìm thấy bản ghi tương ứng và kêu lên.
 * Đây là console.warn nằm trong `if (__DEV__)` của CHÍNH React Native
 * (node_modules/react-native/src/private/renderer/events/ResponderTouchHistoryStore.js),
 * không phải lỗi trong code dự án, và bản build thật không hề có.
 *
 * Vì sao vẫn phải chặn: mỗi lần kêu nó in ra một chuỗi JSON dài qua cầu nối sang
 * Metro, pinch bản đồ vài giây là hàng trăm dòng - vừa trôi mất log thật đang cần
 * đọc, vừa làm khựng luồng JS đúng lúc tài xế đang thao tác.
 *
 * Chỉ nuốt ĐÚNG hai câu này; mọi cảnh báo khác vẫn hiện nguyên vẹn.
 */
const MUTED = [
  'Cannot record touch end without a touch start',
  'Cannot record touch move without a touch start',
];

export function quietTouchWarnings() {
  if (!__DEV__ || console.warn.__smartemsPatched) return;

  const original = console.warn;
  const patched = (...args) => {
    const first = typeof args[0] === 'string' ? args[0] : '';
    if (MUTED.some((m) => first.startsWith(m))) return;
    original(...args);
  };
  patched.__smartemsPatched = true;
  console.warn = patched;
}
