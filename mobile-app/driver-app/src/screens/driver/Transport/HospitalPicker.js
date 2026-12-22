/**
 * D-05 "Đổi bệnh viện": danh sách bệnh viện xếp theo thời gian tới NHANH NHẤT theo đường bộ thật
 * (backend: GET /hospitals?near=...&rank=eta, OSRM `table` tính cho mọi bệnh viện).
 *
 * Tài xế dùng khi bệnh viện mặc định không phù hợp (hết giường, bệnh nhân/gia đình yêu cầu nơi
 * khác, đường bị chặn...). Chọn xong ca đổi đích ngay, bản đồ vẽ lại tuyến mới.
 */
import { Ionicons } from '@expo/vector-icons';
import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { hospitalsApi } from '../../../services';
import { colors, fontSize, fontWeight, radius, spacing } from '../../../theme';
import { formatKm, formatMinutes } from '../../../utils/format';

export default function HospitalPicker({ visible, from, currentId, onPick, onClose }) {
  const [list, setList] = useState(null); // null = đang tải
  const [error, setError] = useState(false);

  const load = useCallback(async () => {
    if (!from) return;
    setList(null);
    setError(false);
    try {
      const rows = await hospitalsApi.nearby(from.latitude, from.longitude, { rank: 'eta' });
      setList((Array.isArray(rows) ? rows : []).filter((h) => h.latitude != null && h.longitude != null));
    } catch (e) {
      setError(true);
    }
  }, [from?.latitude, from?.longitude]);

  useEffect(() => {
    if (visible) load();
  }, [visible, load]);

  const estimated = list?.some((h) => h.eta_source && h.eta_source !== 'osrm');

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose} accessibilityLabel="Đóng danh sách bệnh viện" />
      <View style={styles.sheet}>
        <View style={styles.header}>
          <Text style={styles.title}>Chọn bệnh viện đích</Text>
          <Pressable onPress={onClose} hitSlop={12} accessibilityRole="button" accessibilityLabel="Đóng">
            <Ionicons name="close" size={24} color={colors.text} />
          </Pressable>
        </View>
        <Text style={styles.sub}>Xếp theo thời gian đi đường bộ từ vị trí xe, nhanh nhất ở trên cùng.</Text>

        {estimated ? (
          <View style={styles.warn}>
            <Text style={styles.warnText}>
              ⚠ Chưa có dữ liệu đường bộ thật, thời gian chỉ là ước lượng theo đường chim bay.
            </Text>
          </View>
        ) : null}

        {list === null && !error ? (
          <View style={styles.center}><ActivityIndicator color={colors.blue} /></View>
        ) : error ? (
          <View style={styles.center}>
            <Text style={styles.empty}>Không tải được danh sách bệnh viện.</Text>
            <Pressable onPress={load} style={styles.retry} accessibilityRole="button">
              <Text style={styles.retryText}>Thử lại</Text>
            </Pressable>
          </View>
        ) : list.length === 0 ? (
          <View style={styles.center}><Text style={styles.empty}>Chưa có bệnh viện nào.</Text></View>
        ) : (
          <ScrollView style={styles.list}>
            {list.map((h, i) => {
              const current = h.id === currentId;
              const km = h.road_distance_km ?? h.distance_km;
              return (
                <Pressable
                  key={h.id}
                  onPress={() => onPick(h)}
                  style={[styles.row, current && styles.rowCurrent]}
                  accessibilityRole="button"
                  accessibilityLabel={`${h.name}, ${formatMinutes(h.eta_minutes)}, ${formatKm(km)}`}
                >
                  <View style={styles.rowLeft}>
                    <Text style={styles.name} numberOfLines={2}>{h.name}</Text>
                    <Text style={styles.meta}>
                      {formatKm(km)}
                      {h.eta_source && h.eta_source !== 'osrm' ? ' · ước lượng' : ''}
                    </Text>
                  </View>
                  <View style={styles.rowRight}>
                    <Text style={styles.eta}>{formatMinutes(h.eta_minutes)}</Text>
                    {current ? (
                      <Text style={styles.tag}>Đang chọn</Text>
                    ) : i === 0 ? (
                      <Text style={styles.tagBest}>Nhanh nhất</Text>
                    ) : null}
                  </View>
                </Pressable>
              );
            })}
          </ScrollView>
        )}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)' },
  sheet: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.l,
    paddingBottom: spacing.xl,
    maxHeight: '70%',
  },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  title: { fontSize: fontSize.l, fontWeight: fontWeight.bold, color: colors.text },
  sub: { fontSize: fontSize.s, color: colors.textSecondary, marginTop: 4, marginBottom: spacing.m },
  warn: {
    backgroundColor: colors.warningBg,
    borderRadius: radius.m,
    padding: spacing.m,
    marginBottom: spacing.m,
  },
  warnText: { fontSize: fontSize.s, color: '#92400E' },
  center: { alignItems: 'center', paddingVertical: spacing.xl },
  empty: { fontSize: fontSize.m, color: colors.textSecondary },
  retry: {
    marginTop: spacing.m,
    paddingHorizontal: spacing.l,
    paddingVertical: spacing.s,
    borderRadius: radius.full,
    backgroundColor: colors.blueBg,
  },
  retryText: { color: '#1E40AF', fontWeight: fontWeight.bold },
  list: { flexGrow: 0 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: spacing.m,
    paddingHorizontal: spacing.m,
    borderRadius: radius.m,
    borderWidth: 1,
    borderColor: colors.border,
    marginBottom: spacing.s,
  },
  rowCurrent: { borderColor: colors.blue, backgroundColor: colors.blueBg },
  rowLeft: { flex: 1, marginRight: spacing.m },
  rowRight: { alignItems: 'flex-end' },
  name: { fontSize: fontSize.m, fontWeight: fontWeight.semibold, color: colors.text },
  meta: { fontSize: fontSize.s, color: colors.textSecondary, marginTop: 2 },
  eta: { fontSize: fontSize.l, fontWeight: fontWeight.bold, color: colors.text },
  tag: { fontSize: fontSize.xs, fontWeight: fontWeight.bold, color: '#1E40AF', marginTop: 2 },
  tagBest: { fontSize: fontSize.xs, fontWeight: fontWeight.bold, color: colors.successStrong, marginTop: 2 },
});
