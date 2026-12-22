/**
 * Store ca trực tài xế (driver) - D-01 + toàn bộ vòng đời ca GĐ2/GĐ3 (D-02 -> D-07).
 * - Công tắc "TRẠNG THÁI TRỰC" là gate của GPS stream THẬT (expo-location
 *   watchPositionAsync 3 giây/lần - đúng mockup "GPS cập nhật 3 giây/lần").
 *   Bật trực = mở stream, tắt trực = đóng stream ngay.
 * - Mỗi vị trí mới cập nhật lastPosition + packets (đếm bản tin "đã gửi").
 *   MOCK_MODE chỉ đếm trong store; khi backend dispatch xong, sẽ nối
 *   POST /ambulances/{id}/location tại điểm đánh dấu (gap D4/D5 trong
 *   design/driver-design-analysis.md).
 * - FSM ca: DISPATCH_PENDING -> DRIVER_ACCEPTED -> DRIVER_EN_ROUTE ->
 *   ARRIVED_ON_SCENE (D-04 triage) -> TRANSPORTING (D-05) -> AT_HOSPITAL
 *   (D-06 bàn giao) -> RETURNING (D-07 về trạm, có thể bị tái điều động).
 * - MOCK_MODE scheduler: sinh ca sau khi bật trực (gap D1) + đề xuất tái
 *   điều động 6-10s sau khi vào RETURNING (gap D1 - event thật là WS
 *   RETURNING_TRIP_REASSIGNED).
 * - KHÔNG persist onDuty/case: subscription GPS sống trong phiên app. Mở lại
 *   app luôn OFF cho an toàn - tránh stream ngầm chạy mà tài xế không biết.
 * - Xe / trạm là SỐ THẬT: loadVehicle() gọi GET /users/me/ambulance và đổ vào
 *   state `vehicle`. DRIVER_VEHICLE / DRIVER_STATION bên dưới CHỈ là dự phòng cho
 *   MOCK_MODE - màn hình phải đọc `vehicle`, đừng in thẳng hằng số (xem tong_hop
 *   §6.0 lỗi 1: ba màn từng hiện AMB-07 trong khi xe thật là 43A-000xx).
 *   THỐNG KÊ (ca/km/giờ trực) cũng là số thật:
 *   chuyến hoàn tất lưu store/driverHistory (AsyncStorage, gap D9), km tích lũy
 *   theo từng bản tin GPS của chuyến đang chạy (tripKm), giờ trực tính từ
 *   onDutySince.
 */
import { create } from 'zustand';
import * as Location from 'expo-location';

import { ENV } from '../config/env';
import { DRIVER_CASE_STATUS } from '../constants/driverTrip';
import { ambulanceApi, dispatchApi, hospitalsApi, usersApi } from '../services';
import { generateDispatch, generateReassignment } from '../services/mock/mockDriverApi';
import { haversineKm } from '../utils/geo';
import { archiveDriverTrip } from './driverHistory';

/** true = nối backend thật; false = scheduler giả lập (đường lùi cho demo). */
const REAL = !ENV.MOCK_MODE;

/**
 * Trạng thái FSM của FE -> giá trị backend nhận ở PATCH /dispatch/trips/{id}/status.
 * DISPATCH_PENDING và DRIVER_ACCEPTED không có ở đây: chúng được backend đặt bởi
 * POST /dispatch/{id}/accept, không phải bởi một lần đổi trạng thái chuyến.
 */
const BACKEND_STATUS = {
  [DRIVER_CASE_STATUS.DRIVER_EN_ROUTE]: 'EN_ROUTE',
  [DRIVER_CASE_STATUS.ARRIVED_ON_SCENE]: 'ON_SCENE',
  [DRIVER_CASE_STATUS.TRANSPORTING]: 'TRANSPORTING',
  [DRIVER_CASE_STATUS.AT_HOSPITAL]: 'AT_HOSPITAL',
  [DRIVER_CASE_STATUS.RETURNING]: 'RETURNING',
};

/** Chiều ngược lại: dùng khi mở lại app giữa chuyến để vào đúng màn D-0x. */
const FE_STATUS_FROM_BACKEND = {
  DISPATCHED: DRIVER_CASE_STATUS.DRIVER_ACCEPTED,
  EN_ROUTE: DRIVER_CASE_STATUS.DRIVER_EN_ROUTE,
  ON_SCENE: DRIVER_CASE_STATUS.ARRIVED_ON_SCENE,
  TRANSPORTING: DRIVER_CASE_STATUS.TRANSPORTING,
  AT_HOSPITAL: DRIVER_CASE_STATUS.AT_HOSPITAL,
  RETURNING: DRIVER_CASE_STATUS.RETURNING,
};

