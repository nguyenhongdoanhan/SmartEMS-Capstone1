/**
 * Nhãn tiếng Việt cho từng bước của chuyến xe.
 *
 * Message WS của backend mang HAI khóa (xem tong_hop.md 3.2):
 *   event  - tên EventType: DRIVER_EN_ROUTE, ARRIVED_ON_SCENE, TRIP_COMPLETED...
 *   status - giá trị AmbulanceStatus của FSM: EN_ROUTE, ON_SCENE, AVAILABLE...
 * UI ưu tiên `event` (đúng góc nhìn người dùng), nhưng bảng dưới nhận CẢ HAI
 * để không bao giờ hiện chữ thô nếu một message chỉ có `status`.
 * KHÔNG tự chế trạng thái mới ở FE.
 */
export const STATUS_LABELS = {
  // --- EventType (backend events/event_types.py)
  SOS_CREATED: 'Đã gửi yêu cầu cấp cứu',
  AMBULANCE_ASSIGNED: 'Đã phân công xe cấp cứu',
  DRIVER_ACCEPTED: 'Tài xế đã nhận ca',
  DRIVER_EN_ROUTE: 'Xe đang trên đường tới',
  ARRIVED_ON_SCENE: 'Xe đã tới hiện trường',
  TRANSPORTING: 'Đang vận chuyển tới bệnh viện',
  AT_HOSPITAL: 'Đã tới bệnh viện',
  RETURNING: 'Xe đang quay về trạm',
  TRIP_COMPLETED: 'Hoàn tất ca cấp cứu',

  // --- AmbulanceStatus / EmergencyStatus (backend domain/enums.py)
  CREATED: 'Đã gửi yêu cầu cấp cứu',
  DISPATCHING: 'Đang tìm xe phù hợp',
  ASSIGNED: 'Đã phân công xe cấp cứu',
  DISPATCHED: 'Tài xế đã nhận ca',
  EN_ROUTE: 'Xe đang trên đường tới',
  ON_SCENE: 'Xe đã tới hiện trường',
  IN_PROGRESS: 'Đang xử lý',
  AVAILABLE: 'Hoàn tất ca cấp cứu',
  COMPLETED: 'Hoàn tất ca cấp cứu',
  CANCELLED: 'Đã huỷ yêu cầu',
};

/**
 * Trạng thái kết thúc - sau bước này chuyến xe không cập nhật nữa.
 * Backend gửi event TRIP_COMPLETED kèm status AVAILABLE, nên phải nhận cả hai:
 * chỉ nhận TRIP_COMPLETED thì màn C-04 sẽ treo mãi khi chạy backend thật.
 */
export const FINAL_STATUSES = ['TRIP_COMPLETED', 'AVAILABLE', 'COMPLETED'];

/**
 * Giai đoạn "đang ghép xe" (màn C-03): từ lúc tạo tới khi tài xế lên đường.
 * 'CREATED' là status gốc của EmergencyOut ngay khi POST /emergencies (chưa có event WS).
 */
export const MATCHING_STATUSES = [
  'CREATED', 'SOS_CREATED', 'DISPATCHING',
  'AMBULANCE_ASSIGNED', 'ASSIGNED',
  'DRIVER_ACCEPTED', 'DISPATCHED',
];

/** Mã sự cố hiển thị cho user, vd id 31 -> "EMG-0031" (quy ước FE, backend chỉ có id int). */
export function emergencyCode(id) {
  return `EMG-${String(id).padStart(4, '0')}`;
}

export function statusLabel(status) {
  return STATUS_LABELS[status] || status || '';
}

export function isFinalStatus(status) {
  return FINAL_STATUSES.includes(status);
}

/** Đang ở giai đoạn ghép xe (C-03) hay đã lên đường (C-04)? */
export function isMatchingStatus(status) {
  return MATCHING_STATUSES.includes(status);
}

/** Số giây giữa 2 ISO timestamp (an toàn: lỗi date -> null, âm -> 0). */
export function secondsBetween(aIso, bIso) {
  try {
    const ms = new Date(bIso).getTime() - new Date(aIso).getTime();
    if (Number.isNaN(ms)) return null;
    return Math.max(0, Math.round(ms / 1000));
  } catch (err) {
    return null;
  }
}

/** "8'24\"" - định dạng phút'giây" dùng cho metric phản hồi (C-05/C-08/C-09). */
export function formatMinutesSeconds(totalSeconds) {
  if (totalSeconds == null) return null;
  const m = Math.floor(totalSeconds / 60);
  const s = totalSeconds % 60;
  return `${m}'${String(s).padStart(2, '0')}"`;
}

/** "26/08" từ ISO timestamp (dùng cho card lịch sử C-08). */
export function formatDayMonth(iso) {
  try {
    return new Date(iso).toLocaleDateString('vi-VN', { day: '2-digit', month: '2-digit' });
  } catch (err) {
    return '';
  }
}

/** "12:12" từ ISO timestamp. */
export function formatHm(iso) {
  try {
    return new Date(iso).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
  } catch (err) {
    return '';
  }
}
