/**
 * D-05 Vận chuyển bệnh nhân tới bệnh viện (full màn, không tab) - đúng mockup:
 * - Map: vòng xanh xe tại GPS THẬT (store 3s/lần) + marker BV đích + polyline
 *   nét đứt từ vị trí hiện tại tới BV (cập nhật theo từng bản tin GPS).
 * - Bottom sheet: badge xanh dương "● ĐANG VẬN CHUYỂN BỆNH NHÂN" + card đích
 *   (tên BV + km còn lại + ETA sống 30 km/h) + badge "● Đã gửi" (phiếu triage
 *   đã gửi trước ở D-04) + stepper "VÒNG ĐỜI CHUYẾN ĐI" 5 bước (bước
 *   Vận chuyển active).
 * - Nút navy "BÀN GIAO BỆNH NHÂN" (rút gọn từ title 33 ký tự gây wrap chữ
 *   "NHÂN" xuống dòng, để lại khoảng trống bên phải) -> FSM AT_HOSPITAL -> D-06.
 * Vào màn là đang TRANSPORTING (D-04 đã chốt khi bấm VẬN CHUYỂN BỆNH NHÂN).
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Ionicons } from '@expo/vector-icons';
import { StatusBar } from 'expo-status-bar';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Marker, Polyline } from 'react-native-maps';
import AppMap from '../../../components/AppMap';

import { SafeAreaView } from 'react-native-safe-area-context';

import { AppButton } from '../../../components';
import { DRIVER_CASE_STATUS } from '../../../constants/driverTrip';
import { useDriverShiftStore } from '../../../store/driverShift';
import { colors, fontSize, fontWeight, radius, spacing } from '../../../theme';
import { formatKm, formatMinutes } from '../../../utils/format';
import { etaMinutes, haversineKm } from '../../../utils/geo';
import { useRoadRouteInfo } from '../../../utils/useRoadRoute';
import { ENV } from '../../../config/env';
import HospitalPicker from './HospitalPicker';

/** Stepper vòng đời chuyến đi (mockup D-05) - bước 3 "Vận chuyển" đang active. */
const TRIP_STEPS = ['Điều độ', 'Hiện trường', 'Vận chuyển', 'Bệnh viện', 'Về trạm'];
const ACTIVE_STEP = 2;

