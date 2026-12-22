/**
 * D-02 Thông báo điều động (full-screen, KHÔNG tab bar) - đúng mockup:
 * - Khối đỏ 2/3 màn: icon đèn nháy (pulse) + "YÊU CẦU ĐIỀU ĐỘNG MỚI"
 *   + dòng phụ "Tự động hủy sau" + vòng đếm ngược 12s (ring SVG co dần)
 *   với số giây + đơn vị "s" đặt gọn giữa vòng. Ring là lớp absolute,
 *   số đếm nằm trong luồng layout (pattern SosHoldButton) để không bị
 *   Yoga/Fabric đo sai kích thước Svg làm bộ đếm trôi ra ngoài vòng.
 * - Card trắng: badge CRITICAL + mã EMG + địa chỉ + 3 số (khoảng cách · ETA ·
 *   nạn nhân) + hộp vàng ghi chú hiện trường.
 * - 2 nút: "CHẤP NHẬN — BẮT ĐẦU CHUYẾN ĐI" (xanh lá - quy ước nhận ca) /
 *   "Từ chối (ghi nhận hệ thống)" (xám).
 * - Hết 12s không bấm -> coi như từ chối (tài xế bận) - FE tự chốt.
 * - Chặn nút back trong lúc đếm ngược: tài xế phải chọn hoặc chờ hết giờ.
 * Mục tiêu hệ thống: dispatch < 30s - countdown này là cam kết phía tài xế.
 */
import React, { useEffect, useRef, useState } from 'react';
import { Ionicons } from '@expo/vector-icons';
import { StatusBar } from 'expo-status-bar';
import { Animated, BackHandler, Easing, StyleSheet, Text, View } from 'react-native';

import { AppButton, Badge } from '../../../components';
import ProgressRing from '../../../components/ProgressRing';
import { DISPATCH_COUNTDOWN_S, DRIVER_CASE_STATUS } from '../../../constants/driverTrip';
import { useDriverShiftStore } from '../../../store/driverShift';
import { formatCount, formatKm, formatMinutes } from '../../../utils/format';
import { colors, fontSize, fontWeight, radius, spacing } from '../../../theme';

const RING_SIZE = 128;
const STROKE = 7;
const R = (RING_SIZE - STROKE) / 2 - 2;

