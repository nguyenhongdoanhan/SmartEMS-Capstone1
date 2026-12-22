import { useCallback, useEffect, useState } from "react";
import DispatchModal from "../../components/DispatchModal";
import MapView from "../../maps/MapView";
import { ambulances as ambApi, emergencies as emApi, hospitals as hospApi,
         stations as staApi } from "../../services/api";
import { useStore } from "../../store";
import { EMERGENCY_STATUS_LABEL, PRIORITY, STATUS_LABEL, STATUS_COLOR,
         c, chip, waitingFor } from "../../theme";

/**
 * Live GIS console - the screen the whole demo runs on.
 *
 * Realtime comes from the WebSocket (mounted in Layout); this page only does the first
 * load from REST and a slow safety refresh. Positions never go through a REST poll.
 */
const REFRESH_MS = 20000;   // safety net in case a WebSocket message was missed
const WAITING = ["CREATED", "DISPATCHING"];
const LIVE = ["CREATED", "DISPATCHING", "ASSIGNED", "IN_PROGRESS"];

export default function Dashboard() {
  const emergencies = useStore((s) => s.emergencies);
  const ambulances = useStore((s) => s.ambulances);
  const positions = useStore((s) => s.positions);
  const activity = useStore((s) => s.activity);
  const setEmergencies = useStore((s) => s.setEmergencies);
  const setAmbulances = useStore((s) => s.setAmbulances);

  const [hospitals, setHospitals] = useState([]);
  const [stations, setStations] = useState([]);
  const [dispatching, setDispatching] = useState(null);
  const [focus, setFocus] = useState(null);
  const [error, setError] = useState(null);
  const [, setTick] = useState(0);

  const reload = useCallback(async () => {
    try {
      const [em, amb] = await Promise.all([emApi.list(), ambApi.list()]);
      setEmergencies(em);
      setAmbulances(amb);
      setError(null);
    } catch (err) {
      setError(err.message);
    }
  }, [setEmergencies, setAmbulances]);

  useEffect(() => {
    reload();
    hospApi.list().then(setHospitals).catch(() => setHospitals([]));
    staApi.list().then(setStations).catch(() => setStations([]));
    const t = setInterval(reload, REFRESH_MS);
    // Re-render once a second so the "waiting for" clocks count up.
    const clock = setInterval(() => setTick((n) => n + 1), 1000);
    return () => { clearInterval(t); clearInterval(clock); };
  }, [reload]);

  const queue = emergencies.filter((e) => WAITING.includes(e.status));
  const active = emergencies.filter((e) => ["ASSIGNED", "IN_PROGRESS"].includes(e.status));
  const mapEmergencies = emergencies.filter((e) => LIVE.includes(e.status));
  const availableCount = ambulances.filter((a) => a.status === "AVAILABLE").length;

  return (
    <div style={{ display: "flex", height: "100%", overflow: "hidden" }}>
      {/* ---------------------------------------------------------- map */}
      <div style={{ flex: 1, position: "relative", minWidth: 0 }}>
        <div style={mapBadge}>
          📍 Bản đồ GIS đội xe (Đà Nẵng) · {ambulances.length} xe · {availableCount} sẵn sàng
        </div>
        <MapView
          ambulances={ambulances}
          positions={positions}
          emergencies={mapEmergencies}
          hospitals={hospitals}
          stations={stations}
          focus={focus}
          onSelectEmergency={(e) => setFocus([e.latitude, e.longitude])}
        />
      </div>

      {/* ---------------------------------------------------------- right column */}
      <div style={side}>
        {error && <div style={errBox}>{error}</div>}

        <Section title="Hàng đợi khẩn cấp"
                 badge={`${queue.length} đang chờ`}
                 badgeColor={queue.length ? c.primary : c.panelAlt}>
          {queue.length === 0 && <Empty text="Không có ca nào đang chờ điều phối" />}
          {queue.map((e) => {
            const prio = PRIORITY[e.priority] || PRIORITY[2];
            return (
              <div key={e.id} style={{ ...card, borderLeft: `4px solid ${prio.color}` }}>
                <div style={rowBetween}>
                  <span style={{ fontWeight: 700, color: prio.color, fontSize: 12 }}>
                    ● {prio.label}
                  </span>
                  <span style={{ fontSize: 12, color: c.muted }}>
                    chờ {waitingFor(e.created_at)}
                  </span>
                </div>
                <div style={{ fontWeight: 600, fontSize: 14, margin: "6px 0 3px" }}>
                  #{e.id} · {e.address || `${e.latitude?.toFixed(4)}, ${e.longitude?.toFixed(4)}`}
                </div>
                <div style={{ fontSize: 12, color: c.muted, marginBottom: 10 }}>
                  {e.description || "Không có mô tả"}
                  {e.caller_phone ? ` · ${e.caller_phone}` : ""}
                </div>
                <div style={{ display: "flex", gap: 8 }}>
                  <button onClick={() => setDispatching(e)} style={dispatchBtn}>
                    Điều phối xe →
                  </button>
                  <button onClick={() => setFocus([e.latitude, e.longitude])}
                          style={smallGhost} title="Xem trên bản đồ">🗺️</button>
                </div>
              </div>
            );
          })}
        </Section>

        <Section title="Ca đang xử lý" badge={`${active.length}`} badgeColor={c.blue}>
          {active.length === 0 && <Empty text="Chưa có ca nào đang chạy" />}
          {active.map((e) => (
            <div key={e.id} style={{ ...card, borderLeft: `4px solid ${c.blue}` }}>
              <div style={rowBetween}>
                <span style={{ fontWeight: 700, fontSize: 13 }}>#{e.id}</span>
                <span style={chip(STATUS_COLOR[e.trip_status] || c.blue)}>
                  {STATUS_LABEL[e.trip_status] || EMERGENCY_STATUS_LABEL[e.status] || e.status}
                </span>
              </div>
              <div style={{ fontSize: 12, color: c.muted, marginTop: 6 }}>
                {e.plate_number ? `${e.plate_number} · ` : ""}
                {e.address || "—"}
              </div>
              {positions[ambulanceIdFor(e, ambulances)]?.eta_minutes != null && (
                <div style={{ fontSize: 12, color: c.green, marginTop: 4 }}>
                  ETA {positions[ambulanceIdFor(e, ambulances)].eta_minutes}&apos; ·{" "}
                  {positions[ambulanceIdFor(e, ambulances)].distance_km} km
                </div>
              )}
            </div>
          ))}
        </Section>

        <Section title="Hoạt động gần đây">
          {activity.length === 0 && <Empty text="Chưa có sự kiện realtime nào" />}
          {activity.slice(0, 12).map((a, i) => (
            <div key={i} style={{ fontSize: 12, color: c.muted, padding: "5px 0",
                                  borderBottom: `1px solid ${c.bg}` }}>
              <span style={{ color: c.dim, marginRight: 8 }}>
                {new Date(a.at).toLocaleTimeString("vi-VN", { hour: "2-digit",
                                                              minute: "2-digit",
                                                              second: "2-digit" })}
              </span>
              {a.text}
            </div>
          ))}
        </Section>
      </div>

      {dispatching && (
        <DispatchModal emergency={dispatching} onClose={() => setDispatching(null)}
                       onDone={reload} />
      )}
    </div>
  );
}

