import { useEffect, useState } from "react";
import { ambulances as ambApi, users as userApi } from "../../services/api";
import { useStore } from "../../store";
import { c, chip, fmtDateTime, styles } from "../../theme";

const ROLE_STYLE = {
  caller: { background: "#334155", color: "#cbd5e1" },
  driver: { background: "#1e3a8a", color: "#93c5fd" },
  dispatcher: { background: "#831843", color: "#fbcfe8" },
  admin: { background: "#581c87", color: "#e9d5ff" },
};

/** The RBAC matrix is enforced by require_role() in the backend; this table documents it. */
const RBAC = [
  { feature: "Gửi SOS · xem ca của mình", caller: true, driver: false, dispatcher: false, admin: false },
  { feature: "Nhận ca · cập nhật FSM · gửi GPS", caller: false, driver: true, dispatcher: false, admin: true },
  { feature: "Console GIS · xem danh sách ca/xe", caller: false, driver: false, dispatcher: true, admin: true },
  { feature: "Chốt điều động xe", caller: false, driver: false, dispatcher: true, admin: true },
  { feature: "CRUD xe / trạm / bệnh viện", caller: false, driver: false, dispatcher: false, admin: true },
  { feature: "CRUD người dùng · gán xe cho tài xế", caller: false, driver: false, dispatcher: false, admin: true },
  { feature: "Xem audit log", caller: false, driver: false, dispatcher: false, admin: true },
];

