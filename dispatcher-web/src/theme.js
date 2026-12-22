/** One source of truth for the console's dark palette, so pages stop re-declaring hexes. */
export const c = {
  bg: "#0f172a",
  panel: "#1e293b",
  panelAlt: "#334155",
  border: "#334155",
  text: "#f8fafc",
  muted: "#94a3b8",
  dim: "#64748b",
  primary: "#dc2626",
  primaryDim: "#7f1d1d",
  green: "#22c55e",
  amber: "#f59e0b",
  blue: "#3b82f6",
  purple: "#a855f7",
};

/** Colour per trip/ambulance status - used by the map markers and every status chip. */
export const STATUS_COLOR = {
  AVAILABLE: c.green,
  OFFLINE: c.dim,
  DISPATCHED: c.amber,
  EN_ROUTE: c.amber,
  ON_SCENE: c.primary,
  TRANSPORTING: c.blue,
  AT_HOSPITAL: c.purple,
  RETURNING: "#14b8a6",
};

export const STATUS_LABEL = {
  AVAILABLE: "Sẵn sàng",
  OFFLINE: "Ngoài ca",
  DISPATCHED: "Đã điều động",
  EN_ROUTE: "Đang tới hiện trường",
  ON_SCENE: "Tại hiện trường",
  TRANSPORTING: "Đang chuyển bệnh nhân",
  AT_HOSPITAL: "Tại bệnh viện",
  RETURNING: "Đang về trạm",
};

export const EMERGENCY_STATUS_LABEL = {
  CREATED: "Chờ điều phối",
  DISPATCHING: "Đang ghép xe",
  ASSIGNED: "Đã phân xe",
  IN_PROGRESS: "Đang xử lý",
  COMPLETED: "Hoàn tất",
  CANCELLED: "Đã huỷ",
};

export const PRIORITY = {
  1: { label: "CRITICAL", color: c.primary },
  2: { label: "URGENT", color: c.amber },
  3: { label: "MODERATE", color: c.blue },
};

export const styles = {
  page: { padding: 24, color: c.text, background: c.bg, minHeight: "100%" },
  h2: { margin: "0 0 20px", fontSize: 20 },
  card: { background: c.panel, borderRadius: 8, padding: 16, border: `1px solid ${c.border}` },
  table: { width: "100%", borderCollapse: "collapse", background: c.panel,
           borderRadius: 8, overflow: "hidden", fontSize: 14 },
  th: { padding: "12px 14px", textAlign: "left", background: c.panelAlt,
        color: c.muted, fontSize: 12, fontWeight: 600, letterSpacing: 0.3 },
  td: { padding: "12px 14px", borderBottom: `1px solid ${c.border}` },
  btn: { background: c.primary, color: "#fff", border: "none", padding: "9px 16px",
         borderRadius: 6, fontWeight: 600, cursor: "pointer", fontSize: 14 },
  btnGhost: { background: "transparent", color: c.muted, border: `1px solid ${c.border}`,
              padding: "8px 14px", borderRadius: 6, cursor: "pointer", fontSize: 13 },
  input: { background: c.bg, border: `1px solid ${c.border}`, color: c.text,
           padding: "9px 12px", borderRadius: 6, fontSize: 14, width: "100%",
           boxSizing: "border-box" },
  label: { display: "block", color: c.muted, fontSize: 12, marginBottom: 6 },
};

export function chip(color) {
  return {
    display: "inline-block", padding: "3px 9px", borderRadius: 12, fontSize: 11,
    fontWeight: 700, color: "#fff", background: color, whiteSpace: "nowrap",
  };
}

export function fmtTime(iso) {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit",
                                                       second: "2-digit" });
  } catch {
    return "—";
  }
}

export function fmtDateTime(iso) {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleString("vi-VN", { day: "2-digit", month: "2-digit",
                                                   hour: "2-digit", minute: "2-digit" });
  } catch {
    return "—";
  }
}

/** "3'24"" from seconds - the format the mockups use for response time. */
export function fmtDuration(seconds) {
  if (seconds == null) return "—";
  const s = Math.round(seconds);
  return `${Math.floor(s / 60)}'${String(s % 60).padStart(2, "0")}"`;
}

/** Waiting time since an ISO timestamp, as mm:ss. */
export function waitingFor(iso) {
  if (!iso) return "—";
  const secs = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 1000));
  return `${String(Math.floor(secs / 60)).padStart(2, "0")}:${String(secs % 60).padStart(2, "0")}`;
}
