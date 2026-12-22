/**
 * API client gọi backend FastAPI THẬT (chế độ MOCK_MODE=false).
 * Interface: authApi.{login, register, me}, emergencyApi.createSOS
 * - cùng interface với services/mock/mockApi.js, được chọn ở services/index.js.
 * Payload/response bám đúng schema backend (schemas/auth.py, schemas/emergency.py).
 */
import { ENV } from '../config/env';

let authToken = null;
let onUnauthorized = null;

/** Gán token sau khi đăng nhập - tự gắn header Authorization cho mọi request. */
export function setAuthToken(token) {
  authToken = token;
}

/**
 * Đăng ký hàm chạy khi backend trả 401 cho một request ĐÃ gửi kèm token.
 *
 * Token JWT hết hạn sau 60 phút, nhưng phiên được lưu trên máy nên app vẫn mở lên với
 * một token đã chết. Trước đây lỗi chỉ hiện chữ "Invalid or expired token" ngay trên nút
 * gửi SOS và người dùng bị kẹt: thoát app mở lại vẫn y vậy, vì phiên cũ vẫn nằm đó.
 * Giờ 401 = tự đăng xuất để màn Đăng nhập hiện ra.
 */
export function setUnauthorizedHandler(fn) {
  onUnauthorized = fn;
}

export class ApiError extends Error {
  constructor(status, message) {
    super(message || `Lỗi máy chủ (HTTP ${status})`);
    this.name = 'ApiError';
    this.status = status;
  }
}

/** Hạn chờ tối đa cho một request (ms). */
const TIMEOUT_MS = 12000;

/**
 * fetch kèm hạn chờ.
 *
 * React Native KHÔNG đặt timeout mặc định cho fetch. Nếu IP backend trong .env đã cũ
 * (máy tính đổi IP do DHCP), điện thoại khác Wi-Fi, hoặc firewall chặn cổng, thì request
 * treo vô hạn: app đứng mãi ở màn splash và người dùng không hiểu chuyện gì xảy ra.
 * Cắt sau TIMEOUT_MS rồi báo lỗi kèm địa chỉ đang gọi để biết ngay phải sửa ở đâu.
 */
async function fetchWithTimeout(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } catch (err) {
    const why = err?.name === 'AbortError'
      ? `máy chủ không phản hồi sau ${TIMEOUT_MS / 1000}s`
      : 'không kết nối được';
    // Địa chỉ được tự dò theo IP máy chạy Metro (config/env.js), nên đổi mạng không cần sửa
    // .env: chỉ cần mở lại app từ Expo Go để nó lấy IP mới (test case Sprint 5 / Deployment TC_07).
    const hint = ENV.DETECTED_HOST
      ? 'Kiểm tra điện thoại và máy tính chung Wi-Fi và backend đã bật. Nếu vừa đổi mạng, mở lại app từ Expo Go để dò IP mới.'
      : 'Kiểm tra điện thoại và máy tính chung Wi-Fi, backend đã bật, và EXPO_PUBLIC_API_URL trong .env còn đúng.';
    throw new ApiError(0, `Lỗi mạng: ${why} (${ENV.API_URL}). ${hint}`);
  } finally {
    clearTimeout(timer);
  }
}

async function request(path, { method = 'GET', body } = {}) {
  const res = await fetchWithTimeout(`${ENV.API_URL}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    let detail = '';
    try {
      const j = await res.json();
      detail = typeof j.detail === 'string' ? j.detail : '';
    } catch {
      // response không phải JSON - bỏ qua
    }
    // Chỉ coi là "phiên hết hạn" khi request này CÓ gửi token. Gọi không token mà bị 401
    // là chuyện khác (chưa đăng nhập), không được đá người dùng ra.
    if (res.status === 401 && authToken && onUnauthorized) {
      onUnauthorized();
      throw new ApiError(401, 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.');
    }
    throw new ApiError(res.status, detail);
  }
  return res.status === 204 ? null : res.json();
}

export const authApi = {
  /** POST /auth/register - body JSON { email, password, full_name, phone } */
  register: (data) => request('/auth/register', { method: 'POST', body: data }),

  /** POST /auth/login - backend dùng OAuth2PasswordRequestForm => form-encoded, KHÔNG phải JSON. */
  login: async (email, password) => {
    const body = `username=${encodeURIComponent(email)}&password=${encodeURIComponent(password)}`;
    const res = await fetchWithTimeout(`${ENV.API_URL}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    });
    if (!res.ok) {
      let detail = '';
      try {
        const j = await res.json();
        detail = j.detail || '';
      } catch {
        // bỏ qua
      }
      throw new ApiError(res.status, detail || 'Email hoặc mật khẩu không đúng');
    }
    return res.json(); // Token { access_token, token_type }
  },

  /** GET /auth/me - trả về UserOut { id, email, full_name, role } */
  me: () => request('/auth/me'),
};