export default function DriverTransportScreen({ navigation }) {
  const { caseData, caseStatus, lastPosition, arriveAtHospital, ensureHospital, setHospital } = useDriverShiftStore();
  const [picking, setPicking] = useState(false);
  const hasHospital = !!caseData?.hospital;

  // Mở lại app giữa ca (hoặc lỡ mạng lúc tới hiện trường) thì chưa có đích: chọn BV gần nhất.
  useEffect(() => {
    if (caseData && !hasHospital) ensureHospital();
  }, [caseData?.dispatchId, hasHospital, ensureHospital]);
  const mapRef = useRef(null);

  // Camera fit cả xe + BV mỗi khi có bản tin GPS mới (pattern D-03/C-04).
  useEffect(() => {
    if (!caseData?.hospital || !lastPosition || !mapRef.current) return;
    mapRef.current.fitToCoordinates([lastPosition, caseData.hospital.coords], {
      edgePadding: { top: 140, right: 50, bottom: 380, left: 50 },
      animated: true,
    });
  }, [lastPosition?.latitude, lastPosition?.longitude, caseData?.code, caseData?.hospital?.id]);

  // Bất thường: vào màn mà không ở pha TRANSPORTING (vd ca bị dọn) -> thoát.
  useEffect(() => {
    if (caseStatus !== DRIVER_CASE_STATUS.TRANSPORTING) navigation.goBack();
  }, [caseStatus, navigation]);

  // Vùng nhìn ban đầu: giữa xe (hoặc hiện trường nếu chưa có GPS) và BV.
  const initialRegion = useMemo(() => {
    if (!caseData?.hospital) return null;
    const from = lastPosition || caseData.coords;
    return {
      latitude: (from.latitude + caseData.hospital.coords.latitude) / 2,
      longitude: (from.longitude + caseData.hospital.coords.longitude) / 2,
      latitudeDelta: Math.max(Math.abs(from.latitude - caseData.hospital.coords.latitude) * 2.4, 0.012),
      longitudeDelta: Math.max(Math.abs(from.longitude - caseData.hospital.coords.longitude) * 2.4, 0.012),
    };
  }, [caseData?.code, !!lastPosition]);

  // Đường BỘ thật tới BV (OSRM). Gọi trước mọi return sớm để thứ tự hook không đổi.
  const { route: road, km: roadKm, minutes: roadMin, estimated } = useRoadRouteInfo(
    lastPosition || caseData?.coords,
    caseData?.hospital?.coords,
  );

  if (!caseData?.hospital || !initialRegion) {
    return (
      <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
        <View style={styles.center}>
          <Text style={styles.emptyTitle}>
            {caseData && !hasHospital ? 'Đang chọn bệnh viện gần nhất…' : 'Không có chuyến vận chuyển'}
          </Text>
        </View>
      </SafeAreaView>
    );
  }

  const hospital = caseData.hospital;
  // Đoạn đường còn lại: từ vị trí GPS thật (chưa có fix thì từ hiện trường) tới BV.
  const from = lastPosition || caseData.coords;
  // Số liệu ưu tiên theo đường bộ thật: (1) tuyến OSRM còn lại, (2) số OSRM lúc chọn bệnh viện,
  // (3) cuối cùng mới là đường chim bay - khi đó hiện cảnh báo "ước lượng".
  const preset = hospital.etaSource === 'osrm' && roadKm == null;
  const straightKm = haversineKm(from, hospital.coords) ?? hospital.distanceFromSceneKm;
  const liveKm = roadKm ?? (preset ? hospital.distanceFromSceneKm : straightKm);
  const liveEta = roadMin ?? (preset ? hospital.etaMinutes : etaMinutes(straightKm));
  const isEstimate = roadKm == null && !preset;
  const showWarn = estimated && roadKm == null;

  const pick = (h) => {
    setPicking(false);
    if (h.id === hospital.id) return;
    setHospital({
      id: h.id,
      name: h.name,
      department: 'Khoa cấp cứu',
      coords: { latitude: h.latitude, longitude: h.longitude },
      distanceFromSceneKm: h.road_distance_km ?? h.distance_km ?? null,
      etaMinutes: h.eta_minutes ?? null,
      etaSource: h.eta_source ?? null,
    });
  };

  const arrive = () => {
    arriveAtHospital(); // TRANSPORTING -> AT_HOSPITAL
    navigation.replace('DriverHandover'); // sang D-06
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
      <StatusBar style="dark" />
      <View style={styles.flex}>
        <AppMap
          ref={mapRef}
          style={styles.map}
          initialRegion={initialRegion}
          accessibilityLabel="Bản đồ vận chuyển bệnh nhân tới bệnh viện"
        >
          {/* Đường bộ thật từ xe tới BV (OSRM). Chưa có đường thì KHÔNG vẽ, không vẽ đường thẳng. */}
          {road && <Polyline coordinates={road} strokeColor={colors.mapRoute} strokeWidth={5} />}

          {/* Xe cứu thương tại vị trí GPS thật (vòng xanh - pattern D-03) */}
          <Marker coordinate={from} title={`Xe của bạn · ${caseData.code}`} description="GPS cập nhật 3 giây/lần">
            <View style={styles.carPin}>
              <Ionicons name="medical" size={20} color={colors.textOnPrimary} />
            </View>
          </Marker>

          {/* Bệnh viện đích (marker "+" màu xanh dương như mockup) */}
          <Marker
            coordinate={hospital.coords}
            title={hospital.name}
            description={hospital.department}
            accessibilityLabel={`Đích tới ${hospital.name}`}
          >
            <View style={styles.hospitalPin}>
              <Ionicons name="add" size={26} color={colors.textOnPrimary} />
            </View>
          </Marker>
        </AppMap>

        {/* ===== Bottom sheet thông tin chuyến vận chuyển ===== */}
        <View style={styles.sheet}>
          <View style={styles.badge}>
            <Text style={styles.badgeText}>● ĐANG VẬN CHUYỂN BỆNH NHÂN</Text>
          </View>

          {showWarn ? (
            <View style={styles.warnBox}>
              <Text style={styles.warnText}>⚠ Chưa có đường bộ thật (mất kết nối bản đồ). Thời gian và quãng đường chỉ là ước lượng.</Text>
            </View>
          ) : null}

          <View style={styles.destRow}>
            <View style={styles.destLeft}>
              <Text style={styles.hospitalName}>{hospital.name}</Text>
              <Text style={styles.destSub}>
                {formatKm(liveKm)} · còn {formatMinutes(liveEta)}{isEstimate ? ' (ước lượng)' : ''}
              </Text>
              {ENV.MOCK_MODE ? null : (
                <Pressable onPress={() => setPicking(true)} hitSlop={8} accessibilityRole="button" accessibilityLabel="Đổi bệnh viện">
                  <Text style={styles.changeLink}>Đổi bệnh viện ›</Text>
                </Pressable>
              )}
            </View>
            <View style={styles.sentBox}>
              <View style={styles.sentBadge}>
                <Text style={styles.sentBadgeText}>● Đã gửi</Text>
              </View>
              <Text style={styles.sentLabel}>phiếu triage → BV</Text>
            </View>
          </View>

          {/* Stepper vòng đời chuyến đi (5 bước - mockup D-05) */}
          <Text style={styles.stepTitle}>VÒNG ĐỜI CHUYẾN ĐI — {caseData.code}</Text>
          {/* Dot và nhãn cùng 1 hệ 5 cột flex đều (stepCol) -> tâm nhãn trùng
              tâm ô tròn ở MỌI cột. Trước đây dot ghim mép + line flex:1 nên
              2 hàng lệch hệ tọa độ, chỉ cột giữa khớp do đối xứng qua trục. */}
          <View style={styles.dotsRow}>
            {TRIP_STEPS.map((_, i) => (
              <View key={i} style={styles.stepCol}>
                {i > 0 && <View style={[styles.stepLineL, i <= ACTIVE_STEP && styles.stepLineDone]} />}
                {i < TRIP_STEPS.length - 1 && (
                  <View style={[styles.stepLineR, i < ACTIVE_STEP && styles.stepLineDone]} />
                )}
                <View
                  style={[
                    styles.stepDot,
                    i < ACTIVE_STEP && styles.stepDotDone,
                    i === ACTIVE_STEP && styles.stepDotActive,
                    i > ACTIVE_STEP && styles.stepDotTodo,
                  ]}
                />
              </View>
            ))}
          </View>
          <View style={styles.labelsRow}>
            {TRIP_STEPS.map((label) => (
              <Text key={label} style={styles.stepLabel} numberOfLines={1}>
                {label}
              </Text>
            ))}
          </View>

          <AppButton
            variant="dark"
            size="lg"
            title="BÀN GIAO BỆNH NHÂN"
            onPress={arrive}
          />
        </View>
      </View>
      <HospitalPicker
        visible={picking}
        from={from}
        currentId={hospital.id}
        onPick={pick}
        onClose={() => setPicking(false)}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background },
  flex: { flex: 1 },
  map: { flex: 1 },

  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.xl },
  emptyTitle: { fontSize: fontSize.l, fontWeight: fontWeight.semibold, color: colors.text },

  carPin: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: colors.blue,
    borderWidth: 3,
    borderColor: 'rgba(37, 99, 235, 0.25)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  hospitalPin: {
    width: 40,
    height: 40,
    borderRadius: radius.m,
    backgroundColor: colors.blue,
    borderWidth: 2,
    borderColor: colors.blueBg,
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
    backgroundColor: colors.blueBg,
    borderRadius: radius.full,
    paddingHorizontal: spacing.m,
    paddingVertical: spacing.xs + 2,
    marginBottom: spacing.m,
  },
  badgeText: { fontSize: fontSize.xs, fontWeight: fontWeight.bold, color: '#1E40AF', letterSpacing: 0.3 },

  destRow: { flexDirection: 'row', alignItems: 'center' },
  destLeft: { flex: 1, marginRight: spacing.m },
  hospitalName: { fontSize: fontSize.l, fontWeight: fontWeight.bold, color: colors.text },
  destSub: { fontSize: fontSize.s, color: colors.textSecondary, marginTop: 2 },
  changeLink: { fontSize: fontSize.s, fontWeight: fontWeight.bold, color: colors.blue, marginTop: 6 },
  warnBox: { backgroundColor: colors.warningBg, borderRadius: radius.m, padding: spacing.m, marginBottom: spacing.m },
  warnText: { fontSize: fontSize.s, color: '#92400E' },
  sentBox: { alignItems: 'flex-end' },
  sentBadge: {
    backgroundColor: colors.successBg,
    borderRadius: radius.full,
    paddingHorizontal: spacing.m,
    paddingVertical: spacing.xs + 2,
  },
  sentBadgeText: { fontSize: fontSize.xs, fontWeight: fontWeight.bold, color: colors.successStrong },
  sentLabel: { fontSize: 10, color: colors.textMuted, marginTop: 2 },

  // Stepper
  stepTitle: {
    fontSize: fontSize.xs,
    fontWeight: fontWeight.bold,
    color: colors.textSecondary,
    letterSpacing: 0.5,
    marginTop: spacing.l,
    marginBottom: spacing.s,
  },
  dotsRow: { flexDirection: 'row' }, // alignItems mặc định stretch -> cột cao bằng nhau
  stepCol: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  stepDot: { width: 14, height: 14, borderRadius: radius.full },
  stepDotDone: { backgroundColor: colors.success },
  stepDotActive: {
    width: 20,
    height: 20,
    backgroundColor: colors.blue,
    borderWidth: 4,
    borderColor: colors.blueBg,
  },
  stepDotTodo: { backgroundColor: colors.surface, borderWidth: 2, borderColor: colors.border },
  // Nửa line tuyệt đối trong cột: nửa PHẢI của cột i + nửa TRÁI của cột i+1
  // ghép thành đoạn nối liền mạch tâm-dot(i) -> tâm-dot(i+1), không phụ thuộc
  // độ rộng chữ hay cỡ màn hình.
  stepLineL: {
    position: 'absolute',
    top: '50%',
    marginTop: -1,
    left: 0,
    width: '50%',
    height: 2,
    backgroundColor: colors.border,
  },
  stepLineR: {
    position: 'absolute',
    top: '50%',
    marginTop: -1,
    right: 0,
    width: '50%',
    height: 2,
    backgroundColor: colors.border,
  },
  stepLineDone: { backgroundColor: colors.success },
  labelsRow: { flexDirection: 'row', marginTop: spacing.s, marginBottom: spacing.l },
  stepLabel: { flex: 1, fontSize: 10, color: colors.textSecondary, textAlign: 'center' },
});
