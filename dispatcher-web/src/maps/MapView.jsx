import { useEffect, useRef } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { STATUS_COLOR, STATUS_LABEL, c } from "../theme";

/**
 * GIS console map (OpenStreetMap tiles through Leaflet).
 *
 * Why Leaflet and not the Google Maps JS API: the Google JS API requires a project with
 * billing enabled even inside the free tier. For an academic prototype that would put a
 * credit card between the team and their own demo. OSM tiles need no key. The mobile app
 * still uses Google Maps natively through react-native-maps.
 *
 * Markers are created once and then MOVED imperatively on every GPS ping. Re-rendering
 * React for one ambulance position per second would be wasted work and would show up in
 * the end-to-end latency the project is measured on.
 */
const DA_NANG = [16.0544, 108.2022];

function ambulanceIcon(status) {
  const color = STATUS_COLOR[status] || c.dim;
  return L.divIcon({
    className: "",
    html: `<div style="width:26px;height:26px;border-radius:50%;background:${color};
             border:2px solid #0f172a;box-shadow:0 0 0 2px ${color}55;display:flex;
             align-items:center;justify-content:center;font-size:13px;">🚑</div>`,
    iconSize: [26, 26],
    iconAnchor: [13, 13],
  });
}

function emergencyIcon(priority) {
  const color = priority === 1 ? c.primary : priority === 2 ? c.amber : c.blue;
  return L.divIcon({
    className: "",
    html: `<div style="width:30px;height:30px;border-radius:50% 50% 50% 0;
             transform:rotate(-45deg);background:${color};border:2px solid #0f172a;
             display:flex;align-items:center;justify-content:center;">
             <span style="transform:rotate(45deg);font-size:14px;">🚨</span></div>`,
    iconSize: [30, 30],
    iconAnchor: [15, 28],
  });
}

function placeIcon(emoji, color) {
  return L.divIcon({
    className: "",
    html: `<div style="width:22px;height:22px;border-radius:4px;background:${color};
             border:1px solid #0f172a;display:flex;align-items:center;justify-content:center;
             font-size:12px;">${emoji}</div>`,
    iconSize: [22, 22],
    iconAnchor: [11, 11],
  });
}