/** Best-effort link from an emergency to the ambulance currently on it. */
function ambulanceIdFor(emergency, ambulances) {
  if (!emergency.plate_number) return null;
  return ambulances.find((a) => a.plate_number === emergency.plate_number)?.id ?? null;
}

function Section({ title, badge, badgeColor, children }) {
  return (
    <div style={{ borderBottom: `1px solid ${c.border}` }}>
      <div style={{ ...rowBetween, padding: "14px 16px" }}>
        <h3 style={{ margin: 0, fontSize: 14 }}>{title}</h3>
        {badge && <span style={chip(badgeColor || c.panelAlt)}>{badge}</span>}
      </div>
      <div style={{ padding: "0 16px 14px", display: "flex", flexDirection: "column",
                    gap: 10 }}>
        {children}
      </div>
    </div>
  );
}

function Empty({ text }) {
  return <div style={{ color: c.dim, fontSize: 12, padding: "4px 0" }}>{text}</div>;
}

const side = {
  width: 390, flexShrink: 0, background: c.panel, borderLeft: `1px solid ${c.border}`,
  overflowY: "auto",
};
const card = { background: c.bg, borderRadius: 8, padding: 13 };
const rowBetween = { display: "flex", justifyContent: "space-between", alignItems: "center" };
const dispatchBtn = {
  flex: 1, padding: 9, background: c.primary, color: "#fff", border: "none",
  borderRadius: 6, fontWeight: 700, cursor: "pointer", fontSize: 13,
};
const smallGhost = {
  padding: "9px 11px", background: "transparent", border: `1px solid ${c.border}`,
  borderRadius: 6, cursor: "pointer", color: c.muted,
};
const mapBadge = {
  position: "absolute", top: 14, left: 14, zIndex: 500,
  background: "rgba(30,41,59,0.92)", padding: "7px 14px", borderRadius: 8,
  fontSize: 12, border: `1px solid ${c.border}`, color: c.text,
};
const errBox = {
  margin: 14, background: "#450a0a", border: "1px solid #7f1d1d", color: "#fecaca",
  padding: "9px 12px", borderRadius: 6, fontSize: 12,
};