export const emergencyApi = {
  /** POST /emergencies - body { latitude, longitude, description, address, priority } */
  createSOS: (data) => request('/emergencies', { method: 'POST', body: data }),

  /** GET /emergencies/{id} - chi tiết + xe + dòng thời gian (C-04 Tracking). */
  get: (emergencyId) => request(`/emergencies/${emergencyId}`),

  /** GET /emergencies/mine - ca đang chạy của tôi (null nếu không có).
   *  Dùng khi mở lại app để khôi phục đúng màn đang theo dõi. */
  myActive: () => request('/emergencies/mine'),

  /** GET /emergencies/mine/history - lịch sử ca của tôi (C-08). */
  myHistory: () => request('/emergencies/mine/history'),

  /** POST /emergencies/{id}/rating - body { stars, note } (C-05). */
  rateTrip: (emergencyId, stars, note) =>
    request(`/emergencies/${emergencyId}/rating`, { method: 'POST', body: { stars, note } }),

  /** DELETE /emergencies/{id} - hủy khi chưa phân xe (C-03). */
  cancelSOS: (emergencyId) => request(`/emergencies/${emergencyId}`, { method: 'DELETE' }),

  /** POST /emergencies/{id}/cancel-request - body { reason }.
   *  Chưa tài xế nào nhận -> huỷ ngay ({result:'CANCELLED'}); tài xế đã nhận -> chỉ GỬI YÊU CẦU,
   *  điều phối viên gọi lại xác minh rồi quyết định ({result:'REQUESTED'}). 409 khi xe đã tới nơi. */
  requestCancel: (emergencyId, reason) =>
    request(`/emergencies/${emergencyId}/cancel-request`, { method: 'POST', body: { reason } }),
};

export const hospitalsApi = {
  /** GET /hospitals[?near=lat,lng] - gần nhất trước (D-05/D-06 chọn BV đích). */
  nearby: (lat, lng, { rank } = {}) =>
    request(
      `/hospitals${lat != null && lng != null
        ? `?near=${lat},${lng}${rank ? `&rank=${rank}` : ''}`
        : ''}`,
    ),
};

export const usersApi = {
  /**
   * GET /users/me/ambulance - xe được gán cho tài xế đang đăng nhập.
   * Tài xế KHÔNG phát GPS hay nhận ca được nếu chưa có xe: backend trả 409 và
   * app hiển thị hướng dẫn liên hệ admin (không phải lỗi mạng).
   */
  myAmbulance: () => request('/users/me/ambulance'),
};

export const dispatchApi = {
  /** GET /dispatch/mine - ca đang chờ/đang chạy của xe tôi (khôi phục khi mở app). */
  mine: () => request('/dispatch/mine'),
  accept: (dispatchId) => request(`/dispatch/${dispatchId}/accept`, { method: 'POST' }),
  reject: (dispatchId) => request(`/dispatch/${dispatchId}/reject`, { method: 'POST' }),
  /** status: EN_ROUTE | ON_SCENE | TRANSPORTING | AT_HOSPITAL | RETURNING | AVAILABLE */
  setTripStatus: (tripId, status) =>
    request(`/dispatch/trips/${tripId}/status`, { method: 'PATCH', body: { status } }),
  /** D-05/D-06: chọn bệnh viện đích cho chuyến. */
  setHospital: (tripId, hospitalId) =>
    request(`/dispatch/trips/${tripId}/hospital`, { method: 'PATCH', body: { hospital_id: hospitalId } }),
  /** D-04: gửi phiếu triage / AVPU cho khoa cấp cứu. */
  setPatientNote: (tripId, patientNote, triageLevel) =>
    request(`/dispatch/trips/${tripId}/patient-note`, {
      method: 'PATCH',
      body: { patient_note: patientNote, triage_level: triageLevel },
    }),
};

export const ambulanceApi = {
  /** POST /ambulances/{id}/location - 204. `client_sent_at` để backend đo độ trễ. */
  postLocation: (ambulanceId, data) =>
    request(`/ambulances/${ambulanceId}/location`, { method: 'POST', body: data }),
  /** PATCH /ambulances/{id}/status - chỉ AVAILABLE (vào ca) hoặc OFFLINE (hết ca). */
  setStatus: (ambulanceId, status) =>
    request(`/ambulances/${ambulanceId}/status`, { method: 'PATCH', body: { status } }),
};

export const routingApi = {
  /** GET /routing/route - tuyến + ETA, backend tự fallback khi OSRM chết. */
  route: (fromLat, fromLng, toLat, toLng) =>
    request(`/routing/route?origin=${fromLat},${fromLng}&destination=${toLat},${toLng}`),
};
