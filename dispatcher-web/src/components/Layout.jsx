import { useEffect, useState } from "react";
import { NavLink, Outlet, useNavigate } from "react-router-dom";
import { routing } from "../services/api";
import { useWebSocket } from "../hooks/useWebSocket";
import { useStore } from "../store";
import { c } from "../theme";

/**
 * The console shell: icon rail on the left, status header on top, page in the middle.
 *
 * The single WebSocket for the whole session lives here, so switching pages never drops
 * the live feed.
 */
const NAV = [
  { to: "/", icon: "🗺️", label: "Bảng điều phối GIS", exact: true },
  { to: "/emergencies", icon: "🚨", label: "Ca cấp cứu" },
  { to: "/ambulances", icon: "🚑", label: "Đội xe" },
  { to: "/hospitals", icon: "🏥", label: "Bệnh viện" },
  { to: "/stations", icon: "📍", label: "Trạm" },
  { to: "/users", icon: "👤", label: "Người dùng" },
  { to: "/analytics", icon: "📊", label: "Thống kê" },
];

const WS_LABEL = {
  idle: { text: "Chưa kết nối", color: c.dim },
  connecting: { text: "Đang kết nối...", color: c.amber },
  connected: { text: "WebSocket Live", color: c.green },
  reconnecting: { text: "Mất kết nối - đang thử lại", color: c.amber },
  unauthorized: { text: "Phiên hết hạn", color: c.primary },
  closed: { text: "Đã đóng", color: c.dim },
};

export default function Layout() {
  useWebSocket();
  const wsStatus = useStore((s) => s.wsStatus);
  const user = useStore((s) => s.user);
  const logout = useStore((s) => s.logout);
  const navigate = useNavigate();
  const ws = WS_LABEL[wsStatus] || WS_LABEL.idle;

  // OSRM chết thì mọi ETA/đường đi lặng lẽ rơi về đường chim bay: báo ngay cho điều phối viên.
  // `null` = chưa biết (đang hỏi lần đầu), chỉ cảnh báo khi backend nói rõ osrm=false.
  const [osrmUp, setOsrmUp] = useState(null);
  useEffect(() => {
    let alive = true;
    const check = () =>
      routing.status()
        .then((s) => alive && setOsrmUp(!!s.osrm))
        .catch(() => {});
    check();
    const t = setInterval(check, 15000);
    return () => { alive = false; clearInterval(t); };
  }, []);

  function signOut() {
    logout();
    navigate("/login", { replace: true });
  }

  return (
    <div style={shell}>
      <aside style={rail}>
        <div style={logo}>+</div>
        <nav style={{ display: "flex", flexDirection: "column", gap: 8, width: "100%",
                      alignItems: "center" }}>
          {NAV.map((item) => (
            <NavLink key={item.to} to={item.to} end={item.exact} title={item.label}
                     style={({ isActive }) => ({
                       width: 44, height: 44, borderRadius: 8, display: "flex",
                       alignItems: "center", justifyContent: "center", fontSize: 18,
                       textDecoration: "none",
                       background: isActive ? c.primary : "transparent",
                     })}>
              <span role="img" aria-label={item.label}>{item.icon}</span>
            </NavLink>
          ))}
        </nav>
      </aside>

      <main style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "hidden" }}>
        <header style={header}>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <span style={{ fontWeight: 700, fontSize: 17 }}>
              Smart<span style={{ color: c.primary }}>EMS</span>
            </span>
            <span style={{ color: c.muted, fontSize: 13 }}>· Dispatcher Console</span>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 18, fontSize: 13 }}>
            <span style={{ color: ws.color, display: "flex", alignItems: "center", gap: 6 }}>
              <span style={{ width: 8, height: 8, borderRadius: "50%", background: ws.color,
                             display: "inline-block" }} />
              {ws.text}
            </span>
            <span style={{ color: c.muted }}>
              {user?.full_name || user?.email} · {user?.role}
            </span>
            <button onClick={signOut} style={logoutBtn}>Đăng xuất</button>
          </div>
        </header>

        {osrmUp === false && (
          <div role="alert" style={osrmBanner}>
            ⚠ Dịch vụ bản đồ đường bộ (OSRM) không hoạt động: ETA và đường đi hiện chỉ là ước lượng
            theo đường chim bay, chưa đáng tin để điều xe. Khởi động lại OSRM
            (docker compose up -d osrm).
          </div>
        )}

        <div style={{ flex: 1, overflow: "auto", background: c.bg }}>
          <Outlet />
        </div>
      </main>
    </div>
  );
}

const shell = {
  display: "flex", height: "100vh", background: c.bg, color: c.text,
  fontFamily: "Inter, system-ui, sans-serif",
};
const rail = {
  width: 70, background: c.panel, display: "flex", flexDirection: "column",
  alignItems: "center", padding: "16px 0", gap: 22, borderRight: `1px solid ${c.border}`,
};
const logo = {
  width: 40, height: 40, background: c.primary, borderRadius: 8, display: "flex",
  alignItems: "center", justifyContent: "center", fontWeight: 700, fontSize: 26, color: "#fff",
};
const header = {
  height: 56, background: c.panel, display: "flex", alignItems: "center",
  justifyContent: "space-between", padding: "0 20px", borderBottom: `1px solid ${c.border}`,
  flexShrink: 0,
};
const osrmBanner = {
  background: "#78350F", color: "#FEF3C7", padding: "8px 20px", fontSize: 13, flexShrink: 0,
  borderBottom: "1px solid #B45309",
};
const logoutBtn = {
  background: "transparent", color: c.muted, border: `1px solid ${c.border}`,
  padding: "5px 12px", borderRadius: 6, cursor: "pointer", fontSize: 12,
};
