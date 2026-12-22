import { useEffect, useState } from "react";
import { stats as statsApi } from "../../services/api";
import { useStore } from "../../store";
import { STATUS_COLOR, STATUS_LABEL, c, fmtDateTime, fmtDuration, styles } from "../../theme";

/**
 * Real numbers only - every figure here is computed by GET /stats/dashboard from the
 * database, plus the GPS latency this browser measured itself.
 *
 * The latency panel is the evidence for the one quantitative target in the project plan:
 * average location update latency below 1.5 s (PMP 1.2 / 7.1). It is measured
 * end-to-end: the driver's device stamps `client_sent_at`, the backend echoes it in the
 * WebSocket message, and this page subtracts it from the arrival time.
 */
const LATENCY_TARGET_MS = 1500;

export default function Analytics() {
  const latencies = useStore((s) => s.latencies);
  const isAdmin = useStore((s) => s.user?.role) === "admin";
  const [data, setData] = useState(null);
  const [audit, setAudit] = useState([]);
  const [error, setError] = useState(null);

  async function load() {
    try {
      setData(await statsApi.dashboard());
      if (isAdmin) setAudit(await statsApi.audit(25));
      setError(null);
    } catch (err) {
      setError(err.message);
    }
  }

  useEffect(() => {
    load();
    const t = setInterval(load, 15000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAdmin]);

  const sorted = [...latencies].sort((a, b) => a - b);
  const avg = sorted.length
    ? Math.round(sorted.reduce((a, b) => a + b, 0) / sorted.length) : null;
  const p = (q) => (sorted.length
    ? sorted[Math.min(sorted.length - 1, Math.ceil((q / 100) * sorted.length) - 1)] : null);

  return (
    <div style={styles.page}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center",
                    marginBottom: 18 }}>
        <h2 style={{ ...styles.h2, margin: 0 }}>Thống kê hệ thống</h2>
        <button onClick={load} style={styles.btnGhost}>Tải lại</button>
      </div>

      {error && <div style={errBox}>{error}</div>}
      {!data && !error && <div style={{ color: c.muted }}>Đang tải…</div>}

      {data && (
        <>
          <Row>
            <Tile label="Tổng số ca" value={data.emergencies.total} />
            <Tile label="Đang chờ điều phối" value={data.emergencies.waiting}
                  color={data.emergencies.waiting > 0 ? c.primary : c.green} />
            <Tile label="Đang xử lý" value={data.emergencies.active} color={c.blue} />
            <Tile label="Xe sẵn sàng"
                  value={`${data.ambulances.available}/${data.ambulances.total}`}
                  color={data.ambulances.available > 0 ? c.green : c.primary} />
          </Row>

          <Row>
            <Tile label="Thời gian phản hồi TB"
                  sub={`SOS → tới hiện trường · n=${data.response_time_s.samples}`}
                  value={fmtDuration(data.response_time_s.avg)} color={c.green} />
            <Tile label="Nhanh nhất / chậm nhất"
                  value={`${fmtDuration(data.response_time_s.min)} / ${fmtDuration(data.response_time_s.max)}`} />
            <Tile label="Điều phối dưới 30s"
                  sub={`n=${data.dispatch_time_s.samples}`}
                  value={data.dispatch_time_s.under_30s_pct != null
                    ? `${data.dispatch_time_s.under_30s_pct}%` : "—"}
                  color={(data.dispatch_time_s.under_30s_pct ?? 0) >= 90 ? c.green : c.amber} />
            <Tile label="Đánh giá trung bình"
                  sub={`${data.rating.count} đánh giá`}
                  value={data.rating.avg != null ? `${data.rating.avg} ★` : "—"}
                  color={c.amber} />
          </Row>

          {/* ------------------------------------------------- the NFR panel */}
          <div style={{ ...styles.card, marginBottom: 18 }}>
            <div style={{ display: "flex", justifyContent: "space-between",
                          alignItems: "baseline", marginBottom: 4 }}>
              <h3 style={{ margin: 0, fontSize: 15 }}>
                Độ trễ cập nhật vị trí (đo end-to-end tại trình duyệt này)
              </h3>
              <span style={{ fontSize: 12, color: c.muted }}>
                Mục tiêu dự án: trung bình &lt; {LATENCY_TARGET_MS} ms
              </span>
            </div>
            <div style={{ fontSize: 12, color: c.dim, marginBottom: 14 }}>
              Tính từ lúc thiết bị tài xế đóng dấu <code>client_sent_at</code> đến lúc
              marker nhận được message qua WebSocket. Mẫu được thu khi có xe đang phát GPS.
            </div>
            {sorted.length === 0 ? (
              <div style={{ color: c.muted, fontSize: 13 }}>
                Chưa có mẫu nào. Cho một xe phát GPS (app tài xế bật trực, hoặc chạy
                <code> python tools/gps_simulator.py</code>) rồi quay lại trang này.
              </div>
            ) : (
              <>
                <Row gap={14}>
                  <Tile label="Trung bình" value={`${avg} ms`}
                        color={avg < LATENCY_TARGET_MS ? c.green : c.primary} />
                  <Tile label="p50" value={`${p(50)} ms`} />
                  <Tile label="p95" value={`${p(95)} ms`}
                        color={p(95) < LATENCY_TARGET_MS ? c.green : c.amber} />
                  <Tile label="Lớn nhất" value={`${sorted[sorted.length - 1]} ms`} />
                  <Tile label="Số mẫu" value={sorted.length} />
                </Row>
                <div style={{ marginTop: 12 }}>
                  <div style={{ height: 10, background: c.bg, borderRadius: 5,
                                overflow: "hidden" }}>
                    <div style={{
                      height: "100%",
                      width: `${Math.min(100, (avg / LATENCY_TARGET_MS) * 100)}%`,
                      background: avg < LATENCY_TARGET_MS ? c.green : c.primary,
                    }} />
                  </div>
                  <div style={{ fontSize: 12, marginTop: 7,
                                color: avg < LATENCY_TARGET_MS ? c.green : c.primary }}>
                    {avg < LATENCY_TARGET_MS
                      ? `ĐẠT — trung bình ${avg} ms, bằng ${Math.round((avg / LATENCY_TARGET_MS) * 100)}% ngưỡng cho phép`
                      : `CHƯA ĐẠT — trung bình ${avg} ms, vượt ngưỡng ${LATENCY_TARGET_MS} ms`}
                  </div>
                </div>
              </>
            )}
          </div>

          <div style={{ display: "flex", gap: 18, flexWrap: "wrap" }}>
            <div style={{ ...styles.card, flex: "1 1 330px" }}>
              <h3 style={{ margin: "0 0 14px", fontSize: 15 }}>Trạng thái đội xe</h3>
              {Object.entries(data.ambulances.by_status).map(([k, v]) => (
                <Bar key={k} label={STATUS_LABEL[k] || k} value={v}
                     total={data.ambulances.total} color={STATUS_COLOR[k] || c.dim} />
              ))}
            </div>
            <div style={{ ...styles.card, flex: "1 1 330px" }}>
              <h3 style={{ margin: "0 0 14px", fontSize: 15 }}>Trạng thái ca cấp cứu</h3>
              {Object.entries(data.emergencies.by_status).map(([k, v]) => (
                <Bar key={k} label={k} value={v} total={data.emergencies.total}
                     color={k === "COMPLETED" ? c.green : k === "CANCELLED" ? c.dim : c.amber} />
              ))}
              <div style={{ marginTop: 14, fontSize: 13, color: c.muted }}>
                Chuyến hoàn tất: <b style={{ color: c.text }}>{data.trips.completed}</b> ·
                Tài xế nhận: <b style={{ color: c.text }}>{data.trips.accepted}</b> ·
                Từ chối/thu hồi: <b style={{ color: c.text }}>{data.trips.rejected}</b>
              </div>
              <div style={{ marginTop: 6, fontSize: 13, color: c.muted }}>
                Sự kiện 24h qua: <b style={{ color: c.text }}>{data.events_last_24h}</b>
              </div>
            </div>
          </div>

          {isAdmin && audit.length > 0 && (
            <div style={{ ...styles.card, marginTop: 18 }}>
              <h3 style={{ margin: "0 0 12px", fontSize: 15 }}>Audit log (25 sự kiện mới nhất)</h3>
              <div style={{ maxHeight: 280, overflow: "auto" }}>
                {audit.map((a) => (
                  <div key={a.id} style={{ display: "flex", gap: 12, padding: "6px 0",
                                           borderBottom: `1px solid ${c.border}`,
                                           fontSize: 12 }}>
                    <span style={{ color: c.dim, width: 125, flexShrink: 0 }}>
                      {fmtDateTime(a.created_at)}
                    </span>
                    <span style={{ color: c.text, width: 200, flexShrink: 0, fontWeight: 600 }}>
                      {a.event_type}
                    </span>
                    <span style={{ color: c.muted, overflow: "hidden",
                                   textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {JSON.stringify(a.payload)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function Row({ children, gap = 16 }) {
  return (
    <div style={{ display: "flex", gap, marginBottom: 16, flexWrap: "wrap" }}>{children}</div>
  );
}

function Tile({ label, value, sub, color }) {
  return (
    <div style={{ ...styles.card, flex: "1 1 170px", minWidth: 150 }}>
      <div style={{ color: c.muted, fontSize: 12 }}>{label}</div>
      <div style={{ fontSize: 24, fontWeight: 700, marginTop: 5, color: color || c.text }}>
        {value ?? "—"}
      </div>
      {sub && <div style={{ color: c.dim, fontSize: 11, marginTop: 3 }}>{sub}</div>}
    </div>
  );
}

function Bar({ label, value, total, color }) {
  const pct = total ? Math.round((value / total) * 100) : 0;
  return (
    <div style={{ marginBottom: 10 }}>
      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13,
                    marginBottom: 4 }}>
        <span>{label}</span>
        <span style={{ color: c.muted }}>{value} ({pct}%)</span>
      </div>
      <div style={{ height: 7, background: c.bg, borderRadius: 4, overflow: "hidden" }}>
        <div style={{ height: "100%", width: `${pct}%`, background: color }} />
      </div>
    </div>
  );
}

const errBox = {
  background: "#450a0a", border: "1px solid #7f1d1d", color: "#fecaca",
  padding: "9px 12px", borderRadius: 6, fontSize: 13, marginBottom: 14,
};