/**
 * Message WS `dispatch_assigned` / `reassign_offer` -> caseData mà các màn D-0x đọc.
 * Giữ nguyên hình dạng mà mockDriverApi.generateDispatch() sinh ra, nên toàn bộ
 * UI tài xế chạy y như cũ, chỉ đổi NGUỒN sự kiện.
 */
function caseFromMessage(msg, reassigned = false) {
  return {
    id: msg.dispatch_id,
    dispatchId: msg.dispatch_id,
    emergencyId: msg.emergency_id,
    tripId: null, // có sau khi accept
    code: `EMG-${String(msg.emergency_id).padStart(4, '0')}`,
    address: msg.address || null,
    shortAddress: msg.address || null,
    detail: msg.description || null,
    priority: msg.priority === 1 ? 'CRITICAL' : msg.priority === 2 ? 'URGENT' : 'DELAYED',
    priorityCode: msg.priority ?? 2,
    coords:
      msg.latitude != null ? { latitude: msg.latitude, longitude: msg.longitude } : null,
    etaMinutes: msg.eta_minutes ?? null,
    distanceKm: msg.distance_km ?? null,
    // Mức lợi của tái điều động (chỉ có ở reassign_offer). Giây -> phút để D-07 hiện
    // "nhanh hơn ... phút" bằng SỐ THẬT, thay vì câu cố định như bản mock.
    gainMinutes: msg.gain_s != null ? Math.max(1, Math.round(msg.gain_s / 60)) : null,
    route: Array.isArray(msg.route)
      ? msg.route.map(([latitude, longitude]) => ({ latitude, longitude }))
      : null,
    hospital: null, // tài xế chọn ở D-05/D-06
    reassigned,
  };
}

/** Xe của tài xế trong phiên demo (mock - gap D6: backend chưa có gán xe). */
export const DRIVER_VEHICLE = {
  code: 'AMB-07',
  plate: '51K-234.56',
  type: 'Xe cấp cứu Loại A',
};

/** Trạm trực (mock) - coords trùng FALLBACK_ANCHOR của mockDriverApi (Sơn Trà). */
export const DRIVER_STATION = {
  id: 'S1',
  name: 'Trạm S1 Sơn Trà',
  coords: { latitude: 16.0785, longitude: 108.2467 },
};

/** Các pha mà GPS được tính vào km CHUYẾN đang chạy (nhận ca -> bàn giao xong).
 *  Sau completeHandover xe rỗng (RETURNING) nên km không thuộc chuyến nào. */
const TRIP_KM_STATUSES = [
  DRIVER_CASE_STATUS.DRIVER_ACCEPTED,
  DRIVER_CASE_STATUS.DRIVER_EN_ROUTE,
  DRIVER_CASE_STATUS.ARRIVED_ON_SCENE,
  DRIVER_CASE_STATUS.TRANSPORTING,
  DRIVER_CASE_STATUS.AT_HOSPITAL,
];

/** Chu kỳ GPS stream khi đang trực (ms) - đúng đặc tả 3 giây/lần. */
export const GPS_INTERVAL_MS = 3000;

// ===== Nhịp sinh ca mock (ms) - chỉnh cho demo nhanh/chậm =====
const FIRST_DISPATCH_MS = [8000, 15000]; // sau khi bật trực: 8-15s
const NEXT_AFTER_DECLINE_MS = 20000; // từ chối xong, chờ hơi lâu cho tài xế kịp đọc D-01
const NEXT_AFTER_CASE_MS = 12000; // kết thúc 1 chuyến -> ca kế tiếp
const REASSIGN_AFTER_RETURNING_MS = [6000, 10000]; // vào RETURNING -> đề xuất tái điều động
const REASSIGN_AFTER_DECLINE_MS = 20000; // từ chối tái điều động -> hẹn lại (demo)

// Subscription watchPositionAsync sống ngoài state (object EventSubscription,
// không cần render lại khi đổi).
let watchSub = null;
// Timer sinh ca mock tiếp theo (module-level như watchSub).
let dispatchTimer = null;
// Timer đề xuất tái điều động trên tuyến RETURNING (D-07).
let reassignTimer = null;

function teardownWatch() {
  if (watchSub) {
    watchSub.remove();
    watchSub = null;
  }
}

function teardownTimers() {
  clearTimeout(dispatchTimer);
  clearTimeout(reassignTimer);
}

