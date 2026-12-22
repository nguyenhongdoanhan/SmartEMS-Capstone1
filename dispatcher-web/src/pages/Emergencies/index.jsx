import { useEffect, useState } from "react";
import DispatchModal from "../../components/DispatchModal";
import { emergencies as emApi } from "../../services/api";
import { useStore } from "../../store";
import { EMERGENCY_STATUS_LABEL, PRIORITY, STATUS_LABEL, STATUS_COLOR,
         c, chip, fmtDateTime, styles } from "../../theme";

const FILTERS = [
  { value: "", label: "Tất cả" },
  { value: "CREATED", label: "Chờ điều phối" },
  { value: "ASSIGNED", label: "Đã phân xe" },
  { value: "IN_PROGRESS", label: "Đang xử lý" },
  { value: "COMPLETED", label: "Hoàn tất" },
  { value: "CANCELLED", label: "Đã huỷ" },
];

export default function Emergencies() {
  const [rows, setRows] = useState([]);
  const [filter, setFilter] = useState("");
  const [detail, setDetail] = useState(null);
  const [dispatching, setDispatching] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);

  async function load() {
    setLoading(true);
    try {
      setRows(await emApi.list(filter || undefined));
      setError(null);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  // A cancellation request arriving (or being decided) over the WebSocket reloads the list.
  const cancelTick = useStore((s) => s.cancelTick);
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [filter, cancelTick]);

  /**
   * Dispatcher's decision on a caller's cancellation request. Real dispatch centres call the
   * caller back before standing a crew down, so approving asks for that confirmation first.
   */
  async function resolveCancel(e, approve) {
    let note = null;
    if (approve) {
      const ok = window.confirm(
        `Xác nhận huỷ ca EMG-${String(e.id).padStart(4, "0")}?\n\n` +
        "Chỉ huỷ sau khi bạn đã gọi lại người gọi và xác minh bệnh nhân không còn cần xe. " +
        "Xe cấp cứu đang chạy sẽ được báo dừng.");
      if (!ok) return;
    } else {
      note = window.prompt("Lý do từ chối (người gọi sẽ thấy):", "Xe vẫn tiếp tục đến để kiểm tra bệnh nhân");
      if (note === null) return;
    }
    try {
      await emApi.resolveCancel(e.id, approve, note);
      setError(null);
      await load();
    } catch (err) {
      setError(err.message);
    }
  }

  async function openDetail(id) {
    try {
      setDetail(await emApi.get(id));
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <div style={styles.page}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center",
                    marginBottom: 18 }}>
        <h2 style={{ ...styles.h2, margin: 0 }}>Ca cấp cứu</h2>
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <select value={filter} onChange={(e) => setFilter(e.target.value)}
                  style={{ ...styles.input, width: 190 }}>
            {FILTERS.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
          </select>
          <button onClick={load} style={styles.btnGhost}>Tải lại</button>
        </div>
      </div>

      {error && <div style={errBox}>{error}</div>}
      {loading && <div style={{ color: c.muted }}>Đang tải…</div>}

      {!loading && rows.length === 0 && (
        <div style={{ ...styles.card, color: c.muted }}>Không có ca nào.</div>
      )}

      {rows.length > 0 && (
        <table style={styles.table}>
          <thead>
            <tr>
              <th style={styles.th}>MÃ CA</th>
              <th style={styles.th}>NGƯỜI GỌI</th>
              <th style={styles.th}>ĐỊA ĐIỂM</th>
              <th style={styles.th}>THỜI GIAN</th>
              <th style={styles.th}>ƯU TIÊN</th>
              <th style={styles.th}>TRẠNG THÁI</th>
              <th style={styles.th}>ĐÁNH GIÁ</th>
              <th style={{ ...styles.th, textAlign: "right" }}>THAO TÁC</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((e) => {
              const prio = PRIORITY[e.priority] || PRIORITY[2];
              return (
                <tr key={e.id}>
                  <td style={{ ...styles.td, fontWeight: 700 }}>
                    EMG-{String(e.id).padStart(4, "0")}
                  </td>
                  <td style={styles.td}>
                    {e.caller_name || "—"}
                    <div style={{ color: c.dim, fontSize: 12 }}>{e.caller_phone || ""}</div>
                  </td>
                  <td style={styles.td}>
                    {e.address || "—"}
                    <div style={{ color: c.dim, fontSize: 12 }}>{e.description || ""}</div>
                    {e.cancel_request?.state === "PENDING" && (
                      <div style={pendingBox}>
                        ⚠ Người gọi xin huỷ ca
                        {e.cancel_request.reason ? ` — “${e.cancel_request.reason}”` : ""}
                        <div style={{ color: c.muted, marginTop: 2 }}>
                          Gọi lại người gọi để xác minh rồi quyết định.
                        </div>
                      </div>
                    )}
                  </td>
                  <td style={styles.td}>{fmtDateTime(e.created_at)}</td>
                  <td style={styles.td}><span style={chip(prio.color)}>{prio.label}</span></td>
                  <td style={styles.td}>
                    <span style={chip(STATUS_COLOR[e.trip_status] ||
                                      (e.status === "COMPLETED" ? c.green
                                       : e.status === "CANCELLED" ? c.dim : c.amber))}>
                      {STATUS_LABEL[e.trip_status] ||
                       EMERGENCY_STATUS_LABEL[e.status] || e.status}
                    </span>
                  </td>
                  <td style={styles.td}>{e.rating ? "★".repeat(e.rating) : "—"}</td>
                  <td style={{ ...styles.td, textAlign: "right", whiteSpace: "nowrap" }}>
                    <button onClick={() => openDetail(e.id)} style={linkBtn}>Chi tiết</button>
                    {e.cancel_request?.state === "PENDING" && (
                      <>
                        <button onClick={() => resolveCancel(e, true)}
                                style={{ ...linkBtn, color: "#f87171", fontWeight: 700 }}>
                          Xác nhận huỷ
                        </button>
                        <button onClick={() => resolveCancel(e, false)} style={linkBtn}>
                          Từ chối
                        </button>
                      </>
                    )}
                    {["CREATED", "DISPATCHING"].includes(e.status) && (
                      <button onClick={() => setDispatching(e)}
                              style={{ ...linkBtn, color: c.primary, fontWeight: 700 }}>
                        Điều phối
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}

      {detail && <DetailDrawer data={detail} onClose={() => setDetail(null)} />}
      {dispatching && (
        <DispatchModal emergency={dispatching} onClose={() => setDispatching(null)}
                       onDone={load} />
      )}
    </div>
  );
}

function DetailDrawer({ data, onClose }) {
  return (
    <div style={backdrop} onClick={onClose}>
      <div style={drawer} onClick={(e) => e.stopPropagation()}>
        <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 16 }}>
          <h3 style={{ margin: 0 }}>EMG-{String(data.id).padStart(4, "0")}</h3>
          <button onClick={onClose} style={{ ...linkBtn, fontSize: 18 }}>✕</button>
        </div>

        <Field label="Trạng thái" value={EMERGENCY_STATUS_LABEL[data.status] || data.status} />
        <Field label="Địa chỉ" value={data.address || "—"} />
        <Field label="Mô tả" value={data.description || "—"} />
        <Field label="Toạ độ"
               value={data.latitude ? `${data.latitude.toFixed(5)}, ${data.longitude.toFixed(5)}` : "—"} />
        {data.ambulance && (
          <Field label="Xe cấp cứu"
                 value={`${data.ambulance.plate_number} · ${STATUS_LABEL[data.ambulance.status] || data.ambulance.status}`} />
        )}
        {data.dispatch && (
          <Field label="Điều động"
                 value={`#${data.dispatch.id} · ${data.dispatch.status}` +
                        (data.dispatch.score != null ? ` · score ${data.dispatch.score.toFixed(3)}` : "")} />
        )}
        {data.trip?.patient_note && <Field label="Ghi chú bệnh nhân" value={data.trip.patient_note} />}
        {data.rating && <Field label="Đánh giá" value={"★".repeat(data.rating)} />}

        <div style={{ marginTop: 18, color: c.muted, fontSize: 12, fontWeight: 600 }}>
          DÒNG THỜI GIAN
        </div>
        <div style={{ marginTop: 10 }}>
          {(data.timeline || []).map((t, i) => (
            <div key={i} style={{ display: "flex", gap: 12, padding: "7px 0",
                                  borderBottom: `1px solid ${c.border}` }}>
              <span style={{ color: c.dim, fontSize: 12, width: 130, flexShrink: 0 }}>
                {fmtDateTime(t.at)}
              </span>
              <span style={{ fontSize: 13 }}>
                {t.event}
                <span style={{ color: c.muted }}> → {t.status}</span>
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function Field({ label, value }) {
  return (
    <div style={{ marginBottom: 11 }}>
      <div style={{ color: c.muted, fontSize: 11 }}>{label}</div>
      <div style={{ fontSize: 14 }}>{value}</div>
    </div>
  );
}

const linkBtn = {
  background: "transparent", border: "none", color: "#38bdf8", cursor: "pointer",
  fontSize: 13, padding: "0 8px",
};
const backdrop = {
  position: "fixed", inset: 0, background: "rgba(0,0,0,0.6)", zIndex: 1000, display: "flex",
  justifyContent: "flex-end",
};
const drawer = {
  width: "min(480px, 96vw)", background: c.panel, borderLeft: `1px solid ${c.border}`,
  padding: 24, overflowY: "auto", color: c.text,
};
const pendingBox = {
  marginTop: 6, background: "#422006", border: "1px solid #92400e", color: "#fde68a",
  padding: "6px 9px", borderRadius: 6, fontSize: 12, fontWeight: 600,
};
const errBox = {
  background: "#450a0a", border: "1px solid #7f1d1d", color: "#fecaca",
  padding: "9px 12px", borderRadius: 6, fontSize: 13, marginBottom: 14,
};
