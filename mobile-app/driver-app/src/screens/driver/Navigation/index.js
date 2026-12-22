/**
 * D-03 Dẫn đường tới hiện trường (full màn, không tab) - đúng mockup:
 * - Map: pin đỏ hiện trường + vòng xanh xe cứu thương tại vị trí GPS THẬT
 *   (store driverShift 3s/lần) - camera tự fit cả 2 pin mỗi lần có bản tin.
 * - Card nổi trên map: chỉ dẫn rẽ THẬT từ OSRM (backend /routing/route, hỏi lại mỗi
 *   ROUTE_REFRESH_M mét; OSRM chết thì card tự ẩn, không hiện chỉ dẫn bịa)
 *   + nút "Mở Google Maps": Android dùng scheme google.navigation:q=... (bật
 *   dẫn đường luôn), iOS dùng universal link https://www.google.com/maps/dir
 *   (scheme riêng bị Expo Go chặn do không khai báo LSApplicationQueriesSchemes;
 *   universal link mở app Google Maps nếu đã cài, không thì mở web) - không tự
 *   build nav engine (gap D10).
 * - Bottom sheet: badge cam "ĐANG ĐẾN HIỆN TRƯỜNG" + mã EMG + ETA sống
 *   (quãng đường CÒN LẠI theo đường bộ thật từ OSRM; chỉ khi OSRM tắt mới rơi về ước lượng
 *   đường chim bay, giả định 30 km/h, và giao diện báo là ước lượng) + địa điểm + nút đỏ
 *   "ĐÃ ĐẾN HIỆN TRƯỜNG" -> FSM ARRIVED_ON_SCENE -> D-04.
 * - Vào màn là markEnRoute (DRIVER_ACCEPTED -> DRIVER_EN_ROUTE).
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Ionicons } from '@expo/vector-icons';
import { StatusBar } from 'expo-status-bar';
import { Alert, Linking, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { Marker, Polyline } from 'react-native-maps';
import AppMap from '../../../components/AppMap';

import { SafeAreaView } from 'react-native-safe-area-context';

import { etaMinutes, haversineKm } from '../../../utils/geo';
import { useRoadRouteInfo } from '../../../utils/useRoadRoute';
import { routingApi } from '../../../services';
import { useDriverShiftStore } from '../../../store/driverShift';
import { colors, fontSize, fontWeight, radius, spacing } from '../../../theme';

/** Đi thêm bấy nhiêu mét thì hỏi lại tuyến, để bước đầu luôn là lệnh rẽ kế tiếp. */
const ROUTE_REFRESH_M = 150;