export default function Users() {
  const isAdmin = useStore((s) => s.user?.role) === "admin";
  const [rows, setRows] = useState([]);
  const [fleet, setFleet] = useState([]);
  const [error, setError] = useState(null);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState({ email: "", password: "", full_name: "", phone: "",
                                     role: "driver", license_no: "" });

  async function load() {
    try {
      setRows(await userApi.list());
      setError(null);
    } catch (err) {
      setError(err.message);
    }
  }

  useEffect(() => {
    load();
    ambApi.list().then(setFleet).catch(() => setFleet([]));
    // Online/offline changes without anyone touching this page: poll so it stays true.
    const timer = setInterval(load, 10000);
    return () => clearInterval(timer);
  }, []);

  async function create(e) {
    e.preventDefault();
    try {
      await userApi.create({
        ...form,
        phone: form.phone || null,
        license_no: form.role === "driver" ? (form.license_no || null) : null,
      });
      setForm({ email: "", password: "", full_name: "", phone: "", role: "driver",
                license_no: "" });
      setCreating(false);
      load();
    } catch (err) {
      setError(err.message);
    }
  }

  async function assign(userId, ambulanceId) {
    try {
      await userApi.assignAmbulance(userId, ambulanceId ? Number(ambulanceId) : null);
      load();
      ambApi.list().then(setFleet).catch(() => {});
    } catch (err) {
      setError(err.message);
    }
  }

  async function toggleActive(row) {
    try {
      if (row.is_active) await userApi.deactivate(row.id);
      else await userApi.update(row.id, { is_active: true });
      load();
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <div style={styles.page}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center",
                    marginBottom: 18 }}>
        <h2 style={{ ...styles.h2, margin: 0 }}>Người dùng</h2>
        <div style={{ display: "flex", gap: 8 }}>
          <button onClick={load} style={styles.btnGhost}>Tải lại</button>
          {isAdmin && (
            <button onClick={() => setCreating((v) => !v)} style={styles.btn}>
              {creating ? "Đóng" : "+ Tạo tài khoản"}
            </button>
          )}
        </div>
      </div>

      {error && <div style={errBox}>{error}</div>}

      {creating && (
        <form onSubmit={create} style={{ ...styles.card, marginBottom: 18, display: "flex",
                                         gap: 12, flexWrap: "wrap", alignItems: "flex-end" }}>
          <div style={{ width: 230 }}>
            <label style={styles.label}>Email *</label>
            <input style={styles.input} type="email" required value={form.email}
                   onChange={(e) => setForm({ ...form, email: e.target.value })} />
          </div>
          <div style={{ width: 170 }}>
            <label style={styles.label}>Mật khẩu * (≥6)</label>
            <input style={styles.input} type="password" required minLength={6}
                   value={form.password}
                   onChange={(e) => setForm({ ...form, password: e.target.value })} />
          </div>
          <div style={{ width: 190 }}>
            <label style={styles.label}>Họ tên *</label>
            <input style={styles.input} required value={form.full_name}
                   onChange={(e) => setForm({ ...form, full_name: e.target.value })} />
          </div>
          <div style={{ width: 140 }}>
            <label style={styles.label}>SĐT</label>
            <input style={styles.input} value={form.phone}
                   onChange={(e) => setForm({ ...form, phone: e.target.value })} />
          </div>
          <div style={{ width: 140 }}>
            <label style={styles.label}>Vai trò *</label>
            <select style={styles.input} value={form.role}
                    onChange={(e) => setForm({ ...form, role: e.target.value })}>
              <option value="driver">driver</option>
              <option value="dispatcher">dispatcher</option>
              <option value="admin">admin</option>
              <option value="caller">caller</option>
            </select>
          </div>
          {form.role === "driver" && (
            <div style={{ width: 150 }}>
              <label style={styles.label}>Số GPLX</label>
              <input style={styles.input} value={form.license_no}
                     onChange={(e) => setForm({ ...form, license_no: e.target.value })} />
            </div>
          )}
          <button type="submit" style={styles.btn}>Tạo</button>
        </form>
      )}

      <table style={{ ...styles.table, marginBottom: 34 }}>
        <thead>
          <tr>
            <th style={styles.th}>NGƯỜI DÙNG</th>
            <th style={styles.th}>EMAIL</th>
            <th style={styles.th}>SĐT</th>
            <th style={styles.th}>VAI TRÒ</th>
            <th style={styles.th}>XE ĐƯỢC GÁN</th>
            <th style={styles.th}>TRẠNG THÁI</th>
            <th style={styles.th}>TẠO LÚC</th>
            {isAdmin && <th style={{ ...styles.th, textAlign: "right" }}></th>}
          </tr>
        </thead>
        <tbody>
          {rows.map((u) => (
            <tr key={u.id}>
              <td style={{ ...styles.td, fontWeight: 600 }}>{u.full_name}</td>
              <td style={{ ...styles.td, color: c.muted, fontSize: 13 }}>{u.email}</td>
              <td style={styles.td}>{u.phone || "—"}</td>
              <td style={styles.td}>
                <span style={{ ...chip(c.panelAlt), ...ROLE_STYLE[u.role] }}>
                  {u.role.toUpperCase()}
                </span>
              </td>
              <td style={styles.td}>
                {u.role !== "driver" ? "—" : isAdmin ? (
                  <select value={u.ambulance_id || ""}
                          onChange={(e) => assign(u.id, e.target.value)}
                          style={{ ...styles.input, width: 165, padding: "6px 8px" }}>
                    <option value="">— chưa gán —</option>
                    {fleet.map((a) => (
                      <option key={a.id} value={a.id}
                              disabled={!!a.driver_name && a.id !== u.ambulance_id}>
                        {a.plate_number}
                        {a.driver_name && a.id !== u.ambulance_id ? " (đã có tài xế)" : ""}
                      </option>
                    ))}
                  </select>
                ) : (u.plate_number || <span style={{ color: c.amber }}>chưa gán</span>)}
              </td>
              <td style={styles.td}>
                {!u.is_active ? (
                  <span style={{ color: c.dim }}>● Đã khoá</span>
                ) : u.online ? (
                  <span style={{ color: "#4ade80" }}>● Online</span>
                ) : (
                  <span style={{ color: c.dim }}>○ Offline</span>
                )}
              </td>
              <td style={{ ...styles.td, fontSize: 12, color: c.muted }}>
                {fmtDateTime(u.created_at)}
              </td>
              {isAdmin && (
                <td style={{ ...styles.td, textAlign: "right" }}>
                  <button onClick={() => toggleActive(u)}
                          style={{ ...styles.btnGhost, padding: "5px 10px",
                                   color: u.is_active ? "#f87171" : "#4ade80" }}>
                    {u.is_active ? "Khoá" : "Mở"}
                  </button>
                </td>
              )}
            </tr>
          ))}
          {rows.length === 0 && (
            <tr><td style={{ ...styles.td, color: c.muted }} colSpan={8}>Chưa có dữ liệu.</td></tr>
          )}
        </tbody>
      </table>

      <h3 style={{ color: c.muted, fontSize: 13, letterSpacing: 0.4, marginBottom: 12 }}>
        MA TRẬN PHÂN QUYỀN (RBAC) — do backend <code>require_role()</code> bảo đảm
      </h3>
      <table style={styles.table}>
        <thead>
          <tr>
            <th style={styles.th}>CHỨC NĂNG</th>
            {["CALLER", "DRIVER", "DISPATCHER", "ADMIN"].map((r) => (
              <th key={r} style={{ ...styles.th, textAlign: "center" }}>{r}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {RBAC.map((p, i) => (
            <tr key={i}>
              <td style={styles.td}>{p.feature}</td>
              {["caller", "driver", "dispatcher", "admin"].map((r) => (
                <td key={r} style={{ ...styles.td, textAlign: "center" }}>
                  {p[r] ? <span style={{ color: "#22c55e" }}>●</span>
                        : <span style={{ color: c.dim }}>—</span>}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const errBox = {
  background: "#450a0a", border: "1px solid #7f1d1d", color: "#fecaca",
  padding: "9px 12px", borderRadius: 6, fontSize: 13, marginBottom: 14,
};
