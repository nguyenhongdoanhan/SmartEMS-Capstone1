import { useEffect, useState } from "react";
import { ambulances as ambApi, stations as staApi } from "../../services/api";
import { useStore } from "../../store";
import { STATUS_COLOR, STATUS_LABEL, c, chip, fmtDateTime, styles } from "../../theme";

/** Fleet management: live status from the WebSocket, CRUD for admins. */
export default function Ambulances() {
  const positions = useStore((s) => s.positions);
  const role = useStore((s) => s.user?.role);
  const isAdmin = role === "admin";

  const [rows, setRows] = useState([]);
  const [stationList, setStationList] = useState([]);
  const [error, setError] = useState(null);
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ plate_number: "", station_id: "",
                                     latitude: "", longitude: "" });

  async function load() {
    try {
      setRows(await ambApi.list());
      setError(null);
    } catch (err) {
      setError(err.message);
    }
  }

  useEffect(() => {
    load();
    staApi.list().then(setStationList).catch(() => setStationList([]));
    const t = setInterval(load, 15000);
    return () => clearInterval(t);
  }, []);

  async function create(e) {
    e.preventDefault();
    try {
      await ambApi.create({
        plate_number: form.plate_number.trim(),
        station_id: form.station_id ? Number(form.station_id) : null,
        latitude: form.latitude ? Number(form.latitude) : null,
        longitude: form.longitude ? Number(form.longitude) : null,
      });
      setForm({ plate_number: "", station_id: "", latitude: "", longitude: "" });
      setAdding(false);
      load();
    } catch (err) {
      setError(err.message);
    }
  }

  async function remove(id, plate) {
    if (!window.confirm(`Xoá xe ${plate}? Lịch sử GPS của xe cũng bị xoá.`)) return;
    try {
      await ambApi.remove(id);
      load();
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <div style={styles.page}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center",
                    marginBottom: 18 }}>
        <h2 style={{ ...styles.h2, margin: 0 }}>Đội xe cấp cứu</h2>
        <div style={{ display: "flex", gap: 8 }}>
          <button onClick={load} style={styles.btnGhost}>Tải lại</button>
          {isAdmin && (
            <button onClick={() => setAdding((v) => !v)} style={styles.btn}>
              {adding ? "Đóng" : "+ Thêm xe"}
            </button>
          )}
        </div>
      </div>

      {error && <div style={errBox}>{error}</div>}

      {adding && (
        <form onSubmit={create} style={{ ...styles.card, marginBottom: 16, display: "flex",
                                         gap: 12, alignItems: "flex-end", flexWrap: "wrap" }}>
          <div style={{ width: 160 }}>
            <label style={styles.label}>Biển số *</label>
            <input style={styles.input} required value={form.plate_number}
                   placeholder="43A-00009"
                   onChange={(e) => setForm({ ...form, plate_number: e.target.value })} />
          </div>
          <div style={{ width: 190 }}>
            <label style={styles.label}>Trạm</label>
            <select style={styles.input} value={form.station_id}
                    onChange={(e) => setForm({ ...form, station_id: e.target.value })}>
              <option value="">— Không gán —</option>
              {stationList.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </div>
          <div style={{ width: 130 }}>
            <label style={styles.label}>Latitude</label>
            <input style={styles.input} value={form.latitude} placeholder="16.0544"
                   onChange={(e) => setForm({ ...form, latitude: e.target.value })} />
          </div>
          <div style={{ width: 130 }}>
            <label style={styles.label}>Longitude</label>
            <input style={styles.input} value={form.longitude} placeholder="108.2022"
                   onChange={(e) => setForm({ ...form, longitude: e.target.value })} />
          </div>
          <button type="submit" style={styles.btn}>Lưu</button>
        </form>
      )}

      <table style={styles.table}>
        <thead>
          <tr>
            <th style={styles.th}>BIỂN SỐ</th>
            <th style={styles.th}>TRẠM</th>
            <th style={styles.th}>TÀI XẾ</th>
            <th style={styles.th}>TRẠNG THÁI</th>
            <th style={styles.th}>TỐC ĐỘ</th>
            <th style={styles.th}>VỊ TRÍ</th>
            <th style={styles.th}>CẬP NHẬT CUỐI</th>
            {isAdmin && <th style={{ ...styles.th, textAlign: "right" }}></th>}
          </tr>
        </thead>
        <tbody>
          {rows.map((a) => {
            const live = positions[a.id];
            const lat = live?.latitude ?? a.latitude;
            const lng = live?.longitude ?? a.longitude;
            return (
              <tr key={a.id}>
                <td style={{ ...styles.td, fontWeight: 700 }}>{a.plate_number}</td>
                <td style={styles.td}>{a.station_name || "—"}</td>
                <td style={styles.td}>{a.driver_name || <span style={{ color: c.amber }}>chưa gán</span>}</td>
                <td style={styles.td}>
                  <span style={chip(STATUS_COLOR[a.status] || c.dim)}>
                    {STATUS_LABEL[a.status] || a.status}
                  </span>
                </td>
                <td style={styles.td}>
                  {live?.speed != null ? `${Math.round(live.speed)} km/h` : "—"}
                </td>
                <td style={{ ...styles.td, fontSize: 12, color: c.muted }}>
                  {lat != null ? `${lat.toFixed(4)}, ${lng.toFixed(4)}` : "—"}
                  {live && <span style={{ color: c.green }}> ● live</span>}
                </td>
                <td style={{ ...styles.td, fontSize: 12, color: c.muted }}>
                  {fmtDateTime(live?.at || a.last_seen_at)}
                </td>
                {isAdmin && (
                  <td style={{ ...styles.td, textAlign: "right" }}>
                    <button onClick={() => remove(a.id, a.plate_number)}
                            style={{ ...styles.btnGhost, color: "#f87171", padding: "5px 10px" }}>
                      Xoá
                    </button>
                  </td>
                )}
              </tr>
            );
          })}
          {rows.length === 0 && (
            <tr><td style={{ ...styles.td, color: c.muted }} colSpan={8}>Chưa có xe nào.</td></tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

const errBox = {
  background: "#450a0a", border: "1px solid #7f1d1d", color: "#fecaca",
  padding: "9px 12px", borderRadius: 6, fontSize: 13, marginBottom: 14,
};