export default function MapView({
  ambulances = [],
  positions = {},
  emergencies = [],
  hospitals = [],
  stations = [],
  route = null,
  focus = null,
  onSelectEmergency,
  height = "100%",
}) {
  const divRef = useRef(null);
  const mapRef = useRef(null);
  const layers = useRef({ amb: new Map(), em: new Map(), place: [], route: null });

  // --- create the map once
  useEffect(() => {
    if (mapRef.current || !divRef.current) return undefined;
    const map = L.map(divRef.current, { zoomControl: true, attributionControl: true })
      .setView(DA_NANG, 13);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution: "&copy; OpenStreetMap",
    }).addTo(map);
    mapRef.current = map;
    // The container starts hidden inside a flex layout often enough that Leaflet
    // measures 0x0; one invalidateSize after layout settles fixes the grey map.
    setTimeout(() => map.invalidateSize(), 150);
    return () => {
      map.remove();
      mapRef.current = null;
      layers.current = { amb: new Map(), em: new Map(), place: [], route: null };
    };
  }, []);

  // --- ambulances: create or move
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const seen = new Set();
    ambulances.forEach((a) => {
      const live = positions[a.id];
      const lat = live?.latitude ?? a.latitude;
      const lng = live?.longitude ?? a.longitude;
      if (lat == null || lng == null) return;
      seen.add(a.id);
      const label =
        `<b>${a.plate_number}</b><br/>${STATUS_LABEL[a.status] || a.status}` +
        (a.driver_name ? `<br/>Tài xế: ${a.driver_name}` : "") +
        (live?.speed != null ? `<br/>${Math.round(live.speed)} km/h` : "") +
        (live?.eta_minutes != null ? `<br/>ETA ${live.eta_minutes}'` : "");
      const existing = layers.current.amb.get(a.id);
      if (existing) {
        existing.setLatLng([lat, lng]);
        existing.setIcon(ambulanceIcon(a.status));
        existing.setPopupContent(label);
      } else {
        const marker = L.marker([lat, lng], { icon: ambulanceIcon(a.status) })
          .addTo(map).bindPopup(label).bindTooltip(a.plate_number, { permanent: false });
        layers.current.amb.set(a.id, marker);
      }
    });
    layers.current.amb.forEach((marker, id) => {
      if (!seen.has(id)) {
        map.removeLayer(marker);
        layers.current.amb.delete(id);
      }
    });
  }, [ambulances, positions]);

  // --- emergencies
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const seen = new Set();
    emergencies.forEach((e) => {
      if (e.latitude == null || e.longitude == null) return;
      if (e.status === "COMPLETED" || e.status === "CANCELLED") return;
      seen.add(e.id);
      const label = `<b>Ca #${e.id}</b><br/>${e.address || "Không có địa chỉ"}` +
        `<br/>${e.description || ""}<br/>Ưu tiên ${e.priority}`;
      const existing = layers.current.em.get(e.id);
      if (existing) {
        existing.setLatLng([e.latitude, e.longitude]);
        existing.setPopupContent(label);
      } else {
        const marker = L.marker([e.latitude, e.longitude], { icon: emergencyIcon(e.priority) })
          .addTo(map).bindPopup(label);
        if (onSelectEmergency) marker.on("click", () => onSelectEmergency(e));
        layers.current.em.set(e.id, marker);
      }
    });
    layers.current.em.forEach((marker, id) => {
      if (!seen.has(id)) {
        map.removeLayer(marker);
        layers.current.em.delete(id);
      }
    });
  }, [emergencies, onSelectEmergency]);

  // --- hospitals + stations (static reference points)
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    layers.current.place.forEach((m) => map.removeLayer(m));
    layers.current.place = [];
    hospitals.forEach((h) => {
      if (h.latitude == null) return;
      layers.current.place.push(
        L.marker([h.latitude, h.longitude], { icon: placeIcon("🏥", "#a855f7") })
          .addTo(map).bindPopup(`<b>${h.name}</b><br/>${h.address || ""}`));
    });
    stations.forEach((s) => {
      if (s.latitude == null) return;
      layers.current.place.push(
        L.marker([s.latitude, s.longitude], { icon: placeIcon("📍", "#0ea5e9") })
          .addTo(map).bindPopup(`<b>${s.name}</b><br/>${s.address || ""}`));
    });
  }, [hospitals, stations]);

  // --- route polyline
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (layers.current.route) {
      map.removeLayer(layers.current.route);
      layers.current.route = null;
    }
    if (route && route.length > 1) {
      layers.current.route = L.polyline(route, { color: c.primary, weight: 4, opacity: 0.8 })
        .addTo(map);
      map.fitBounds(layers.current.route.getBounds(), { padding: [40, 40] });
    }
  }, [route]);

  // --- pan to a selection
  useEffect(() => {
    if (mapRef.current && focus && focus.length === 2) {
      mapRef.current.setView(focus, 15, { animate: true });
    }
  }, [focus]);

  return (
    <div style={{ position: "relative", height, width: "100%" }}>
      <div ref={divRef} style={{ height: "100%", width: "100%", background: "#111827" }} />
      <div style={legend}>
        <b style={{ color: c.text }}>Chú giải</b>
        {[["AVAILABLE", "Sẵn sàng"], ["DISPATCHED", "Đã điều động"],
          ["EN_ROUTE", "Đang tới"], ["ON_SCENE", "Tại hiện trường"],
          ["TRANSPORTING", "Đang chuyển BN"], ["RETURNING", "Đang về trạm"]].map(([k, v]) => (
          <div key={k} style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <span style={{ width: 10, height: 10, borderRadius: "50%",
                           background: STATUS_COLOR[k] }} />
            {v}
          </div>
        ))}
      </div>
    </div>
  );
}

const legend = {
  position: "absolute", bottom: 14, left: 14, zIndex: 500,
  background: "rgba(30,41,59,0.92)", border: `1px solid ${c.border}`, borderRadius: 8,
  padding: "10px 12px", fontSize: 11, color: c.muted, display: "flex",
  flexDirection: "column", gap: 5, pointerEvents: "none",
};
