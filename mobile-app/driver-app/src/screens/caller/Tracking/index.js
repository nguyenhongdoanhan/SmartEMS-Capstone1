/**
 * C-04 Theo dõi xe (real-time) - đúng mockup tài liệu thiết kế:
 * - Map full màn: pin đỏ người gọi + vòng xanh xe cấp cứu (di chuyển realtime)
 *   + polyline tuyến đi + vòng độ chính xác tại hiện trường
 * - Bottom sheet: badge trạng thái · mã EMG, dòng xe 🚑 + biển số, tài xế + điểm,
 *   ETA lớn đỏ + khoảng cách, 3 nút Gọi / Nhắn / Chia sẻ vị trí, FSM stepper 5 bước
 * - Khi TRIP_COMPLETED -> tự chuyển C-05 (Hoàn tất & đánh giá)
 * Vị trí xe cập nhật qua event "ambulance_position" (mock ~1.5s/lần);
 * camera tự fit cả 2 pin mỗi lần cập nhật.
 */
import React, { useEffect, useRef, useState } from 'react';
import { Ionicons } from '@expo/vector-icons';
import { StatusBar } from 'expo-status-bar';
import { Alert, Linking, Modal, Pressable, Share, StyleSheet, Text, View } from 'react-native';
import { Circle, Marker, Polyline } from 'react-native-maps';
import AppMap from '../../../components/AppMap';

import { SafeAreaView } from 'react-native-safe-area-context';

import { FsmStepper } from '../../../components';
import { approxMeters, nearestOnRoute, routeAhead } from '../../../utils/geo';
import { useEmergencyStore } from '../../../store/emergency';
import { emergencyCode, isFinalStatus, isMatchingStatus } from '../../../constants/trip';
import { colors, fontSize, fontWeight, radius, spacing } from '../../../theme';
import { goToRoot } from '../../../utils/nav';

// SĐT tài xế đến từ backend (ambulance.driver_phone, qua WS trip_status hoặc
// GET /emergencies/{id}). Trước đây màn này ghi cứng một số demo - mà đúng số của
// tài khoản người gọi mẫu - nên bấm "Gọi" là gọi vào chính mình.

const OFF_ROUTE_M = 80;        // xe lệch tuyến quá ngưỡng này -> lấy lại đường
const NEAR_SCENE_M = 120;      // đã sát người gọi: không dựng lại tuyến nữa (xem effect bên dưới)
const REROUTE_MIN_MS = 15000;  // và không hỏi OSRM dồn dập hơn mức này
const ROUTED_STATUSES = ['AMBULANCE_ASSIGNED', 'DRIVER_ACCEPTED', 'DRIVER_EN_ROUTE'];

/** Lý do xin hủy - điều phối viên đọc được khi gọi lại xác minh. */
const CANCEL_REASONS = [
  { key: 'ok', label: 'Bệnh nhân đã ổn, không cần xe nữa' },
  { key: 'mistake', label: 'Gọi nhầm / bấm nhầm' },
  { key: 'other', label: 'Đã tự đưa bệnh nhân đến cơ sở y tế' },
];

/** Badge trạng thái bottom sheet theo event backend. */
const SHEET_BADGE = {
  DRIVER_EN_ROUTE: { text: 'ĐANG TRÊN ĐƯỜNG ĐẾN HIỆN TRƯỜNG', bg: colors.badge.transport.bg, tc: colors.badge.transport.text },
  ARRIVED_ON_SCENE: { text: 'XE ĐÃ TỚI HIỆN TRƯỜNG', bg: colors.badge.success.bg, tc: colors.badge.success.text },
  TRANSPORTING: { text: 'ĐANG VẬN CHUYỂN', bg: colors.badge.transport.bg, tc: colors.badge.transport.text },
  AT_HOSPITAL: { text: 'ĐÃ TỚI BỆNH VIỆN', bg: colors.badge.success.bg, tc: colors.badge.success.text },
  TRIP_COMPLETED: { text: 'HOÀN TẤT CA CỨU', bg: colors.badge.success.bg, tc: colors.badge.success.text },
};

