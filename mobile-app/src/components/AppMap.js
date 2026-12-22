/**
 * Bản đồ dùng chung cho mọi màn — che đi khác biệt giữa điện thoại và trình duyệt.
 *
 * Vì sao cần: `react-native-maps` KHÔNG hỗ trợ web. Trên web:
 *   - `MapView` biến thành `UnimplementedView` của react-native-web → một ô trống;
 *   - `Marker` / `Polyline` / `Circle` thành component trả về `null`;
 *   - và nguy hiểm nhất: `mapRef.current` KHÔNG có `fitToCoordinates`, nên dòng
 *     `mapRef.current.fitToCoordinates(...)` trong useEffect ném TypeError →
 *     **trắng cả màn hình**, không chỉ mất bản đồ.
 *
 * Năm màn dính lỗi này: C-04 Tracking, D-03 Navigation, D-05 Transport,
 * D-07 Returning và tab Bản đồ của tài xế. Xem tong_hop.md §6.0i.
 *
 * Cách xử lý:
 *   - native: trả thẳng `MapView` như cũ, không đổi hành vi;
 *   - web:    vẽ ô thay thế có chú thích, và trả về một ref giả với các phương thức
 *             rỗng để code điều khiển bản đồ ở màn cha chạy mà không cần sửa gì.
 */
import React, { forwardRef, useImperativeHandle } from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';
import MapView from 'react-native-maps';

import { colors, fontSize, fontWeight, spacing } from '../theme';

/** Các phương thức màn hình hay gọi trên ref của bản đồ; trên web cho chạy rỗng. */
const NOOP_MAP_METHODS = {
  fitToCoordinates: () => {},
  fitToElements: () => {},
  fitToSuppliedMarkers: () => {},
  animateToRegion: () => {},
  animateCamera: () => {},
  setCamera: () => {},
  getCamera: async () => null,
  getMapBoundaries: async () => null,
};

const AppMap = forwardRef(function AppMap(
  { style, children, webNotice = 'Bản đồ hiển thị trên điện thoại', ...props },
  ref,
) {
  // Hook phải gọi vô điều kiện; trên native giá trị này bị MapView ghi đè bên dưới.
  useImperativeHandle(ref, () => NOOP_MAP_METHODS, []);

  if (Platform.OS !== 'web') {
    return (
      <MapView ref={ref} style={style} {...props}>
        {children}
      </MapView>
    );
  }

  return (
    <View style={[styles.webBox, style]} pointerEvents="none">
      <Text style={styles.webIcon}>🗺️</Text>
      <Text style={styles.webText}>{webNotice}</Text>
      <Text style={styles.webHint}>Mọi chức năng khác vẫn dùng được ở đây</Text>
    </View>
  );
});

const styles = StyleSheet.create({
  webBox: {
    backgroundColor: colors.bgSubtle,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.l,
  },
  webIcon: { fontSize: 34, marginBottom: spacing.s },
  webText: {
    color: colors.textSecondary,
    fontSize: fontSize.s,
    fontWeight: fontWeight.semibold,
    textAlign: 'center',
  },
  webHint: {
    color: colors.textMuted,
    fontSize: fontSize.xs,
    textAlign: 'center',
    marginTop: spacing.xs,
  },
});

export default AppMap;
