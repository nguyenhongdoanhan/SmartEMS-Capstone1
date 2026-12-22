/**
 * Đường ĐI BỘ THẬT từ `from` tới `to` (OSRM) cho Polyline - KHÔNG BAO GIỜ là đường thẳng.
 *
 * Trước đây các màn tài xế vẽ `[xe, đích]` - một đoạn thẳng cắt qua nhà dân, sông, tường.
 * Hook này hỏi backend `/routing/route` và chỉ nhận kết quả khi `source === 'osrm'`. Nếu OSRM
 * không chạy (backend trả đường chim bay) thì trả `null`: màn hình không vẽ gì, thà thiếu
 * đường còn hơn vẽ một đường sai cho xe cấp cứu.
 *
 * - Hỏi ngay khi có đích mới, rồi chỉ hỏi lại khi xe chạy lệch tuyến hơn OFF_ROUTE_M, và không
 *   quá một lần mỗi REFETCH_MIN_MS (kể cả khi lần trước lỗi: tự thử lại).
 * - Trả về phần đường CÒN LẠI phía trước xe, đầu đường nối đúng vào vị trí xe.
 * - Xe đã sát đích (NEAR_DEST_M) thì không hỏi lại: OSRM "bám" điểm vào con đường gần nhất,
 *   ở cự ly vài chục mét hay cho ra đoạn vòng vèo.
 *
 * @param {{latitude:number, longitude:number}|null} from vị trí xe
 * @param {{latitude:number, longitude:number}|null} to   đích (hiện trường / bệnh viện / trạm)
 * @returns {Array<{latitude:number, longitude:number}>|null}
 */
import { useEffect, useRef, useState } from 'react';

import { routingApi } from '../services';
import { normalizeRoute } from '../store/emergency';
import { approxMeters, nearestOnRoute, pathMeters, routeAhead } from './geo';

const OFF_ROUTE_M = 80;
const NEAR_DEST_M = 120;
const REFETCH_MIN_MS = 15000;

const keyOf = (p) => (p ? `${p.latitude.toFixed(5)},${p.longitude.toFixed(5)}` : null);

/**
 * Như useRoadRoute nhưng trả thêm số liệu cho thẻ thông tin:
 *  - route:     đường còn lại để vẽ (hoặc null)
 *  - km/minutes: quãng đường và thời gian CÒN LẠI theo đường bộ thật (OSRM), co lại theo xe chạy
 *  - estimated: true khi KHÔNG có đường thật (OSRM tắt / mất mạng) - km/phút chỉ là ước lượng
 *               đường chim bay, giao diện phải báo cho người dùng biết
 */
export function useRoadRouteInfo(from, to) {
  const [route, setRoute] = useState(null);
  const [info, setInfo] = useState(null); // trả lời gần nhất của backend: {distanceM, durationS, source}
  const [failed, setFailed] = useState(false); // lần hỏi gần nhất lỗi mạng
  const destKey = useRef(null);
  const lastFetchAt = useRef(0);
  const inFlight = useRef(false);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  const fLat = from?.latitude;
  const fLng = from?.longitude;
  const tLat = to?.latitude;
  const tLng = to?.longitude;

  useEffect(() => {
    if (fLat == null || fLng == null || tLat == null || tLng == null) return;
    const origin = { latitude: fLat, longitude: fLng };
    const dest = { latitude: tLat, longitude: tLng };

    // Đích mới -> bỏ tuyến cũ ngay (không vẽ đường tới chỗ khác) và hỏi lại không chờ.
    const dk = keyOf(dest);
    if (destKey.current !== dk) {
      destKey.current = dk;
      lastFetchAt.current = 0;
      setRoute(null);
      setInfo(null);
      setFailed(false);
    }

    if (approxMeters(origin, dest) < NEAR_DEST_M && route) return;
    const needs = !route || route.length < 2 || nearestOnRoute(origin, route).meters > OFF_ROUTE_M;
    if (!needs || inFlight.current) return;
    const now = Date.now();
    if (now - lastFetchAt.current < REFETCH_MIN_MS) return;
    lastFetchAt.current = now;
    inFlight.current = true;

    routingApi
      .route(origin.latitude, origin.longitude, dest.latitude, dest.longitude)
      .then((r) => {
        if (!alive.current || destKey.current !== dk) return;
        setFailed(false);
        setInfo({
          distanceM: r?.distance_m ?? null,
          durationS: r?.duration_s ?? null,
          source: r?.source ?? null,
        });
        const pts = r?.source === 'osrm' ? normalizeRoute(r.route) : [];
        setRoute(pts.length > 1 ? pts : null);
      })
      .catch(() => {
        // mất mạng: giữ tuyến cũ (nếu có), lần sau thử lại
        if (alive.current && destKey.current === dk) setFailed(true);
      })
      .finally(() => {
        inFlight.current = false;
      });
  }, [fLat, fLng, tLat, tLng, route]);

  if (fLat == null) return { route: null, km: null, minutes: null, estimated: false };
  const here = { latitude: fLat, longitude: fLng };
  const ahead = route ? routeAhead(route, here, to) : null;

  let km = null;
  let minutes = null;
  if (route && info?.durationS != null) {
    const total = pathMeters(route);
    if (ahead && total > 0) {
      const left = pathMeters(ahead);
      km = left / 1000;
      minutes = Math.max(1, Math.round((info.durationS * (left / total)) / 60));
    } else if (to) {
      // sát đích nên không vẽ: còn lại chỉ là quãng ngắn
      km = approxMeters(here, to) / 1000;
      minutes = 1;
    }
  } else if (info?.distanceM != null && info?.durationS != null) {
    km = info.distanceM / 1000;
    minutes = Math.max(1, Math.round(info.durationS / 60));
  }

  // Có đường OSRM thì số liệu là thật. Còn lại (backend báo fallback, hoặc hỏi lỗi mà chưa từng có
  // số liệu) là ước lượng.
  const estimated = route ? false : info?.source === 'fallback' || (failed && !info);
  return { route: ahead, km, minutes, estimated };
}

/** Chỉ cần đường để vẽ Polyline. */
export function useRoadRoute(from, to) {
  return useRoadRouteInfo(from, to).route;
}