export default function DriverDispatchAlertScreen({ navigation }) {
  const { caseData, caseStatus, acceptDispatch, declineDispatch } = useDriverShiftStore();
  const [remaining, setRemaining] = useState(DISPATCH_COUNTDOWN_S);

  /**
   * Tài xế đã tự chốt (nhận / từ chối / hết giờ) hay chưa.
   *
   * Bấm "CHẤP NHẬN" làm caseStatus đổi DISPATCH_PENDING -> DRIVER_ACCEPTED NGAY, nên
   * effect canh "ca bị thu hồi" bên dưới cũng nổ và gọi goBack() trong khi accept()
   * đang replace sang D-03. Hai lệnh điều hướng chồng nhau: tài xế bị đá khỏi luồng,
   * về lại tab chủ với một ca đã nhận mà không vào được màn dẫn đường. Cờ này cho
   * effect biết việc chuyển màn đã có người lo.
   */
  const decided = useRef(false);

  // Ring co dần đều trong 12s (JS driver - strokeDashoffset SVG như SosHoldButton).
  const progress = useRef(new Animated.Value(0)).current;
  // Icon đèn nháy: phồng lên - xẹp xuống lặp lại.
  const pulse = useRef(new Animated.Value(1)).current;

  useEffect(() => {
    Animated.timing(progress, {
      toValue: 1,
      duration: DISPATCH_COUNTDOWN_S * 1000,
      easing: Easing.linear,
      useNativeDriver: false,
    }).start();
    Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 1.15, duration: 450, useNativeDriver: true }),
        Animated.timing(pulse, { toValue: 1, duration: 450, useNativeDriver: true }),
      ]),
    ).start();

    const tick = setInterval(() => setRemaining((s) => Math.max(0, s - 1)), 1000);
    const expire = setTimeout(() => {
      // Hết giờ không chọn -> hệ thống ghi nhận tài xế bận (như nút Từ chối).
      if (decided.current) return;
      decided.current = true;
      declineDispatch();
      navigation.goBack();
    }, DISPATCH_COUNTDOWN_S * 1000);

    // Chặn back Android trong countdown - buộc chọn ý thức hoặc chờ hết giờ.
    const blockBack = BackHandler.addEventListener('hardwareBackPress', () => true);

    return () => {
      clearInterval(tick);
      clearTimeout(expire);
      blockBack.remove();
      progress.stopAnimation();
    };
  }, []);

  // Bất thường: vào màn mà đề xuất đã bị dọn (vd tắt trực từ nơi khác) -> thoát.
  // Chỉ xử lý khi tài xế CHƯA tự chốt, nếu không sẽ đá luôn người vừa bấm Chấp nhận.
  useEffect(() => {
    if (decided.current) return;
    if (caseStatus !== DRIVER_CASE_STATUS.DISPATCH_PENDING) navigation.goBack();
  }, [caseStatus, navigation]);

  const accept = () => {
    if (decided.current) return; // chặn bấm hai lần
    decided.current = true;
    acceptDispatch(); // DISPATCH_PENDING -> DRIVER_ACCEPTED
    navigation.replace('DriverNavigation'); // sang D-03
  };

  const decline = () => {
    if (decided.current) return;
    decided.current = true;
    declineDispatch();
    navigation.goBack(); // về DriverTabs
  };

  if (!caseData) return <View style={styles.screen} />;

  return (
    <View style={styles.screen}>
      <StatusBar style="light" />

      {/* ===== Khối đỏ: tiêu đề + vòng đếm ngược ===== */}
      <View style={styles.top}>
        <Animated.View style={[styles.beacon, { transform: [{ scale: pulse }] }]}>
          <Ionicons name="notifications" size={38} color={colors.textOnPrimary} />
        </Animated.View>
        <Text style={styles.title}>YÊU CẦU ĐIỀU ĐỘNG MỚI</Text>
        <Text style={styles.sub}>Tự động hủy sau</Text>

        <View style={styles.ringWrap}>
          {/* Ring vơi dần theo thời gian còn lại. ProgressRing tự xử lý khác biệt
              native/web - vẽ thẳng AnimatedCircle ở đây là sập trên trình duyệt. */}
          <ProgressRing
            progress={progress}
            size={RING_SIZE}
            stroke={STROKE}
            radius={R}
            color={colors.textOnPrimary}
            grow={false}
          />
          {/* Bộ đếm nằm trong luồng layout, wrap căn giữa -> luôn giữa ring */}
          <View style={styles.ringCenter} pointerEvents="none">
            <Text style={styles.countNum}>{remaining}</Text>
            <Text style={styles.countUnit}>s</Text>
          </View>
        </View>
      </View>

      {/* ===== Card ca + 2 nút ===== */}
      <View style={styles.bottom}>
        <View style={styles.caseCard}>
          <View style={styles.caseHead}>
            <Badge label="CRITICAL" variant="danger" />
            <Text style={styles.caseCode}>{caseData.code}</Text>
          </View>
          <Text style={styles.caseAddress}>{caseData.address}</Text>

          {/* Khoảng cách / ETA có thể CHƯA có (xe chưa có fix GPS, hoặc lệnh tái điều
              động không mang theo). Dùng formatKm/formatMinutes để hiện '—' thay vì sập. */}
          <View style={styles.statRow}>
            <View style={styles.stat}>
              <Text style={styles.statValue}>{formatKm(caseData.distanceKm)}</Text>
              <Text style={styles.statLabel}>khoảng cách</Text>
            </View>
            <View style={styles.statSep} />
            <View style={styles.stat}>
              <Text style={styles.statValue}>{formatMinutes(caseData.etaMinutes)}</Text>
              <Text style={styles.statLabel}>ETA</Text>
            </View>
            {/* "Số nạn nhân" chỉ có ở dữ liệu giả lập, backend thật chưa thu thập -> ẩn hẳn */}
            {caseData.victims != null && (
              <>
                <View style={styles.statSep} />
                <View style={styles.stat}>
                  <Text style={styles.statValue}>{formatCount(caseData.victims)}</Text>
                  <Text style={styles.statLabel}>nạn nhân</Text>
                </View>
              </>
            )}
          </View>

          {/* Mô tả tình huống do người gọi nhập; không có thì bỏ luôn ô ghi chú */}
          {!!(caseData.note || caseData.detail) && (
            <View style={styles.noteBox}>
              <Text style={styles.noteText}>💡 {caseData.note || caseData.detail}</Text>
            </View>
          )}
        </View>

        <AppButton
          variant="success"
          size="lg"
          title="CHẤP NHẬN — BẮT ĐẦU CHUYẾN ĐI"
          onPress={accept}
          icon={<Ionicons name="checkmark-circle" size={20} color={colors.textOnPrimary} />}
          style={styles.acceptBtn}
        />
        <AppButton variant="secondary" size="lg" title="Từ chối (ghi nhận hệ thống)" onPress={decline} style={styles.declineBtn} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.primary },
  top: {
    flex: 1.15,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.xl,
  },
  beacon: {
    width: 72,
    height: 72,
    borderRadius: radius.full,
    backgroundColor: 'rgba(255, 255, 255, 0.15)',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: spacing.l,
  },
  title: {
    color: colors.textOnPrimary,
    fontSize: fontSize.l,
    fontWeight: fontWeight.bold,
    letterSpacing: 0.5,
    textAlign: 'center',
  },
  // Khối ring cố định kích thước -> Yoga đo wrap chuẩn, Svg absolute bên trong
  // (pattern SosHoldButton: nội dung luôn nằm giữa dù Fabric đo Svg lệch).
  ringWrap: {
    width: RING_SIZE,
    height: RING_SIZE,
    marginTop: spacing.xl,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sub: { color: 'rgba(255, 255, 255, 0.75)', fontSize: fontSize.s, marginTop: spacing.s },
  ringCenter: { flexDirection: 'row', alignItems: 'baseline' },
  countNum: { color: colors.textOnPrimary, fontSize: 46, fontWeight: fontWeight.bold, lineHeight: 50 },
  countUnit: {
    color: 'rgba(255, 255, 255, 0.85)',
    fontSize: 20,
    fontWeight: fontWeight.semibold,
    lineHeight: 24,
    marginLeft: 3,
  },

  bottom: {
    flex: 1,
    backgroundColor: colors.background,
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
    padding: spacing.l,
    // Card nhô lên trên mép đỏ như mockup
    marginTop: -spacing.xl,
    paddingTop: spacing.xl,
  },
  caseCard: {
    backgroundColor: colors.surface,
    borderRadius: radius.l,
    padding: spacing.l,
    elevation: 3,
    shadowColor: '#000',
    shadowOpacity: 0.08,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
  },
  caseHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  caseCode: { fontSize: fontSize.l, fontWeight: fontWeight.bold, color: colors.text },
  caseAddress: { fontSize: fontSize.s, color: colors.textSecondary, marginTop: spacing.s, lineHeight: 19 },
  statRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: spacing.l,
    paddingTop: spacing.m,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  stat: { flex: 1, alignItems: 'center' },
  statValue: { fontSize: fontSize.m, fontWeight: fontWeight.bold, color: colors.text },
  statLabel: { fontSize: fontSize.xs, color: colors.textMuted, marginTop: 2 },
  statSep: { width: 1, height: 26, backgroundColor: colors.border },
  noteBox: {
    backgroundColor: colors.warningBg,
    borderRadius: radius.m,
    padding: spacing.m,
    marginTop: spacing.m,
  },
  noteText: { fontSize: fontSize.s, color: colors.text, lineHeight: 19 },
  acceptBtn: { marginTop: spacing.xl },
  declineBtn: { marginTop: spacing.m },
});
