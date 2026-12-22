import { useEffect, useState } from "react";
import { dispatches, emergencies as emApi } from "../services/api";
import { useStore } from "../store";
import { PRIORITY, STATUS_LABEL, c, chip, styles } from "../theme";

/** 45 -> "45 giây", 240 -> "4 phút", 5400 -> "1 giờ 30 phút". */
function formatAge(seconds) {
  if (seconds == null) return "";
  if (seconds < 60) return `${seconds} giây`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} phút`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `${h} giờ ${m} phút` : `${h} giờ`;
}

/**
 * The dispatcher's decision screen: shows every ambulance the matching engine ranked,
 * with the numbers behind the ranking, and sends the chosen one.
 *
 * The point of showing eta / distance / score / reason rather than just a list is that
 * the dispatcher stays accountable for the decision - the engine recommends, the human
 * confirms. That is also exactly what demo scenario 3-4 of the project plan asks for.
 */
export default function DispatchModal({ emergency, onClose, onDone }) {
  const pushed = useStore((s) => s.recommendations[emergency.id]);
  const [data, setData] = useState(pushed ? { candidates: pushed } : null);
  const [loading, setLoading] = useState(!pushed);
  const [error, setError] = useState(null);
  const [sending, setSending] = useState(null);

  async function load() {
    setLoading(true);
    setError(null);
    try {
      setData(await emApi.recommendations(emergency.id));
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    // Always refresh on open: a recommendation pushed over WebSocket minutes ago may be
    // stale (an ambulance could have been sent elsewhere since).
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [emergency.id]);

  async function confirm(cand) {
    setSending(cand.ambulance_id);
    setError(null);
    try {
      await dispatches.confirm(emergency.id, cand.ambulance_id, cand.score);
      onDone?.();
      onClose();
    } catch (err) {
      setError(err.message);
    } finally {
      setSending(null);
    }
  }

  const prio = PRIORITY[emergency.priority] || PRIORITY[2];
  const candidates = data?.candidates || [];

  return (
    <div style={backdrop} onClick={onClose}>
      <div style={panel} onClick={(e) => e.stopPropagation()}>
        <div style={head}>
          <div>
            <div style={{ fontSize: 17, fontWeight: 700 }}>
              Điều phối xe · Ca #{emergency.id}
            </div>
            <div style={{ color: c.muted, fontSize: 13, marginTop: 4 }}>
              <span style={chip(prio.color)}>{prio.label}</span>{" "}
              {emergency.address || "Không có địa chỉ"}
              {emergency.description ? ` · ${emergency.description}` : ""}
            </div>
          </div>
          <button onClick={onClose} style={closeBtn} aria-label="Đóng">✕</button>
        </div>

        {loading && <div style={{ padding: 28, color: c.muted }}>Đang chạy matching engine…</div>}

        {error && <div style={errBox} role="alert">{error}</div>}

        {!loading && candidates.length === 0 && (
          <div style={{ padding: 28, color: c.muted }}>
            Không có xe nào khả dụng. Thử lại khi có xe hoàn tất ca.
          </div>
        )}

        {!loading && candidates.length > 0 && (
          <>
            <div style={{ color: c.dim, fontSize: 12, padding: "0 20px 10px" }}>
              Xếp hạng theo ETA, khoảng cách, trạng thái xe và độ ưu tiên ca.
              Điểm càng thấp càng tốt. Nguồn tuyến đường:{" "}
              <b style={{ color: data?.routing_source === "osrm" ? c.green : c.amber }}>
                {data?.routing_source === "osrm" ? "OSRM (bám đường)" : "fallback (đường thẳng)"}
              </b>
            </div>
            <div style={{ overflow: "auto", maxHeight: "48vh" }}>
              <table style={styles.table}>
                <thead>
                  <tr>
                    <th style={styles.th}>XE</th>
                    <th style={styles.th}>TRẠNG THÁI</th>
                    <th style={styles.th}>ETA</th>
                    <th style={styles.th}>KHOẢNG CÁCH</th>
                    <th style={styles.th}>ĐIỂM</th>
                    <th style={styles.th}>LÝ DO</th>
                    <th style={{ ...styles.th, textAlign: "right" }}></th>
                  </tr>
                </thead>
                <tbody>
                  {candidates.map((cand, i) => (
                    <tr key={cand.ambulance_id}
                        style={{ background: i === 0 ? "rgba(34,197,94,0.07)" : undefined,
                                 opacity: cand.eligible ? 1 : 0.5 }}>
                      <td style={{ ...styles.td, fontWeight: 700 }}>
                        {cand.plate_number}
                        {i === 0 && cand.eligible && (
                          <span style={{ ...chip(c.green), marginLeft: 8 }}>ĐỀ XUẤT</span>
                        )}
                        {cand.position_stale && (
                          <span
                            title="GPS của xe này đã lâu không cập nhật: vị trí và ETA có thể không còn đúng."
                            style={{ ...chip(c.amber), marginLeft: 8 }}>
                            VỊ TRÍ CŨ {formatAge(cand.position_age_s)}
                          </span>
                        )}
                      </td>
                      <td style={styles.td}>{STATUS_LABEL[cand.status] || cand.status}</td>
                      <td style={{ ...styles.td, fontWeight: 600 }}>{cand.eta_minutes}&apos;</td>
                      <td style={styles.td}>{cand.distance_km} km</td>
                      <td style={{ ...styles.td, color: c.muted }}>{cand.score?.toFixed(3)}</td>
                      <td style={{ ...styles.td, color: c.muted, fontSize: 12 }}>
                        {cand.reason}
                        {cand.gain_s != null && ` (+${cand.gain_s}s)`}
                      </td>
                      <td style={{ ...styles.td, textAlign: "right" }}>
                        <button
                          onClick={() => confirm(cand)}
                          disabled={!cand.eligible || sending !== null}
                          style={{
                            ...styles.btn, padding: "7px 14px", fontSize: 13,
                            background: i === 0 ? c.primary : c.panelAlt,
                            opacity: !cand.eligible || sending !== null ? 0.5 : 1,
                          }}>
                          {sending === cand.ambulance_id ? "Đang gửi…" : "Chọn xe này"}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}

        <div style={foot}>
          <button onClick={load} style={styles.btnGhost}>Tính lại</button>
          <div style={{ flex: 1 }} />
          <button onClick={onClose} style={styles.btnGhost}>Huỷ</button>
        </div>
      </div>
    </div>
  );
}

const backdrop = {
  position: "fixed", inset: 0, background: "rgba(0,0,0,0.6)", zIndex: 1000,
  display: "flex", alignItems: "center", justifyContent: "center", padding: 20,
};
const panel = {
  width: "min(980px, 96vw)", background: c.panel, border: `1px solid ${c.border}`,
  borderRadius: 12, color: c.text, display: "flex", flexDirection: "column",
  maxHeight: "88vh", overflow: "hidden",
};
const head = {
  display: "flex", justifyContent: "space-between", alignItems: "flex-start",
  padding: 20, borderBottom: `1px solid ${c.border}`,
};
const closeBtn = {
  background: "transparent", border: "none", color: c.muted, fontSize: 18, cursor: "pointer",
};
const foot = {
  display: "flex", gap: 10, padding: 16, borderTop: `1px solid ${c.border}`,
};
const errBox = {
  margin: "0 20px 14px", background: "#450a0a", border: "1px solid #7f1d1d",
  color: "#fecaca", padding: "10px 12px", borderRadius: 6, fontSize: 13,
};