export default function DriverNavigationScreen({ navigation }) {
  const { caseData, lastPosition, markEnRoute, arrivedOnScene } = useDriverShiftStore();
  // Biển số thật của xe được gán (null trước khi loadVehicle xong).
  const vehicle = useDriverShiftStore((s) => s.vehicle);
  const mapRef = useRef(null);
  const [steps, setSteps] = useState([]);
  const routedFrom = useRef(null);

  // Vào màn = tài xế đã lên đường tới hiện trường.
  useEffect(() => {
    markEnRoute();
  }, []);

  /**
   * Chỉ dẫn rẽ THẬT: hỏi backend tuyến từ vị trí GPS hiện tại tới hiện trường, nên
   * `steps[0]` luôn là lệnh kế tiếp tài xế phải làm.
   *
   * Chỉ hỏi lại khi xe đã đi thêm ROUTE_REFRESH_M, không hỏi mỗi bản tin GPS (3s/lần)
   * - vừa đỡ tải backend vừa tránh chữ trên card nhảy liên tục lúc đang lái.
   * OSRM chết thì backend trả steps rỗng -> card tự ẩn, KHÔNG hiện chỉ dẫn bịa.
   */
  useEffect(() => {
    if (!caseData?.coords || !lastPosition) return undefined;
    const prev = routedFrom.current;
    if (prev && haversineKm(prev, lastPosition) * 1000 < ROUTE_REFRESH_M) return undefined;
    routedFrom.current = lastPosition;

    let cancelled = false;
    routingApi
      .route(lastPosition.latitude, lastPosition.longitude,
             caseData.coords.latitude, caseData.coords.longitude)
      .then((r) => {
        if (!cancelled) setSteps(Array.isArray(r?.steps) ? r.steps : []);
      })
      .catch(() => {
        if (!cancelled) setSteps([]); // mất mạng -> ẩn card, không chặn việc lái
      });
    return () => {
      cancelled = true;
    };
  }, [lastPosition?.latitude, lastPosition?.longitude,
      caseData?.coords?.latitude, caseData?.coords?.longitude]);

  // Camera fit cả tài xế + hiện trường mỗi khi có bản tin GPS mới (pattern C-04).
  useEffect(() => {
    if (!caseData?.coords || !lastPosition || !mapRef.current) return;
    if (
      lastPosition.latitude === caseData.coords.latitude &&
      lastPosition.longitude === caseData.coords.longitude
    ) {
      return;
    }
    mapRef.current.fitToCoordinates([lastPosition, caseData.coords], {
      edgePadding: { top: 150, right: 50, bottom: 400, left: 50 },
      animated: true,
    });
  }, [lastPosition?.latitude, lastPosition?.longitude, caseData?.code]);

  // Vùng nhìn ban đầu: phủ cả 2 điểm nếu đã có GPS, không thì quanh hiện trường.
  const initialRegion = useMemo(() => {
    // Thiếu toạ độ hiện trường thì KHÔNG dựng vùng nhìn: trả null để rơi xuống màn
    // trống bên dưới. Trước đây chỗ này chỉ kiểm tra caseData, nên ca không có coords
    // làm phép tính mid đọc .latitude của null ngay trong render và app văng ra ngoài.
    if (!caseData?.coords) return null;
    if (!lastPosition) {
      return { ...caseData.coords, latitudeDelta: 0.02, longitudeDelta: 0.02 };
    }
    const mid = {
      latitude: (lastPosition.latitude + caseData.coords.latitude) / 2,
      longitude: (lastPosition.longitude + caseData.coords.longitude) / 2,
    };
    const dLat = Math.abs(lastPosition.latitude - caseData.coords.latitude);
    const dLng = Math.abs(lastPosition.longitude - caseData.coords.longitude);
    return {
      ...mid,
      latitudeDelta: Math.max(dLat * 2.4, 0.012),
      longitudeDelta: Math.max(dLng * 2.4, 0.012),
    };
  }, [caseData?.code, !!lastPosition]);

  // Đường BỘ thật tới hiện trường (OSRM). Gọi trước mọi `return` sớm để thứ tự hook không đổi.
  const { route: road, km: roadKm, minutes: roadMin, estimated } = useRoadRouteInfo(
    lastPosition || null,
    caseData?.coords,
  );

  if (!caseData || !initialRegion) {
    return (
      <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
        <View style={styles.center}>
          <Text style={styles.emptyTitle}>Không có ca đang chạy</Text>
          <Text style={styles.emptySub}>Chấp nhận một yêu cầu điều động để bắt đầu dẫn đường.</Text>
          <Pressable style={styles.homeBtn} onPress={() => navigation.goBack()}>
            <Text style={styles.homeBtnText}>Quay lại</Text>
          </Pressable>
        </View>
      </SafeAreaView>
    );
  }

  // ETA sống theo ĐƯỜNG BỘ thật còn lại (OSRM). Chưa có thì mới dùng đường chim bay (~30 km/h)
  // và đánh dấu "ước lượng" để tài xế biết số này không đáng tin bằng.
  const straightKm = lastPosition ? haversineKm(lastPosition, caseData.coords) : caseData.distanceKm;
  const liveKm = roadKm ?? straightKm;
  const liveEta = roadMin ?? etaMinutes(straightKm ?? caseData.distanceKm);
  const isEstimate = roadKm == null;

  const openGoogleMaps = () => {
    const { latitude, longitude } = caseData.coords;
    // Android: scheme google.navigation bật chế độ dẫn đường ngay trong app.
    // iOS: scheme google.navigation/comgooglemaps không tồn tại hoặc bị Expo Go
    // chặn (app Expo Go không khai báo LSApplicationQueriesSchemes) -> dùng
    // universal link Maps URLs chính thức của Google, mở được cả trong Expo Go.
    const url =
      Platform.OS === 'ios'
        ? `https://www.google.com/maps/dir/?api=1&destination=${latitude},${longitude}&travelmode=driving`
        : `google.navigation:q=${latitude},${longitude}&mode=d`;
    Linking.openURL(url).catch(() =>
      Alert.alert('Không mở được Google Maps', 'Thiết bị chưa cài Google Maps hoặc đã từ chối mở ứng dụng.'),
    );
  };

  const arrive = () => {
    arrivedOnScene(); // DRIVER_EN_ROUTE -> ARRIVED_ON_SCENE
    navigation.replace('OnScene'); // sang D-04 triage (đánh giá nhanh bệnh nhân)
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
      <StatusBar style="dark" />
      <View style={styles.flex}>
        <AppMap ref={mapRef} style={styles.map} initialRegion={initialRegion} accessibilityLabel="Bản đồ dẫn đường tới hiện trường">
          {/* Đường bộ thật từ xe tới hiện trường. Chưa có (OSRM tắt) thì không vẽ gì. */}
          {road && <Polyline coordinates={road} strokeColor={colors.mapRoute} strokeWidth={5} />}

          {/* Pin đỏ: hiện trường sự cố */}
          <Marker
            coordinate={caseData.coords}
            pinColor={colors.primary}
            title="Hiện trường"
            description={caseData.address}
          />

          {/* Xe cứu thương tại vị trí GPS thật (vòng xanh - pattern C-04) */}
          {lastPosition && (
            <Marker
              coordinate={lastPosition}
              title={vehicle?.plate ? `Xe của bạn · ${vehicle.plate}` : 'Xe của bạn'}
              description="GPS cập nhật 3 giây/lần"
            >
              <View style={styles.carPin}>
                <Ionicons name="medical" size={20} color={colors.textOnPrimary} />
              </View>
            </Marker>
          )}
        </AppMap>

        {/* Card nổi trên: chỉ dẫn rút gọn + mở Google Maps */}
        <View style={styles.turnCard}>
          {steps.length > 0 && (
            <View style={styles.turnRow}>
              <View style={styles.turnIcon}>
                <Ionicons name="navigate" size={22} color={colors.blue} />
              </View>
              <Text style={styles.turnText} numberOfLines={2}>
                {steps[0].text}
              </Text>
            </View>
          )}
          <Pressable
            style={({ pressed }) => [styles.gmapsBtn, pressed && { opacity: 0.8 }]}
            onPress={openGoogleMaps}
          >
            <Ionicons name="map" size={18} color={colors.text} />
            <Text style={styles.gmapsText}>Mở Google Maps</Text>
          </Pressable>
        </View>

        {/* Bottom sheet thông tin chuyến (mockup D-03) */}
        <View style={styles.sheet}>
          <View style={styles.sheetBadge}>
            <Text style={styles.sheetBadgeText}>● ĐANG ĐẾN HIỆN TRƯỜNG</Text>
          </View>

          <View style={styles.infoRow}>
            <View style={styles.infoLeft}>
              <Text style={styles.ambTitle}>{caseData.code}</Text>
              <Text style={styles.infoSub}>
                {liveKm != null ? `${liveKm.toFixed(1)} km` : '— km'}
                {isEstimate && lastPosition ? ' (ước lượng)' : ''} · {caseData.shortAddress}
              </Text>
              {estimated && roadKm == null ? (
                <Text style={styles.estimateWarn}>⚠ Chưa có đường bộ thật, thời gian chỉ là ước lượng.</Text>
              ) : null}
            </View>
            <View style={styles.etaBox}>
              <Text style={styles.etaNum}>{liveEta}</Text>
              <Text style={styles.etaLabel}>phút</Text>
            </View>
          </View>

          <Pressable
            style={({ pressed }) => [styles.arriveBtn, pressed && { opacity: 0.85 }]}
            onPress={arrive}
          >
            <Ionicons name="location" size={20} color={colors.textOnPrimary} />
            <Text style={styles.arriveText}>ĐÃ ĐẾN HIỆN TRƯỜNG</Text>
          </Pressable>
        </View>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  estimateWarn: { fontSize: 12, color: '#92400E', marginTop: 4 },
  safe: { flex: 1, backgroundColor: colors.background },
  flex: { flex: 1 },
  map: { flex: 1 },

  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.xl },
  emptyTitle: { fontSize: fontSize.l, fontWeight: fontWeight.semibold, color: colors.text, textAlign: 'center' },
  emptySub: { fontSize: fontSize.s, color: colors.textSecondary, textAlign: 'center', marginTop: spacing.s, marginBottom: spacing.xl, lineHeight: 20 },
  homeBtn: { backgroundColor: colors.primary, borderRadius: radius.m, paddingVertical: spacing.m, paddingHorizontal: spacing.xl },
  homeBtnText: { color: colors.textOnPrimary, fontWeight: fontWeight.semibold },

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

  turnCard: {
    position: 'absolute',
    top: spacing.l,
    left: spacing.l,
    right: spacing.l,
    backgroundColor: colors.surface,
    borderRadius: radius.l,
    padding: spacing.m,
    elevation: 6,
    shadowColor: '#000',
    shadowOpacity: 0.14,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 3 },
  },
  turnRow: { flexDirection: 'row', alignItems: 'center' },
  turnIcon: {
    width: 44,
    height: 44,
    borderRadius: radius.m,
    backgroundColor: colors.blueBg,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: spacing.m,
  },
  turnText: { flex: 1, fontSize: fontSize.m, fontWeight: fontWeight.semibold, color: colors.text, lineHeight: 20 },
  gmapsBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.s,
    backgroundColor: colors.bgSubtle,
    borderRadius: radius.m,
    paddingVertical: spacing.s + 2,
    marginTop: spacing.m,
  },
  gmapsText: { fontSize: fontSize.s, fontWeight: fontWeight.semibold, color: colors.text },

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
  sheetBadge: {
    alignSelf: 'flex-start',
    backgroundColor: colors.warningBg,
    borderRadius: radius.full,
    paddingHorizontal: spacing.m,
    paddingVertical: spacing.xs + 2,
    marginBottom: spacing.m,
  },
  sheetBadgeText: { fontSize: fontSize.xs, fontWeight: fontWeight.bold, color: '#B45309', letterSpacing: 0.3 },

  infoRow: { flexDirection: 'row', alignItems: 'center' },
  infoLeft: { flex: 1, marginRight: spacing.m },
  ambTitle: { fontSize: fontSize.l, fontWeight: fontWeight.bold, color: colors.text },
  infoSub: { fontSize: fontSize.s, color: colors.textSecondary, marginTop: 2 },
  etaBox: { alignItems: 'center' },
  etaNum: { fontSize: 34, fontWeight: fontWeight.bold, color: colors.warning, lineHeight: 38 },
  etaLabel: { fontSize: fontSize.xs, color: colors.textSecondary },

  arriveBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.s,
    backgroundColor: colors.primary,
    borderRadius: radius.m,
    minHeight: 54,
    marginTop: spacing.l,
  },
  arriveText: { color: colors.textOnPrimary, fontSize: fontSize.m, fontWeight: fontWeight.bold, letterSpacing: 0.3 },
});
