/**
 * Vòng tròn tiến độ (SVG) chạy theo một Animated.Value 0 -> 1.
 *
 * Vì sao tách riêng: `Animated.createAnimatedComponent(Circle)` của react-native-svg
 * **sập trên web**. Bản web (`lib/module/web/WebShape.js`) không hiểu node Animated
 * truyền vào `strokeDashoffset`, nên ném:
 *
 *     TypeError: Cannot read properties of undefined (reading 'tag')
 *
 * làm trắng cả màn hình. Trên điện thoại thì vẫn chạy, nên lỗi chỉ lộ khi mở app bằng
 * trình duyệt. Xem tong_hop.md §6.0g.
 *
 * Cách xử lý:
 *   - native: giữ nguyên AnimatedCircle -> mượt như cũ, không đổi hành vi;
 *   - web:    nghe Animated.Value rồi vẽ `strokeDashoffset` bằng SỐ THƯỜNG.
 *
 * Việc re-render chỉ xảy ra trong component bé này, không đụng tới màn hình cha.
 */
import React, { useEffect, useState } from 'react';
import { Animated, Platform, StyleSheet, View } from 'react-native';
import Svg, { Circle } from 'react-native-svg';

const AnimatedCircle = Animated.createAnimatedComponent(Circle);

export default function ProgressRing({
  progress,            // Animated.Value chạy 0 -> 1
  size,
  stroke = 6,
  radius,              // mặc định: vừa khít trong `size`
  color,
  trackColor = 'rgba(255, 255, 255, 0.25)',
  /** true = tiến độ ĐẦY dần (0 -> vòng kín); false = vơi dần (vòng kín -> 0) */
  grow = true,
}) {
  const r = radius ?? (size - stroke) / 2 - 4;
  const circumference = 2 * Math.PI * r;

  // Chỉ dùng trên web; trên native state này không bao giờ đổi nên không re-render.
  const [webValue, setWebValue] = useState(0);
  useEffect(() => {
    if (Platform.OS !== 'web' || !progress) return undefined;
    setWebValue(progress.__getValue ? progress.__getValue() : 0);
    const id = progress.addListener(({ value }) => setWebValue(value));
    return () => progress.removeListener(id);
  }, [progress]);

  const offsetFor = (v) => (grow ? circumference * (1 - v) : circumference * v);

  const common = {
    cx: size / 2,
    cy: size / 2,
    r,
    stroke: color,
    strokeWidth: stroke,
    strokeLinecap: 'round',
    fill: 'none',
    strokeDasharray: `${circumference} ${circumference}`,
    transform: `rotate(-90 ${size / 2} ${size / 2})`,
  };

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      <Svg width={size} height={size}>
        <Circle cx={size / 2} cy={size / 2} r={r} stroke={trackColor} strokeWidth={stroke} fill="none" />
        {Platform.OS === 'web' ? (
          <Circle {...common} strokeDashoffset={offsetFor(webValue)} />
        ) : (
          <AnimatedCircle
            {...common}
            strokeDashoffset={progress.interpolate({
              inputRange: [0, 1],
              outputRange: grow ? [circumference, 0] : [0, circumference],
            })}
          />
        )}
      </Svg>
    </View>
  );
}