export default function TrackingScreen({ navigation }) {
  const { emergency, ambulance, hospital, route, cancelRequest, requestCancel, finishCancelled, refreshRoute } =
    useEmergencyStore();
  const mapRef = useRef(null);
  const lastRerouteAt = useRef(0);
  const [askReason, setAskReason] = useState(false);
  const [reasonKey, setReasonKey] = useState(null);
  const [sending, setSending] = useState(false);

  const status = emergency?.status;
  const scene = emergency ? { latitude: emergency.latitude, longitude: emergency.longitude } : null;

  // Điều phối viên đã xác nhận hủy -> báo rõ rồi về trang chủ (không để màn theo dõi treo).
  useEffect(() => {
    if (status !== 'CANCELLED') return;
    finishCancelled();
    Alert.alert('Yêu cầu đã được hủy', 'Điều phối viên đã xác nhận hủy. Xe cấp cứu đã được báo dừng.');
    goToRoot(navigation, 'CallerTabs');
  }, [status, finishCancelled, navigation]);

  // Bị từ chối -> nói thẳng là xe VẪN đang tới (im lặng sẽ bị hiểu nhầm là xe đã dừng).
  const rejectedNote = cancelRequest?.state === 'REJECTED' ? cancelRequest.note : null;
  useEffect(() => {
    if (cancelRequest?.state !== 'REJECTED') return;
    Alert.alert(
      'Chưa thể hủy',
      `Điều phối viên giữ xe tiếp tục đến.${rejectedNote ? `\n\n"${rejectedNote}"` : ''}\n\nNếu cần, hãy gọi tổng đài.`,
    );
  }, [cancelRequest?.state, rejectedNote]);

  // Vào nhầm C-04 khi vẫn còn đang matching -> đẩy về C-03 (bảo vệ luồng)
  useEffect(() => {
    if (status && isMatchingStatus(status)) navigation.replace('Matching');
  }, [status, navigation]);

  // Hoàn tất -> sang C-05 đánh giá
  useEffect(() => {
    if (status === 'TRIP_COMPLETED') navigation.replace('Completion');
  }, [status, navigation]);

  // Đường đi xe -> hiện trường là ĐƯỜNG BỘ thật (OSRM). Tuyến chỉ được đẩy một lần lúc điều
  // xe nên: chưa có (mở lại app giữa ca) hoặc xe chạy lệch tuyến thì tự lấy lại, nhưng tối đa
  // 1 lần / 15 giây.
  useEffect(() => {
    if (!ambulance?.coords || !emergency || !ROUTED_STATUSES.includes(status)) return;
    // Xe đã sát người gọi: tuyến còn lại chỉ vài chục mét. Hỏi OSRM lúc này chỉ cho ra một
    // đoạn vòng vèo (nó "bám" xe vào con đường gần nhất, có khi là hẻm bên kia) và đường vẽ
    // nhảy lung tung đúng lúc người gọi đang nhìn kỹ nhất. Giữ nguyên tuyến đang có.
    if (approxMeters(ambulance.coords, emergency) < NEAR_SCENE_M) return;
    const missing = !route || route.length < 2;
    const offRoute = !missing && nearestOnRoute(ambulance.coords, route).meters > OFF_ROUTE_M;
    if (!missing && !offRoute) return;
    const now = Date.now();
    if (now - lastRerouteAt.current < REROUTE_MIN_MS) return;
    lastRerouteAt.current = now;
    refreshRoute();
  }, [ambulance?.coords, route, status, emergency, refreshRoute]);

  // Mỗi lần vị trí xe cập nhật -> camera fit cả 2 pin (lần đầu fit ngay khi có xe)
  useEffect(() => {
    if (!scene || !ambulance?.coords || !mapRef.current) return;
    if (ambulance.coords.latitude === scene.latitude && ambulance.coords.longitude === scene.longitude) return;
    mapRef.current.fitToCoordinates([scene, ambulance.coords], {
      edgePadding: { top: 90, right: 50, bottom: 400, left: 50 },
      animated: true,
    });
  }, [ambulance?.coords, scene]);

  if (!emergency || !scene) {
    return (
      <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
        <View style={styles.center}>
          <Text style={styles.emptyTitle}>Chưa có yêu cầu cấp cứu nào</Text>
          <Text style={styles.emptySub}>Khi bạn gửi SOS, xe cấp cứu sẽ hiện realtime tại đây.</Text>
          <Pressable style={styles.homeBtn} onPress={() => navigation.navigate('Home')}>
            <Text style={styles.homeBtnText}>Về trang chủ</Text>
          </Pressable>
        </View>
      </SafeAreaView>
    );
  }

  // Chỉ vẽ phần đường CÒN LẠI phía trước xe: đoạn xe đã chạy qua không còn ý nghĩa, và đầu
  // đường luôn nối đúng vào vị trí xe thật.
  // Tuyến CHỈ có nghĩa khi xe đang đi tới người gọi. Từ lúc xe tới nơi trở đi nó là tuyến CŨ
  // (từ trạm tới hiện trường) - vẽ tiếp sẽ thành một đường dài nối xe với nơi nó đã rời đi.
  // Xe ở rất gần mà đường còn lại vòng vô lý (sai số GPS/đường một chiều) thì routeAhead trả null.
  let visibleRoute = null;
  if (route?.length > 1 && ROUTED_STATUSES.includes(status)) {
    visibleRoute = ambulance?.coords ? routeAhead(route, ambulance.coords, scene) : route;
  }

  const code = emergencyCode(emergency.id);
  const badge = SHEET_BADGE[status] || SHEET_BADGE.DRIVER_EN_ROUTE;
  const handover = status === 'AT_HOSPITAL' || status === 'TRIP_COMPLETED';
  const etaText = handover
    ? 'Đã bàn giao'
    : status === 'ARRIVED_ON_SCENE'
      ? 'Xe đã tới'
      : ambulance?.etaMinutes != null
        ? `${Math.max(1, Math.ceil(ambulance.etaMinutes))}'`
        : '—';
  const etaDone = handover || status === 'ARRIVED_ON_SCENE';
  const showDistance =
    !etaDone && ambulance?.distanceKm != null;

  // Chưa gán xe (hoặc tài xế chưa có SĐT) thì không có số để quay: làm mờ nút thay
  // vì mở ứng dụng gọi với số rỗng.
  const driverPhone = ambulance?.driverPhone || null;

  // Xe đã tới hiện trường trở đi: có bệnh nhân, tổ cấp cứu giữ ca -> người gọi không xin hủy
  // được nữa, chỉ còn gọi tổng đài.
  const pastCancel = ['ARRIVED_ON_SCENE', 'TRANSPORTING', 'AT_HOSPITAL', 'TRIP_COMPLETED'].includes(status);
  const pending = cancelRequest?.state === 'PENDING';
  const rejected = cancelRequest?.state === 'REJECTED';

  const sendCancelRequest = async () => {
    if (!reasonKey || sending) return;
    const label = CANCEL_REASONS.find((r) => r.key === reasonKey)?.label;
    setSending(true);
    const res = await requestCancel(label);
    setSending(false);
    setAskReason(false);
    setReasonKey(null);
    if (!res?.ok) {
      Alert.alert('Chưa gửi được yêu cầu', res?.reason || 'Vui lòng thử lại.');
      return;
    }
    if (res.result === 'CANCELLED') goToRoot(navigation, 'CallerTabs');
  };

  const callDriver = () => {
    if (!driverPhone) return;
    Linking.openURL(`tel:${driverPhone}`).catch(() => {});
  };

  const smsDriver = () => {
    if (!driverPhone) return;
    Linking.openURL(`sms:${driverPhone}?body=${encodeURIComponent(`SmartEMS ${code}: `)}`).catch(() => {});
  };

  const shareLocation = () =>
    Share.share({
      message: `SmartEMS ${code} — vị trí sự cố: https://maps.google.com/?q=${scene.latitude},${scene.longitude}`,
    }).catch(() => {});

  return (
    <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
      <StatusBar style="dark" />
      <View style={styles.flex}>
        <AppMap
          ref={mapRef}
          style={styles.map}
          initialRegion={{
            latitude: scene.latitude,
            longitude: scene.longitude,
            latitudeDelta: 0.02,
            longitudeDelta: 0.02,
          }}
          accessibilityLabel="Bản đồ theo dõi xe cứu thương"
        >
          {/* Vòng độ chính xác tại hiện trường */}
          <Circle
            center={scene}
            radius={25}
            strokeColor="rgba(220, 38, 38, 0.35)"
            fillColor="rgba(220, 38, 38, 0.08)"
          />

          {/* Pin đỏ: vị trí người gọi */}
          <Marker coordinate={scene} pinColor={colors.primary} title="Vị trí của bạn" description={emergency.address || ''} />

          {/* Pin xe cứu thương: vòng xanh + icon (mockup C-04) */}
          {ambulance?.coords && (
            <Marker coordinate={ambulance.coords} title={`Xe ${ambulance.id || ''}`} description={ambulance.plate || ''}>
              <View style={styles.ambPin}>
                <Ionicons name="medical" size={20} color={colors.textOnPrimary} />
              </View>
            </Marker>
          )}

          {/* Polyline tuyến đi */}
          {visibleRoute?.length > 1 && (
            <Polyline coordinates={visibleRoute} strokeColor={colors.mapRoute} strokeWidth={4} />
          )}
        </AppMap>

        {/* Bottom sheet thông tin chuyến (mockup C-04) */}
        <View style={styles.sheet}>
          <View style={[styles.badge, { backgroundColor: badge.bg }]}>
            <Text style={[styles.badgeText, { color: badge.tc }]}>
              {badge.text} · {code}
            </Text>
          </View>

          <View style={styles.infoRow}>
            <View style={styles.infoLeft}>
              <Text style={styles.ambTitle}>
                🚑 {ambulance?.id || '—'} · {ambulance?.plate || ''}
              </Text>
              <Text style={styles.driverText}>
                Tài xế {ambulance?.driver || '—'} · ⭐ {ambulance?.rating ?? '—'}
              </Text>
              {(status === 'TRANSPORTING' || status === 'AT_HOSPITAL') && !!hospital?.name && (
                <Text style={styles.hospitalText}>Đưa tới: {hospital.name}</Text>
              )}
            </View>
            <View style={styles.etaBox}>
              <Text style={[styles.etaText, etaDone && styles.etaTextDone]}>{etaText}</Text>
              {showDistance && (
                <Text style={styles.etaSub}>{ambulance.distanceKm.toFixed(1)} km</Text>
              )}
            </View>
          </View>

          {/* 3 nút hành động (mockup: Gọi / Nhắn / Chia sẻ vị trí) */}
          <View style={styles.actionRow}>
            <Pressable
              style={({ pressed }) => [styles.actionBtn, styles.callBtn, !driverPhone && styles.actionBtnOff, pressed && { opacity: 0.85 }]}
              onPress={callDriver}
              disabled={!driverPhone}
              accessibilityState={{ disabled: !driverPhone }}
            >
              <Ionicons name="call" size={18} color={colors.textOnPrimary} />
              <Text style={[styles.actionText, { color: colors.textOnPrimary }]}>Gọi</Text>
            </Pressable>
            <Pressable
              style={({ pressed }) => [styles.actionBtn, styles.smsBtn, !driverPhone && styles.actionBtnOff, pressed && { opacity: 0.85 }]}
              onPress={smsDriver}
              disabled={!driverPhone}
              accessibilityState={{ disabled: !driverPhone }}
            >
              <Ionicons name="chatbubble-ellipses-outline" size={18} color={colors.text} />
              <Text style={[styles.actionText, { color: colors.text }]}>Nhắn</Text>
            </Pressable>
            <Pressable style={({ pressed }) => [styles.actionBtn, styles.shareBtn, pressed && { opacity: 0.85 }]} onPress={shareLocation}>
              <Ionicons name="share-social-outline" size={18} color={colors.textOnPrimary} />
              <Text style={[styles.actionText, { color: colors.textOnPrimary }]}>Chia sẻ vị trí</Text>
            </Pressable>
          </View>

          <View style={styles.steerWrap}>
            <FsmStepper status={status} />
          </View>

          {/* Sau khi tài xế nhận, người gọi chỉ XIN hủy; điều phối viên xác minh rồi quyết định. */}
          {pending && (
            <View style={styles.cancelNote}>
              <Text style={styles.cancelNoteTitle}>Đã gửi yêu cầu hủy</Text>
              <Text style={styles.cancelNoteText}>
                Điều phối viên sẽ gọi lại để xác minh. Xe vẫn tiếp tục đến cho tới khi được xác nhận hủy.
              </Text>
            </View>
          )}
          {!pending && !pastCancel && (
            <Pressable style={({ pressed }) => [styles.cancelBtn, pressed && { opacity: 0.8 }]} onPress={() => setAskReason(true)}>
              <Text style={styles.cancelText}>{rejected ? 'Gửi lại yêu cầu hủy' : 'Yêu cầu hủy cấp cứu'}</Text>
            </Pressable>
          )}
          {!pending && pastCancel && status !== 'TRIP_COMPLETED' && (
            <Text style={styles.cancelHint}>Xe đã tới hiện trường - cần dừng ca vui lòng gọi tổng đài.</Text>
          )}
        </View>
      </View>

      <Modal visible={askReason} transparent animationType="fade" onRequestClose={() => setAskReason(false)}>
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>Yêu cầu hủy cấp cứu</Text>
            <Text style={styles.modalSub}>
              Tài xế đã nhận ca nên điều phối viên cần gọi lại xác minh trước khi xe dừng. Chỉ gửi khi bệnh nhân an toàn.
            </Text>
            {CANCEL_REASONS.map((r) => (
              <Pressable
                key={r.key}
                style={[styles.reasonRow, reasonKey === r.key && styles.reasonRowOn]}
                onPress={() => setReasonKey(r.key)}
              >
                <Ionicons
                  name={reasonKey === r.key ? 'radio-button-on' : 'radio-button-off'}
                  size={20}
                  color={reasonKey === r.key ? colors.primary : colors.textSecondary}
                />
                <Text style={styles.reasonText}>{r.label}</Text>
              </Pressable>
            ))}
            <View style={styles.modalActions}>
              <Pressable style={[styles.modalBtn, styles.modalBtnGhost]} onPress={() => setAskReason(false)}>
                <Text style={styles.modalBtnGhostText}>Giữ yêu cầu</Text>
              </Pressable>
              <Pressable
                style={[styles.modalBtn, styles.modalBtnDanger, (!reasonKey || sending) && { opacity: 0.45 }]}
                onPress={sendCancelRequest}
                disabled={!reasonKey || sending}
              >
                <Text style={styles.modalBtnDangerText}>{sending ? 'Đang gửi...' : 'Gửi yêu cầu'}</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background },
  flex: { flex: 1 },
  map: { flex: 1 },

  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.xl },
  emptyTitle: { fontSize: fontSize.l, fontWeight: fontWeight.semibold, color: colors.text, textAlign: 'center' },
  emptySub: { fontSize: fontSize.s, color: colors.textSecondary, textAlign: 'center', marginTop: spacing.s, marginBottom: spacing.xl, lineHeight: 20 },
  homeBtn: { backgroundColor: colors.primary, borderRadius: radius.m, paddingVertical: spacing.m, paddingHorizontal: spacing.xl },
  homeBtnText: { color: colors.textOnPrimary, fontWeight: fontWeight.semibold },

  ambPin: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: colors.blue,
    borderWidth: 3,
    borderColor: 'rgba(37, 99, 235, 0.25)',
    alignItems: 'center',
    justifyContent: 'center',
  },

  sheet: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: colors.surface,
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.l,
    paddingBottom: spacing.l,
    elevation: 12,
    shadowColor: '#000',
    shadowOpacity: 0.18,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: -3 },
  },
  badge: {
    alignSelf: 'flex-start',
    borderRadius: radius.full,
    paddingHorizontal: spacing.m,
    paddingVertical: spacing.xs + 2,
    marginBottom: spacing.m,
  },
  badgeText: { fontSize: fontSize.xs, fontWeight: fontWeight.bold, letterSpacing: 0.3 },

  infoRow: { flexDirection: 'row', alignItems: 'center' },
  infoLeft: { flex: 1, marginRight: spacing.m },
  ambTitle: { fontSize: fontSize.l, fontWeight: fontWeight.bold, color: colors.text },
  driverText: { fontSize: fontSize.s, color: colors.textSecondary, marginTop: 2 },
  hospitalText: { fontSize: fontSize.s, color: colors.blue, marginTop: 2, fontWeight: fontWeight.medium },
  etaBox: { alignItems: 'flex-end' },
  etaText: { fontSize: 34, fontWeight: fontWeight.bold, color: colors.primary, lineHeight: 38 },
  etaTextDone: { fontSize: fontSize.l, color: colors.successStrong, lineHeight: 38 },
  etaSub: { fontSize: fontSize.s, color: colors.textSecondary, marginTop: 2 },

  actionRow: { flexDirection: 'row', gap: spacing.m, marginTop: spacing.l },
  actionBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.s,
    minHeight: 46,
    borderRadius: radius.m,
  },
  callBtn: { backgroundColor: colors.primary },
  smsBtn: { backgroundColor: colors.bgSubtle },
  shareBtn: { backgroundColor: colors.dark },
  cancelBtn: { alignItems: 'center', justifyContent: 'center', minHeight: 40, marginTop: spacing.s },
  cancelText: { color: colors.textSecondary, fontSize: fontSize.s, fontWeight: fontWeight.medium },
  cancelHint: { textAlign: 'center', color: colors.textSecondary, fontSize: fontSize.xs, marginTop: spacing.s },
  cancelNote: {
    marginTop: spacing.m,
    padding: spacing.m,
    borderRadius: radius.m,
    backgroundColor: colors.bgSubtle,
  },
  cancelNoteTitle: { color: colors.text, fontWeight: fontWeight.semibold, fontSize: fontSize.s },
  cancelNoteText: { color: colors.textSecondary, fontSize: fontSize.xs, marginTop: 2, lineHeight: 17 },

  modalBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'center', padding: spacing.xl },
  modalCard: { backgroundColor: colors.surface, borderRadius: radius.l, padding: spacing.xl },
  modalTitle: { fontSize: fontSize.l, fontWeight: fontWeight.bold, color: colors.text },
  modalSub: { fontSize: fontSize.s, color: colors.textSecondary, marginTop: spacing.s, marginBottom: spacing.m, lineHeight: 19 },
  reasonRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.m,
    paddingVertical: spacing.m,
    paddingHorizontal: spacing.m,
    borderRadius: radius.m,
  },
  reasonRowOn: { backgroundColor: colors.bgSubtle },
  reasonText: { flex: 1, color: colors.text, fontSize: fontSize.s },
  modalActions: { flexDirection: 'row', gap: spacing.m, marginTop: spacing.l },
  modalBtn: { flex: 1, minHeight: 46, borderRadius: radius.m, alignItems: 'center', justifyContent: 'center' },
  modalBtnGhost: { backgroundColor: colors.bgSubtle },
  modalBtnGhostText: { color: colors.text, fontWeight: fontWeight.semibold },
  modalBtnDanger: { backgroundColor: colors.primary },
  modalBtnDangerText: { color: colors.textOnPrimary, fontWeight: fontWeight.semibold },
  actionBtnOff: { opacity: 0.45 }, // chưa có SĐT tài xế -> nút Gọi/Nhắn mờ đi
  actionText: { fontSize: fontSize.s, fontWeight: fontWeight.semibold },

  steerWrap: { marginTop: spacing.l },
});