export const useDriverShiftStore = create((set, get) => ({
  onDuty: false,
  onDutySince: null, // timestamp bật trực (GĐ4 tính "giờ trực" thật)
  lastPosition: null, // { latitude, longitude, accuracy, at } - bản tin GPS cuối
  packets: 0, // số bản tin GPS "đã gửi" trong phiên trực hiện tại
  gpsError: null, // 'permission' | 'error' | null

  /** Xe được gán (backend thật: GET /users/me/ambulance; mock: DRIVER_VEHICLE). */
  vehicle: ENV.MOCK_MODE ? DRIVER_VEHICLE : null,
  /** 'none' = admin chưa gán xe -> D-01 hiện hướng dẫn, không cho bật trực. */
  vehicleError: null,
  /** Số bản tin GPS gửi lên backend THẤT BẠI liên tiếp (hiện cảnh báo ở D-01). */
  uplinkErrors: 0,
  /** Lý do ca bị mất sau khi tài xế đã bấm nhận (vd điều phối viên thu hồi). */
  dispatchError: null,

  /** Ca hiện tại: proposal D-02 (DISPATCH_PENDING) hoặc ca đang chạy. */
  caseData: null,
  /** Vị trí trong FSM - xem constants/driverTrip.js (bắt đầu bằng DISPATCH_PENDING). */
  caseStatus: null,
  /** Phiếu triage D-04 (gửi kèm khi bắt đầu vận chuyển): level + vitals + AVPU + note. */
  triage: null,
  /** Giờ tới hiện trường (D-04 chạy đồng hồ "tại hiện trường"). */
  onSceneAt: null,
  /** Giờ tới bệnh viện (D-06 hiển thị "khoa cấp cứu tiếp nhận HH:MM"). */
  hospitalArrivedAt: null,
  /** Ca đề xuất TÁI ĐIỀU ĐỘNG khi đang RETURNING (D-07 popup) - không đè caseData. */
  reassignmentCase: null,
  /** Giờ bấm CHẤP NHẬN ca hiện tại (D-08 tính "Phản hồi Xm'Ys" tới hiện trường). */
  acceptedAt: null,
  /** Km GPS tích lũy của CHUYẾN đang chạy (D-01 "km hôm nay" + D-08 quãng đường). */
  tripKm: 0,

  /**
   * Bật ca trực: xin quyền vị trí rồi mở GPS stream 3s/lần.
   * @returns {Promise<boolean>} true nếu bật thành công.
   */
  /**
   * Lấy xe được gán cho tài xế đang đăng nhập (D-01 hiện biển số thật).
   * Backend trả 409 khi admin chưa gán xe: đó là lỗi vận hành, không phải lỗi mạng,
   * nên D-01 phải nói rõ "liên hệ admin" thay vì chỉ báo thất bại.
   */
  loadVehicle: async () => {
    if (!REAL) {
      set({ vehicle: DRIVER_VEHICLE, vehicleError: null });
      return DRIVER_VEHICLE;
    }
    try {
      const amb = await usersApi.myAmbulance();
      const vehicle = {
        id: amb.ambulance_id,
        code: amb.plate_number,
        plate: amb.plate_number,
        type: 'Xe cấp cứu',
        status: amb.status,
        stationId: amb.station_id,
        stationName: amb.station_name,
        licenseNo: amb.license_no,
      };
      set({ vehicle, vehicleError: null });
      return vehicle;
    } catch (err) {
      set({ vehicle: null, vehicleError: err.status === 409 ? 'none' : 'error' });
      return null;
    }
  },

  /** Khôi phục ca đang chạy khi mở lại app giữa chuyến (backend thật). */
  restoreCase: async () => {
    if (!REAL) return null;
    try {
      const list = await dispatchApi.mine();
      const open = (Array.isArray(list) ? list : []).find(
        (d) => d.status === 'CONFIRMED' || d.status === 'ACCEPTED',
      );
      if (!open) return null;
      // Dựng ca y hệt caseFromMessage(): /dispatch/mine nay trả kèm toạ độ + mô tả
      // hiện trường. Trước đây chỗ này ghi cứng coords: null, nên tài xế mở lại app
      // giữa ca là D-03 đọc caseData.coords.latitude của null và app văng ra ngoài.
      const caseData = {
        id: open.id,
        dispatchId: open.id,
        emergencyId: open.emergency_id,
        tripId: open.trip_id || null,
        code: `EMG-${String(open.emergency_id).padStart(4, '0')}`,
        address: open.address || null,
        shortAddress: open.address || null,
        detail: open.description || null,
        priority:
          open.priority === 1 ? 'CRITICAL' : open.priority === 3 ? 'DELAYED' : 'URGENT',
        priorityCode: open.priority ?? 2,
        coords:
          open.latitude != null ? { latitude: open.latitude, longitude: open.longitude } : null,
        etaMinutes: null,
        distanceKm: null,
        route: null,
        hospital: null,
        reassigned: false,
      };
      // CONFIRMED = chưa bấm nhận -> vào lại D-02; ACCEPTED -> vào đúng pha FSM.
      const status =
        open.status === 'CONFIRMED'
          ? DRIVER_CASE_STATUS.DISPATCH_PENDING
          : FE_STATUS_FROM_BACKEND[open.trip_status] || DRIVER_CASE_STATUS.DRIVER_ACCEPTED;
      set({ caseData, caseStatus: status, acceptedAt: open.status === 'ACCEPTED' ? Date.now() : null });
      return caseData;
    } catch (err) {
      return null;
    }
  },

  /** Nhận message realtime thuộc vai tài xế (chuyển tiếp từ store emergency). */
  handleRealtime: (msg) => {
    const s = get();
    if (msg.type === 'dispatch_assigned') {
      // Đang chạy một ca khác thì bỏ qua: backend đã chặn trùng, đây chỉ là echo.
      if (s.caseData && s.caseStatus && s.caseStatus !== DRIVER_CASE_STATUS.RETURNING) return;
      if (s.caseStatus === DRIVER_CASE_STATUS.RETURNING) {
        set({ reassignmentCase: caseFromMessage(msg, true) });
        return;
      }
      get().receiveDispatch(caseFromMessage(msg));
      return;
    }
    if (msg.type === 'reassign_offer') {
      if (s.caseStatus !== DRIVER_CASE_STATUS.RETURNING || s.reassignmentCase) return;
      set({ reassignmentCase: caseFromMessage(msg, true) });
      return;
    }
    if (msg.type === 'dispatch_expired') {
      // Quá hạn mà chưa bấm nhận: backend đã rút lệnh và chuyển ca cho xe khác. Gỡ popup nhận ca,
      // nếu không tài xế bấm Nhận vào một lệnh không còn hiệu lực và chỉ nhận lỗi 409.
      if (s.reassignmentCase?.emergencyId === msg.emergency_id) {
        set({ reassignmentCase: null });
        return;
      }
      if (s.caseData?.emergencyId === msg.emergency_id
          && s.caseStatus === DRIVER_CASE_STATUS.DISPATCH_PENDING) {
        set({ caseData: null, caseStatus: null, acceptedAt: null,
              dispatchError: 'Ca đã quá thời gian nhận và được chuyển cho xe khác.' });
      }
      return;
    }
    if (msg.type === 'emergency_cancelled') {
      // Người gọi đã huỷ trước khi tài xế bấm nhận. Gỡ ca khỏi màn hình, nếu không
      // tài xế vẫn thấy lệnh điều động của một ca không còn tồn tại.
      if (s.reassignmentCase?.emergencyId === msg.emergency_id) {
        set({ reassignmentCase: null });
        return;
      }
      if (s.caseData?.emergencyId !== msg.emergency_id) return;
      // Người gọi được huỷ ở mọi bước (kể cả khi tài xế đã nhận và đang chạy): backend đã
      // trả xe về rảnh, nên gỡ ca khỏi màn hình để tài xế không chạy tiếp tới ca đã huỷ.
      set({ caseData: null, caseStatus: null, acceptedAt: null,
            dispatchError: 'Người gọi đã huỷ yêu cầu này.' });
    }
  },

  startDuty: async () => {
    try {
      const vehicle = get().vehicle || (await get().loadVehicle());
      if (REAL && !vehicle) return false; // chưa có xe -> D-01 đã hiện lý do

      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status !== Location.PermissionStatus.GRANTED) {
        set({ gpsError: 'permission' });
        return false;
      }

      // Vào hàng chờ điều động: xe phải AVAILABLE để matching nhìn thấy.
      // Backend từ chối (409) nếu xe đang giữa chuyến - khi đó cứ tiếp tục bật
      // trực, vì tài xế đang dở ca chứ không phải vào ca mới.
      if (REAL) {
        try {
          await ambulanceApi.setStatus(vehicle.id, 'AVAILABLE');
        } catch (err) {
          if (err.status !== 409) {
            set({ gpsError: 'error' });
            return false;
          }
        }
      }

      // Phòng double-tap: đóng stream cũ (nếu có) trước khi mở mới.
      teardownWatch();

      watchSub = await Location.watchPositionAsync(
        { accuracy: Location.Accuracy.High, timeInterval: GPS_INTERVAL_MS },
        (position) => {
          const { latitude, longitude, accuracy } = position.coords;
          const { lastPosition: prev, caseStatus } = get();
          // GĐ4: tích lũy km chuyến đang chạy = haversine 2 bản tin liền nhau.
          // Lọc nhiễu: < 10 m coi như đứng yên (GPS jitter), > 120 m trong 3s
          // (= 144 km/h) coi là bước nhảy GPS - cả hai đều không cộng.
          let { tripKm } = get();
          if (prev && TRIP_KM_STATUSES.includes(caseStatus)) {
            const d = haversineKm(prev, { latitude, longitude });
            if (d != null && d >= 0.01 && d <= 0.12) tripKm += d;
          }
          set((s) => ({
            lastPosition: { latitude, longitude, accuracy, at: Date.now() },
            packets: s.packets + 1,
            tripKm,
            gpsError: null, // nhận được bản tin = stream đang khỏe
          }));

          // Đẩy vị trí lên backend. `client_sent_at` được backend trả lại nguyên
          // văn trong message WS để dashboard đo độ trễ đầu-cuối (mục tiêu < 1.5 s,
          // PMP 1.2/7.1). Không await: một bản tin trượt mạng không được làm nghẽn
          // stream GPS của bản tin kế tiếp.
          const veh = get().vehicle;
          if (REAL && veh?.id) {
            ambulanceApi
              .postLocation(veh.id, {
                latitude,
                longitude,
                speed: position.coords.speed != null && position.coords.speed >= 0
                  ? position.coords.speed * 3.6 // m/s -> km/h
                  : null,
                heading: position.coords.heading != null && position.coords.heading >= 0
                  ? position.coords.heading
                  : null,
                client_sent_at: new Date().toISOString(),
              })
              .then(() => set({ uplinkErrors: 0 }))
              .catch(() => set((s) => ({ uplinkErrors: s.uplinkErrors + 1 })));
          }
        },
      );

      set({ onDuty: true, onDutySince: Date.now(), gpsError: null, packets: 0,
            uplinkErrors: 0 });
      // MOCK_MODE: tự sinh ca đầu tiên. Backend thật: chờ WS dispatch_assigned
      // (scheduleNextDispatch tự thoát khi !MOCK_MODE).
      get().scheduleNextDispatch(FIRST_DISPATCH_MS);
      if (REAL) get().restoreCase();
      return true;
    } catch (err) {
      // Thiết bị không có GPS / lỗi hệ thống - hiển thị cảnh báo ở D-01.
      set({ gpsError: 'error' });
      return false;
    }
  },

  /** Tắt ca trực: đóng GPS stream ngay (giữ lastPosition để hiện lần cuối)
   *  và hủy luôn ca đang chạy/kế hoạch sinh ca - kết thúc phiên làm việc. */
  stopDuty: () => {
    teardownWatch();
    teardownTimers();
    // Báo hết ca để matching không còn chọn xe này. Backend trả 409 nếu xe đang
    // giữa chuyến - đúng như mong đợi, và không được chặn việc tắt stream GPS.
    const veh = get().vehicle;
    if (REAL && veh?.id) {
      ambulanceApi.setStatus(veh.id, 'OFFLINE').catch(() => {});
    }
    set({
      onDuty: false,
      caseData: null,
      caseStatus: null,
      triage: null,
      reassignmentCase: null,
      acceptedAt: null,
      tripKm: 0,
    });
  },

  // ===== Ca hiện tại (FSM driverTrip) =====

  /** Nhận đề xuất điều động (từ mock scheduler, sau này là WS backend). */
  receiveDispatch: (caseData) =>
    set({ caseData, caseStatus: DRIVER_CASE_STATUS.DISPATCH_PENDING, triage: null, acceptedAt: null, tripKm: 0 }),

  /**
   * Gửi một bước FSM lên backend. Lỗi được NUỐT có chủ ý: tài xế đang lái xe,
   * không thể để một lần mất mạng chặn luồng cứu hộ trên màn hình. Backend là
   * nguồn chân lý và sẽ được đồng bộ lại ở bước kế tiếp hoặc khi mở lại app
   * (restoreCase). Trả về true nếu gửi thành công, để UI có thể hiện cảnh báo nhẹ.
   */
  pushStatus: async (feStatus) => {
    const { caseData } = get();
    const backendStatus = BACKEND_STATUS[feStatus];
    if (!REAL || !caseData?.tripId || !backendStatus) return false;
    try {
      await dispatchApi.setTripStatus(caseData.tripId, backendStatus);
      set({ uplinkErrors: 0 });
      return true;
    } catch (err) {
      set((s) => ({ uplinkErrors: s.uplinkErrors + 1 }));
      return false;
    }
  },

  /** D-02 bấm CHẤP NHẬN (hoặc hết 12s xem như từ chối - FE tự chốt). */
  acceptDispatch: async () => {
    const { caseStatus, caseData } = get();
    if (caseStatus !== DRIVER_CASE_STATUS.DISPATCH_PENDING) return;
    // Cập nhật UI ngay (tài xế đã bấm), gọi backend song song. Nếu backend từ
    // chối thì quay về chờ ca: ca có thể đã bị điều phối viên thu hồi.
    set({ caseStatus: DRIVER_CASE_STATUS.DRIVER_ACCEPTED, acceptedAt: Date.now() });
    if (!REAL || !caseData?.dispatchId) return;
    try {
      const res = await dispatchApi.accept(caseData.dispatchId);
      set((s) => ({ caseData: { ...s.caseData, tripId: res.trip_id } }));
    } catch (err) {
      set({ caseData: null, caseStatus: null, acceptedAt: null,
            dispatchError: err.message || 'Ca đã bị thu hồi' });
    }
  },

  /** Vào D-03 bắt đầu chạy tới hiện trường. */
  markEnRoute: () => {
    if (get().caseStatus !== DRIVER_CASE_STATUS.DRIVER_ACCEPTED) return;
    set({ caseStatus: DRIVER_CASE_STATUS.DRIVER_EN_ROUTE });
    get().pushStatus(DRIVER_CASE_STATUS.DRIVER_EN_ROUTE);
  },

  /** D-03 bấm ĐÃ ĐẾN HIỆN TRƯỜNG -> D-04 (ghi giờ đến để chạy đồng hồ tại hiện trường). */
  arrivedOnScene: () => {
    const s = get().caseStatus;
    if (s !== DRIVER_CASE_STATUS.DRIVER_EN_ROUTE && s !== DRIVER_CASE_STATUS.DRIVER_ACCEPTED) return;
    set({ caseStatus: DRIVER_CASE_STATUS.ARRIVED_ON_SCENE, onSceneAt: Date.now() });
    get().pushStatus(DRIVER_CASE_STATUS.ARRIVED_ON_SCENE);
    get().ensureHospital(); // chọn sẵn BV gần nhất để D-04 hiện đúng tên và D-05 có đích ngay
  },

  /**
   * D-04 bấm VẬN CHUYỂN BỆNH NHÂN: lưu phiếu triage + chuyển TRANSPORTING.
   * Phiếu triage được gửi TRƯỚC khi đổi trạng thái, để khoa cấp cứu của bệnh
   * viện đích có thông tin sớm nhất có thể.
   */
  startTransport: (triage) => {
    if (get().caseStatus !== DRIVER_CASE_STATUS.ARRIVED_ON_SCENE) return;
    set({ caseStatus: DRIVER_CASE_STATUS.TRANSPORTING, triage: { ...triage, sentAt: Date.now() } });
    const { caseData } = get();
    if (REAL && caseData?.tripId) {
      if (caseData.hospital?.id) {
        dispatchApi.setHospital(caseData.tripId, caseData.hospital.id).catch(() => {});
      }
      if (triage) {
        const note = [
          triage.note,
          triage.avpu ? `AVPU: ${triage.avpu}` : null,
          triage.vitals ? `Sinh hiệu: ${JSON.stringify(triage.vitals)}` : null,
        ].filter(Boolean).join(' | ');
        dispatchApi.setPatientNote(caseData.tripId, note || null, triage.level || null)
          .catch(() => {});
      }
    }
    get().pushStatus(DRIVER_CASE_STATUS.TRANSPORTING);
  },

  /**
   * Bệnh viện đích mặc định = bệnh viện GẦN HIỆN TRƯỜNG NHẤT (backend sắp theo khoảng cách).
   *
   * Backend thật không gửi kèm bệnh viện trong lệnh điều xe (hospital: null) và app không có màn
   * nào cho tài xế chọn, nên trước đây bấm "Vận chuyển bệnh nhân" là D-05 không có đích để vẽ
   * và chỉ hiện "Không có chuyến vận chuyển". Gọi lặp lại vô hại: có đích rồi thì bỏ qua.
   */
  ensureHospital: async () => {
    if (!REAL) return;
    const start = get().caseData;
    if (!start?.coords || start.hospital) return;
    try {
      // rank=eta: bệnh viện tới NHANH NHẤT theo đường bộ thật (OSRM), không phải gần nhất theo
      // đường chim bay - bệnh viện bên kia sông có thể gần trên bản đồ mà đi lại rất lâu.
      // Xuất phát từ vị trí xe hiện tại (bệnh nhân đã lên xe), chưa có GPS thì từ hiện trường.
      const from = get().lastPosition || start.coords;
      const list = await hospitalsApi.nearby(from.latitude, from.longitude, { rank: 'eta' });
      const h = (Array.isArray(list) ? list : []).find((x) => x.latitude != null && x.longitude != null);
      const cur = get().caseData;
      if (!h || !cur || cur.dispatchId !== start.dispatchId || cur.hospital) return;
      get().setHospital({
        id: h.id,
        name: h.name,
        department: 'Khoa cấp cứu',
        coords: { latitude: h.latitude, longitude: h.longitude },
        distanceFromSceneKm: h.road_distance_km ?? h.distance_km ?? null,
        etaMinutes: h.eta_minutes ?? null,
        etaSource: h.eta_source ?? null,
      });
    } catch (err) {
      // mất mạng: D-05 hiện "đang chọn bệnh viện" và effect của nó thử lại ở lần render sau
    }
  },

  /** Chọn bệnh viện đích (D-05): lưu vào ca và gửi backend ngay. */
  setHospital: (hospital) => {
    const { caseData } = get();
    if (!caseData) return;
    set({ caseData: { ...caseData, hospital } });
    if (REAL && caseData.tripId && hospital?.id) {
      dispatchApi.setHospital(caseData.tripId, hospital.id).catch(() => {});
    }
  },

  /** D-05 bấm ĐÃ ĐẾN BỆNH VIỆN (ghi giờ đến cho D-06 hiển thị giờ tiếp nhận). */
  arriveAtHospital: () => {
    if (get().caseStatus !== DRIVER_CASE_STATUS.TRANSPORTING) return;
    set({ caseStatus: DRIVER_CASE_STATUS.AT_HOSPITAL, hospitalArrivedAt: Date.now() });
    get().pushStatus(DRIVER_CASE_STATUS.AT_HOSPITAL);
  },

  /**
   * D-06 bấm HOÀN TẤT BÀN GIAO: chuyến đi khép (backend phát TRIP_COMPLETED
   * cho emergency + RETURNING cho ambulance) -> xe rỗng về trạm, D-07 lo nốt.
   * MOCK_MODE: hẹn đề xuất tái điều động 6-10s sau (gap D1).
   */
  completeHandover: () => {
    const s = get();
    if (s.caseStatus !== DRIVER_CASE_STATUS.AT_HOSPITAL) return;
    // GĐ4: bàn giao xong = TRIP_COMPLETED của ca này -> ghi lịch sử ca trực
    // (D-08) TRƯỚC khi xe chuyển RETURNING. Nếu ngay sau đó bị tái điều động
    // (acceptReassignment đè ca mới) thì chuyến cũ vẫn đã ghi đủ.
    const c = s.caseData;
    if (c) {
      archiveDriverTrip({
        id: c.id,
        code: c.code,
        shortAddress: c.shortAddress || c.address || '',
        priority: c.priority,
        acceptedAt: s.acceptedAt,
        onSceneAt: s.onSceneAt,
        completedAt: Date.now(),
        responseSec:
          s.acceptedAt && s.onSceneAt ? Math.max(0, Math.round((s.onSceneAt - s.acceptedAt) / 1000)) : null,
        hospitalName: c.hospital?.name || null,
        triageLevel: s.triage?.level || null,
        reassigned: c.reassigned === true, // nhận trên tuyến về trạm (D-07)
        km: Math.round((s.tripKm || 0) * 10) / 10,
      });
    }
    set({ caseStatus: DRIVER_CASE_STATUS.RETURNING, acceptedAt: null, tripKm: 0 });
    get().pushStatus(DRIVER_CASE_STATUS.RETURNING);
    get().scheduleReassignment(REASSIGN_AFTER_RETURNING_MS);
  },

  /** D-07 popup bấm CHẤP NHẬN CA MỚI: nhận thẳng ca tái điều động (không đếm
   *  ngược lại - tài xế đã chủ động xác nhận) -> quay lại D-03 với ca mới. */
  acceptReassignment: async (newCase) => {
    if (get().caseStatus !== DRIVER_CASE_STATUS.RETURNING) return;
    set({
      caseData: newCase,
      caseStatus: DRIVER_CASE_STATUS.DRIVER_ACCEPTED,
      triage: null,
      reassignmentCase: null,
      onSceneAt: null,
      hospitalArrivedAt: null,
      acceptedAt: Date.now(), // km + "Phản hồi" của CHUYẾN MỚI tính từ đây
      tripKm: 0,
    });
    if (!REAL || !newCase?.dispatchId) return;
    try {
      const res = await dispatchApi.accept(newCase.dispatchId);
      set((s) => ({ caseData: { ...s.caseData, tripId: res.trip_id } }));
    } catch (err) {
      // Ca tái điều động đã bị người khác nhận -> quay về tuyến RETURNING cũ.
      set({ caseData: null, caseStatus: DRIVER_CASE_STATUS.RETURNING, acceptedAt: null,
            dispatchError: err.message || 'Ca tái điều động không còn hiệu lực' });
    }
  },

  /** D-07 popup bấm TIẾP TỤC VỀ TRẠM: bỏ qua đề xuất này, mock hẹn lại sau. */
  declineReassignment: () => {
    const { reassignmentCase } = get();
    if (REAL && reassignmentCase?.dispatchId) {
      dispatchApi.reject(reassignmentCase.dispatchId).catch(() => {});
    }
    set({ reassignmentCase: null });
    get().scheduleReassignment([REASSIGN_AFTER_DECLINE_MS, REASSIGN_AFTER_DECLINE_MS]);
  },

  /** D-07 bấm ĐÃ VỀ TRẠM: khép chuyến (AVAILABLE) - xe sẵn sàng cho ca sau. */
  arriveStation: async () => {
    const { caseStatus, caseData } = get();
    if (caseStatus !== DRIVER_CASE_STATUS.RETURNING) return;
    // AVAILABLE không nằm trong BACKEND_STATUS (nó là điểm kết, không phải một
    // pha của ca), nên gọi trực tiếp ở đây.
    if (REAL && caseData?.tripId) {
      try {
        await dispatchApi.setTripStatus(caseData.tripId, 'AVAILABLE');
      } catch (err) {
        // Backend có thể đã tự khép ca (vd bị tái điều động) - không chặn UI.
      }
    }
    get().clearCase();
  },

  /** Từ chối ca (nút bấm hoặc hết 12s) - ghi nhận rồi chờ ca khác. */
  declineDispatch: () => {
    const { caseData } = get();
    if (REAL && caseData?.dispatchId) {
      // Cho điều phối viên biết ngay để chọn xe khác: ca quay lại hàng đợi.
      dispatchApi.reject(caseData.dispatchId).catch(() => {});
    }
    set({ caseData: null, caseStatus: null, acceptedAt: null, tripKm: 0 });
    get().scheduleNextDispatch([NEXT_AFTER_DECLINE_MS, NEXT_AFTER_DECLINE_MS]);
  },

  /** Xoá thông báo lỗi điều động sau khi UI đã hiện. */
  clearDispatchError: () => set({ dispatchError: null }),

  /** Dọn ca sau khi kết thúc luồng - mock hẹn ca kế tiếp. */
  clearCase: () => {
    clearTimeout(reassignTimer);
    set({
      caseData: null,
      caseStatus: null,
      triage: null,
      reassignmentCase: null,
      onSceneAt: null,
      hospitalArrivedAt: null,
      acceptedAt: null,
      tripKm: 0,
    });
    get().scheduleNextDispatch([NEXT_AFTER_CASE_MS, NEXT_AFTER_CASE_MS]);
  },

  /**
   * Hẹn sinh ca mock tiếp theo (chỉ chạy khi MOCK_MODE - backend dispatch
   * thật sẽ đẩy WS thay cho timer này). Truyền đoạn [minMs, maxMs] để random.
   */
  scheduleNextDispatch: (rangeMs) => {
    clearTimeout(dispatchTimer);
    if (!ENV.MOCK_MODE) return;
    const [minMs, maxMs] = rangeMs;
    const delay = minMs + Math.random() * (maxMs - minMs);
    dispatchTimer = setTimeout(() => {
      const { onDuty, caseData } = useDriverShiftStore.getState();
      if (!onDuty || caseData) return; // điều kiện đã đổi thì bỏ lượt này
      const nextCase = generateDispatch(useDriverShiftStore.getState().lastPosition);
      get().receiveDispatch(nextCase);
    }, delay);
  },

  /**
   * Hẹn đề xuất TÁI ĐIỀU ĐỘNG khi đang RETURNING (D-07 - gap D1: backend thật
   * đẩy WS RETURNING_TRIP_REASSIGNED). Ca mới sinh GẦN VỊ TRÍ GPS THẬT lúc đó.
   */
  scheduleReassignment: (rangeMs) => {
    clearTimeout(reassignTimer);
    if (!ENV.MOCK_MODE) return;
    const [minMs, maxMs] = rangeMs;
    const delay = minMs + Math.random() * (maxMs - minMs);
    reassignTimer = setTimeout(() => {
      const { onDuty, caseStatus, reassignmentCase } = useDriverShiftStore.getState();
      if (!onDuty || caseStatus !== DRIVER_CASE_STATUS.RETURNING || reassignmentCase) return;
      const newCase = generateReassignment(useDriverShiftStore.getState().lastPosition);
      set({ reassignmentCase: newCase });
    }, delay);
  },
}));
