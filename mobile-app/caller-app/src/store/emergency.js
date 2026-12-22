/**
 * Store tình huống cấp cứu (zustand) - Emergency đang hoạt động + realtime qua WebSocket.
 * UI không cần biết nguồn event là mock hay backend thật, mọi thứ đi qua handleEvent().
 *
 * GĐ3 bổ sung state cho hành trình SOS (C-03 -> C-04 -> C-05):
 *   ambulance { id, plate, driver, driverPhone, rating, score, coords, etaMinutes, distanceKm }
 *   hospital  { name }
 *   route     [{latitude, longitude}] - polyline hiện tại (xe->hiện trường, rồi ->BV)
 *   tripDistanceKm - tổng quãng đường ca cứu hộ (metric C-05)
 *   rating    - số sao user đánh giá sau ca (C-05)
 */
import { create } from 'zustand';
import { connectSocket } from '../services/socket';
import { emergencyApi, routingApi } from '../services';
import { mockEngine } from '../services/mock/mockEngine';
import { archiveTrip } from './history';
import { useDriverShiftStore } from './driverShift';
import { ENV } from '../config/env';

/** Message thuộc vai tài xế - chuyển sang store ca trực thay vì xử lý ở đây. */
const DRIVER_MESSAGES = ['dispatch_assigned', 'reassign_offer', 'dispatch_rejected', 'dispatch_expired'];

/**
 * Message mà CẢ HAI vai đều cần.
 *
 * `emergency_cancelled` đi tới người gọi (để đóng màn theo dõi) lẫn tài xế đang giữ ca
 * đó (để gỡ màn nhận ca, nếu không nó treo mãi với một ca không còn tồn tại).
 */
const SHARED_MESSAGES = ['emergency_cancelled'];

/**
 * Backend gửi tuyến dạng [[lat, lng], ...] (đường bộ thật từ OSRM); mock gửi sẵn
 * [{latitude, longitude}]. Polyline và marker của react-native-maps chỉ hiểu dạng object -
 * trước đây mảng thô được gán thẳng nên đường đi KHÔNG hiện trên máy người gọi.
 */
export function normalizeRoute(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((p) => (Array.isArray(p) ? { latitude: p[0], longitude: p[1] } : p))
    .filter((p) => p && Number.isFinite(p.latitude) && Number.isFinite(p.longitude));
}

const SYNC_EVERY_MS = 5000;
const TERMINAL = ['TRIP_COMPLETED', 'CANCELLED', 'COMPLETED'];
/** Thứ tự các bước nhìn từ người gọi - dùng để chỉ cho phép đồng bộ đi TIẾN. */
const STEP_ORDER = ['CREATED', 'SOS_CREATED', 'DISPATCHING', 'ASSIGNED', 'AMBULANCE_ASSIGNED',
  'DRIVER_ACCEPTED', 'DRIVER_EN_ROUTE', 'ARRIVED_ON_SCENE', 'TRANSPORTING', 'AT_HOSPITAL',
  'RETURNING', 'TRIP_COMPLETED'];
const stepRank = (s) => STEP_ORDER.indexOf(s);
let syncing = false;

/** State rỗng của 1 chuyến - factory để tránh share tham chiếu mảng route giữa các chuyến. */
const emptyTrip = () => ({
  ambulance: null,
  hospital: null,
  route: [],
  tripDistanceKm: null,
  rating: null,
  /** Yêu cầu huỷ sau khi tài xế nhận: { state: 'PENDING'|'REJECTED', reason, note } | null */
  cancelRequest: null,
});

