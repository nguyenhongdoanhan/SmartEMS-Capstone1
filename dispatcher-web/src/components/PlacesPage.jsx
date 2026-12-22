import { useEffect, useState } from "react";
import MapView from "../maps/MapView";
import { useStore } from "../store";
import { c, styles } from "../theme";

/**
 * Hospitals and stations are the same shape (name / address / point), so one page serves
 * both instead of two near-identical files. `api` is the matching service module.
 */
export default function PlacesPage({ title, api, withPhone = false, mapKind = "hospitals" }) {
  const isAdmin = useStore((s) => s.user?.role) === "admin";
  const [rows, setRows] = useState([]);
  const [error, setError] = useState(null);
  const [editing, setEditing] = useState(null);   // null | {} for new | row for edit
  const [focus, setFocus] = useState(null);

  async function load() {
    try {
      setRows(await api.list());
      setError(null);
    } catch (err) {
      setError(err.message);
    }
  }

  useEffect(() => { load(); /* eslint-disable-next-line */ }, [api]);

  async function save(e) {
    e.preventDefault();
    const payload = {
      name: editing.name?.trim(),
      address: editing.address?.trim() || null,
      latitude: Number(editing.latitude),
      longitude: Number(editing.longitude),
    };
    if (withPhone) payload.phone = editing.phone?.trim() || null;
    try {
      if (editing.id) await api.update(editing.id, payload);
      else await api.create(payload);
      setEditing(null);
      load();
    } catch (err) {
      setError(err.message);
    }
  }

  async function remove(row) {
    if (!window.confirm(`Xoá "${row.name}"?`)) return;
    try {
      await api.remove(row.id);
      load();
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <div style={styles.page}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center",
                    marginBottom: 18 }}>
        <h2 style={{ ...styles.h2, margin: 0 }}>{title}</h2>
        <div style={{ display: "flex", gap: 8 }}>
          <button onClick={load} style={styles.btnGhost}>Tải lại</button>
          {isAdmin && (
            <button style={styles.btn}
                    onClick={() => setEditing({ name: "", address: "", phone: "",
                                                latitude: "", longitude: "" })}>
              + Thêm
            </button>
          )}
        </div>
      </div>

      {error && <div style={errBox}>{error}</div>}

      <div style={{ display: "flex", gap: 18, alignItems: "flex-start", flexWrap: "wrap" }}>
        <div style={{ flex: "1 1 520px", minWidth: 380 }}>
          <table style={styles.table}>
            <thead>
              <tr>
                <th style={styles.th}>TÊN</th>
                <th style={styles.th}>ĐỊA CHỈ</th>
                {withPhone && <th style={styles.th}>ĐIỆN THOẠI</th>}
                <th style={styles.th}>TOẠ ĐỘ</th>
                <th style={{ ...styles.th, textAlign: "right" }}>THAO TÁC</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td style={{ ...styles.td, fontWeight: 600 }}>{r.name}</td>
                  <td style={{ ...styles.td, color: c.muted }}>{r.address || "—"}</td>
                  {withPhone && <td style={styles.td}>{r.phone || "—"}</td>}
                  <td style={{ ...styles.td, fontSize: 12, color: c.muted }}>
                    {r.latitude != null ? `${r.latitude.toFixed(4)}, ${r.longitude.toFixed(4)}` : "—"}
                  </td>
                  <td style={{ ...styles.td, textAlign: "right", whiteSpace: "nowrap" }}>
                    <button style={linkBtn}
                            onClick={() => setFocus([r.latitude, r.longitude])}>Bản đồ</button>
                    {isAdmin && (
                      <>
                        <button style={linkBtn} onClick={() => setEditing({ ...r })}>Sửa</button>
                        <button style={{ ...linkBtn, color: "#f87171" }}
                                onClick={() => remove(r)}>Xoá</button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
              {rows.length === 0 && (
                <tr><td style={{ ...styles.td, color: c.muted }} colSpan={5}>Chưa có dữ liệu.</td></tr>
              )}
            </tbody>
          </table>
        </div>

        <div style={{ flex: "1 1 420px", minWidth: 340, height: 440, ...styles.card,
                      padding: 0, overflow: "hidden" }}>
          <MapView
            hospitals={mapKind === "hospitals" ? rows : []}
            stations={mapKind === "stations" ? rows : []}
            focus={focus}
            height="440px"
          />
        </div>
      </div>

      {editing && (
        <div style={backdrop} onClick={() => setEditing(null)}>
          <form style={modal} onClick={(e) => e.stopPropagation()} onSubmit={save}>
            <h3 style={{ margin: 0 }}>{editing.id ? "Sửa" : "Thêm"} · {title}</h3>
            <div>
              <label style={styles.label}>Tên *</label>
              <input style={styles.input} required value={editing.name || ""}
                     onChange={(e) => setEditing({ ...editing, name: e.target.value })} />
            </div>
            <div>
              <label style={styles.label}>Địa chỉ</label>
              <input style={styles.input} value={editing.address || ""}
                     onChange={(e) => setEditing({ ...editing, address: e.target.value })} />
            </div>
            {withPhone && (
              <div>
                <label style={styles.label}>Điện thoại</label>
                <input style={styles.input} value={editing.phone || ""}
                       onChange={(e) => setEditing({ ...editing, phone: e.target.value })} />
              </div>
            )}
            <div style={{ display: "flex", gap: 12 }}>
              <div style={{ flex: 1 }}>
                <label style={styles.label}>Latitude *</label>
                <input style={styles.input} required value={editing.latitude ?? ""}
                       onChange={(e) => setEditing({ ...editing, latitude: e.target.value })} />
              </div>
              <div style={{ flex: 1 }}>
                <label style={styles.label}>Longitude *</label>
                <input style={styles.input} required value={editing.longitude ?? ""}
                       onChange={(e) => setEditing({ ...editing, longitude: e.target.value })} />
              </div>
            </div>
            <div style={{ display: "flex", gap: 10, marginTop: 4 }}>
              <button type="submit" style={styles.btn}>Lưu</button>
              <button type="button" style={styles.btnGhost}
                      onClick={() => setEditing(null)}>Huỷ</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

const linkBtn = {
  background: "transparent", border: "none", color: "#38bdf8", cursor: "pointer",
  fontSize: 13, padding: "0 7px",
};
const backdrop = {
  position: "fixed", inset: 0, background: "rgba(0,0,0,0.6)", zIndex: 1000,
  display: "flex", alignItems: "center", justifyContent: "center", padding: 20,
};
const modal = {
  width: 420, background: c.panel, border: `1px solid ${c.border}`, borderRadius: 12,
  padding: 24, display: "flex", flexDirection: "column", gap: 14, color: c.text,
};
const errBox = {
  background: "#450a0a", border: "1px solid #7f1d1d", color: "#fecaca",
  padding: "9px 12px", borderRadius: 6, fontSize: 13, marginBottom: 14,
};