export const useEmergencyStore = create((set, get) => ({
  /** EmergencyOut của emergency đang hoạt động (null = chưa có) */
  emergency: null,
  /** [{ status, at, plate, eta, hospital }] - dòng thời gian realtime các bước */
  timeline: [],
  /** Trạng thái WS: 'idle' | 'connected' | 'closed' | 'error' | 'unauthorized' */
  wsStatus: 'idle',
  /** Lý do thao tác gần nhất thất bại (vd hủy ca bị từ chối) - null khi không có lỗi. */
  error: null,
  ...emptyTrip(),
  /** socket hiện tại (giấu khỏi UI bằng dấu gạch dưới) */
  _socket: null,

  /** Gọi sau khi đăng nhập thành công - mở 1 kết nối WS duy nhất cho phiên. */
  connectRealtime: (token) => {
    const { _socket } = get();
    if (_socket) return;
    let everConnected = false;
    const socket = connectSocket(
      token,
      (msg) => get().handleEvent(msg),
      (status) => {
        set({ wsStatus: status });
        if (status !== 'connected') return;
        // Nối lại sau khi rớt: các event trong lúc mất kết nối đã mất hẳn -> hỏi server trạng thái thật.
        if (everConnected) get().syncActive();
        everConnected = true;
      },
    );
    // Lưới an toàn: WebSocket có thể im lặng (điện thoại ngủ, mạng chập chờn). Trong lúc có ca
    // đang chạy, cứ 5 giây hỏi server một lần để màn hình không bao giờ kẹt ở trạng thái cũ.
    const poll = setInterval(() => get().syncActive(), SYNC_EVERY_MS);
    set({ _socket: { ...socket, close: () => { clearInterval(poll); socket.close(); } } });
  },

  /** Đóng WS khi đăng xuất. */
  disconnectRealtime: () => {
    const { _socket } = get();
    if (_socket) {
      _socket.close();
      set({ _socket: null, wsStatus: 'idle' });
    }
  },

  /**
   * Đồng bộ ca đang theo dõi với SERVER (nguồn sự thật). Chỉ đi TIẾN: nếu server đã ở bước
   * sau bước đang hiển thị thì nhảy tới đó; không bao giờ lùi lại vì một response cũ.
   * Bắt được mọi event WebSocket bị lỡ (vd xe đã chở bệnh nhân tới viện mà máy người gọi
   * vẫn hiện "Đang tìm xe").
   */
  syncActive: async () => {
    if (ENV.MOCK_MODE || syncing) return;
    const { emergency } = get();
    if (!emergency || TERMINAL.includes(emergency.status)) return;
    syncing = true;
    try {
      const detail = await emergencyApi.get(emergency.id);
      const cur = get().emergency;
      if (!detail || !cur || cur.id !== detail.id || TERMINAL.includes(cur.status)) return;
      if (detail.status === 'CANCELLED') {
        set({ emergency: { ...cur, status: 'CANCELLED' } });
        return;
      }
      const timeline = (detail.timeline || []).map((t) => ({
        status: t.event || t.status,
        fsmStatus: t.status || null,
        at: t.at,
        plate: detail.ambulance?.plate_number || null,
        eta: null,
        hospital: null,
      }));
      const last = timeline[timeline.length - 1];
      if (!last || stepRank(last.status) <= stepRank(cur.status)) return;
      const amb = get().ambulance || {};
      set({
        emergency: { ...cur, status: last.status },
        timeline,
        ambulance: detail.ambulance
          ? {
              ...amb,
              id: detail.ambulance.id,
              plate: detail.ambulance.plate_number,
              driver: detail.ambulance.driver_name || amb.driver || null,
              driverPhone: detail.ambulance.driver_phone || amb.driverPhone || null,
              coords:
                amb.coords ||
                (detail.ambulance.latitude != null
                  ? { latitude: detail.ambulance.latitude, longitude: detail.ambulance.longitude }
                  : null),
            }
          : amb,
      });
    } catch (err) {
      // mất mạng / token hết hạn: lần hỏi sau (5 giây) sẽ thử lại, 401 đã có handler riêng
    } finally {
      syncing = false;
    }
  },

  /** Gửi SOS mới. Trả về EmergencyOut từ API/mock, timeline bắt đầu từ CREATED
   *  (status gốc của EmergencyOut). Event SOS_CREATED trên WS là ECHO từ dispatch
   *  center - C-03 dùng nó làm dấu hiệu "Điều phối viên đã nhận" nên không được gieo sẵn. */
  createSOS: async (data) => {
    const emergency = await emergencyApi.createSOS(data);
    set({
      emergency,
      timeline: [{ status: 'CREATED', at: emergency.created_at }],
      ...emptyTrip(),
    });
    return emergency;
  },

  /**
   * Hủy yêu cầu đang ghép xe (C-03).
   *
   * Backend CHỈ cho hủy khi chưa phân xe; đã có tài xế nhận thì trả 409 (quyền hủy
   * thuộc về điều phối viên). Trước đây lỗi bị nuốt và state vẫn bị dọn, nên người
   * gọi thấy "đã hủy" trong khi xe cứu thương vẫn đang chạy tới - nguy hiểm thật sự.
   * Nay: hủy được mới dọn; không được thì giữ nguyên ca và trả về lý do để màn hình
   * nói rõ cho người dùng.
   *
   * @returns {Promise<{ok: true} | {ok: false, reason: string}>}
   */
  cancelSOS: async () => {
    const { emergency, timeline, ambulance, hospital, tripDistanceKm, rating } = get();
    if (!emergency) return { ok: true };
    try {
      await emergencyApi.cancelSOS(emergency.id);
    } catch (err) {
      const reason =
        err?.status === 409
          ? 'Tài xế đã nhận ca nên không tự hủy được. Hãy gửi yêu cầu hủy để điều phối viên xác nhận.'
          : err?.status === 403 || err?.status === 404
            ? 'Không hủy được yêu cầu này.'
            : 'Không kết nối được máy chủ nên chưa hủy được. Vui lòng thử lại.';
      set({ error: reason });
      return { ok: false, reason };
    }
    archiveTrip({ emergency, timeline, ambulance, hospital, tripDistanceKm, rating, status: 'CANCELED' });
    mockEngine.cancelTrip();
    set({ emergency: null, timeline: [], error: null, ...emptyTrip() });
    return { ok: true };
  },

  /**
   * Yêu cầu hủy SAU KHI tài xế đã nhận ca - đúng thông lệ điều phối cấp cứu: người gọi chỉ
   * XIN hủy, điều phối viên gọi lại xác minh rồi mới cho xe dừng. Trong lúc chờ, xe vẫn chạy.
   *
   * @returns {Promise<{ok: true, result: 'CANCELLED'|'REQUESTED'} | {ok: false, reason: string}>}
   */
  requestCancel: async (reason) => {
    const { emergency, timeline, ambulance, hospital, tripDistanceKm, rating } = get();
    if (!emergency) return { ok: true, result: 'CANCELLED' };
    let res;
    try {
      res = await emergencyApi.requestCancel(emergency.id, reason || null);
    } catch (err) {
      const text =
        err?.status === 409
          ? 'Xe cấp cứu đã tới hiện trường hoặc ca đã kết thúc nên không gửi được yêu cầu hủy. Vui lòng gọi tổng đài.'
          : 'Không gửi được yêu cầu hủy. Vui lòng thử lại.';
      set({ error: text });
      return { ok: false, reason: text };
    }
    if (res?.result === 'CANCELLED') {
      archiveTrip({ emergency, timeline, ambulance, hospital, tripDistanceKm, rating, status: 'CANCELED' });
      mockEngine.cancelTrip();
      set({ emergency: null, timeline: [], error: null, ...emptyTrip() });
      return { ok: true, result: 'CANCELLED' };
    }
    set({ cancelRequest: { state: 'PENDING', reason: reason || null, note: null }, error: null });
    return { ok: true, result: 'REQUESTED' };
  },

  /** Điều phối viên đã xác nhận hủy (nhận emergency_cancelled) -> lưu lịch sử, dọn state. */
  finishCancelled: () => {
    const { emergency, timeline, ambulance, hospital, tripDistanceKm, rating } = get();
    if (!emergency) return;
    archiveTrip({ emergency, timeline, ambulance, hospital, tripDistanceKm, rating, status: 'CANCELED' });
    mockEngine.cancelTrip();
    set({ emergency: null, timeline: [], error: null, ...emptyTrip() });
  },

  /**
   * Gửi đánh giá 5 sao sau ca cứu hộ (C-05).
   *
   * Khác với hủy ca: đánh giá hỏng không gây hiểu nhầm nguy hiểm, nên vẫn hiện sao
   * đã chọn và không chặn người dùng. Nhưng phải trả về kết quả để màn hình biết
   * điểm đã lên máy chủ hay mới chỉ nằm trên máy.
   *
   * @returns {Promise<{ok: boolean}>}
   */
  submitRating: async (stars) => {
    const { emergency } = get();
    if (!emergency) return { ok: false };
    set({ rating: stars });
    try {
      await emergencyApi.rateTrip(emergency.id, stars);
      return { ok: true };
    } catch (err) {
      return { ok: false };
    }
  },

  /** Nơi duy nhất xử lý event realtime đẩy về từ WS (thật hoặc mock). */
  handleEvent: (msg) => {
    if (!msg) return;

    // Message dành cho vai TÀI XẾ đi tiếp sang store ca trực. Socket chỉ có MỘT
    // kết nối cho cả phiên (mở ở AppNavigator), nên đây là chỗ phân nhánh.
    if (DRIVER_MESSAGES.includes(msg.type)) {
      useDriverShiftStore.getState().handleRealtime(msg);
      return;
    }
    // Không `return`: người gọi vẫn phải xử lý tiếp message này ở bên dưới.
    if (SHARED_MESSAGES.includes(msg.type)) {
      useDriverShiftStore.getState().handleRealtime(msg);
    }

    const { emergency, timeline } = get();
    if (!emergency) return;
    // Chỉ nhận event của ca mình đang theo dõi, tránh lẫn SOS của người khác.
    if (msg.emergency_id !== undefined && msg.emergency_id !== emergency.id) return;

    if (msg.type === 'emergency_cancelled') {
      set({ emergency: { ...emergency, status: 'CANCELLED' } });
      return;
    }
    // Điều phối viên từ chối yêu cầu huỷ: xe VẪN đang tới, người gọi phải biết rõ điều đó.
    if (msg.type === 'cancel_rejected') {
      set({ cancelRequest: { state: 'REJECTED', reason: get().cancelRequest?.reason || null,
                             note: msg.note || null } });
      return;
    }

    // Vị trí xe di chuyển trên map (C-04) - cập nhật mượt, KHÔNG thêm dòng timeline
    if (msg.type === 'ambulance_position') {
      const amb = get().ambulance || {};
      set({
        ambulance: {
          ...amb,
          coords: { latitude: msg.latitude, longitude: msg.longitude },
          etaMinutes: msg.eta_minutes ?? amb.etaMinutes ?? null,
          distanceKm: msg.distance_km ?? amb.distanceKm ?? null,
        },
      });
      return;
    }
    if (msg.type !== 'trip_status') return;

    // Gom field xe/tài xế từ event (AMBULANCE_ASSIGNED / DRIVER_EN_ROUTE / TRANSPORTING)
    const amb = { ...(get().ambulance || {}) };
    let ambChanged = false;
    if (msg.ambulance_id && msg.ambulance_id !== amb.id) { amb.id = msg.ambulance_id; ambChanged = true; }
    if (msg.plate_number) { amb.plate = msg.plate_number; ambChanged = true; }
    if (msg.driver_name) { amb.driver = msg.driver_name; ambChanged = true; }
    // SĐT tài xế: nút "Gọi"/"Nhắn" ở C-04 dùng đúng số này. Trước đây màn hình
    // quay một số ghi cứng, nên người gọi bấm Gọi là gọi nhầm.
    if (msg.driver_phone) { amb.driverPhone = msg.driver_phone; ambChanged = true; }
    if (msg.driver_rating) { amb.rating = msg.driver_rating; ambChanged = true; }
    if (msg.score) { amb.score = msg.score; ambChanged = true; }
    if (msg.eta_minutes != null) { amb.etaMinutes = msg.eta_minutes; ambChanged = true; }
    if (msg.distance_km != null) { amb.distanceKm = msg.distance_km; ambChanged = true; }
    const msgRoute = normalizeRoute(msg.route);
    if (msgRoute.length) {
      amb.coords = msgRoute[0]; // xe đứng ở đầu tuyến khi vừa nhận tuyến mới
      ambChanged = true;
    } else if (msg.status === 'ARRIVED_ON_SCENE' || msg.status === 'TRANSPORTING') {
      amb.coords = { latitude: emergency.latitude, longitude: emergency.longitude };
      ambChanged = true;
    }

    // `event` là góc nhìn người dùng (DRIVER_EN_ROUTE), `status` là FSM (EN_ROUTE).
    // Ưu tiên event cho nhãn; mock chỉ gửi status nên vẫn phải fallback.
    const step = msg.event || msg.status;

    const entry = {
      status: step,
      fsmStatus: msg.status || null,
      at: msg.timestamp || new Date().toISOString(),
      plate: msg.plate_number || null,
      eta: msg.eta_minutes ?? null,
      hospital: msg.hospital || null,
    };

    const patch = {
      timeline: [...timeline, entry],
      emergency: { ...emergency, status: step },
    };
    if (ambChanged) patch.ambulance = amb;
    if (msg.hospital) patch.hospital = { ...(get().hospital || {}), name: msg.hospital };
    if (msgRoute.length) patch.route = msgRoute;
    if (msg.total_distance_km != null) patch.tripDistanceKm = msg.total_distance_km;
    set(patch);
  },

  /**
   * Khôi phục ca đang chạy khi mở lại app (C-05 gap: kill app giữa ca).
   * Chỉ có nghĩa với backend thật - mock không giữ trạng thái qua lần mở app.
   * Lỗi mạng KHÔNG được chặn khởi động app: thất bại thì coi như chưa có ca.
   */
  restoreActive: async () => {
    if (ENV.MOCK_MODE) return null;
    try {
      const detail = await emergencyApi.myActive();
      if (!detail || !detail.id) return null;
      const timeline = (detail.timeline || []).map((t) => ({
        status: t.event || t.status,
        fsmStatus: t.status || null,
        at: t.at,
        plate: detail.ambulance?.plate_number || null,
        eta: null,
        hospital: null,
      }));
      const last = timeline[timeline.length - 1];
      set({
        emergency: {
          id: detail.id,
          status: last ? last.status : detail.status,
          priority: detail.priority,
          description: detail.description,
          address: detail.address,
          latitude: detail.latitude,
          longitude: detail.longitude,
          created_at: detail.created_at,
        },
        timeline,
        ...emptyTrip(),
        ambulance: detail.ambulance
          ? {
              id: detail.ambulance.id,
              plate: detail.ambulance.plate_number,
              driver: detail.ambulance.driver_name || null,
              driverPhone: detail.ambulance.driver_phone || null,
              coords:
                detail.ambulance.latitude != null
                  ? { latitude: detail.ambulance.latitude, longitude: detail.ambulance.longitude }
                  : null,
            }
          : null,
        rating: detail.rating ?? null,
        cancelRequest: detail.cancel_request
          ? { state: detail.cancel_request.state, reason: detail.cancel_request.reason || null,
              note: detail.cancel_request.note || null }
          : null,
      });
      return detail;
    } catch (err) {
      return null; // chưa đăng nhập / mất mạng / không có ca - app vẫn mở bình thường
    }
  },

  /**
   * Lấy lại tuyến ĐƯỜNG BỘ từ vị trí xe hiện tại tới hiện trường. Cần khi mở lại app giữa ca
   * (tuyến chỉ được đẩy một lần lúc điều xe) hoặc khi xe chạy lệch tuyến. Chỉ nhận tuyến
   * OSRM: nếu OSRM chết, backend trả đường chim bay - thà không vẽ còn hơn vẽ một đường
   * thẳng cắt qua nhà dân như thể xe đi lối đó.
   */
  refreshRoute: async () => {
    if (ENV.MOCK_MODE) return;
    const { emergency, ambulance } = get();
    if (!emergency || !ambulance?.coords) return;
    try {
      const r = await routingApi.route(
        ambulance.coords.latitude, ambulance.coords.longitude,
        emergency.latitude, emergency.longitude,
      );
      const pts = r?.source === 'osrm' ? normalizeRoute(r.route) : [];
      if (pts.length > 1) set({ route: pts });
    } catch (err) {
      // mất mạng: giữ tuyến cũ
    }
  },

  /** Xóa tình huống sau khi kết thúc (C-05 "Về trang chủ") / đăng xuất. */
  clear: () => {
    mockEngine.cancelTrip();
    set({ emergency: null, timeline: [], ...emptyTrip() });
  },
}));
