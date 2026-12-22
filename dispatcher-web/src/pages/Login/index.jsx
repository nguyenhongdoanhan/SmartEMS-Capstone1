import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { auth } from "../../services/api";
import { useStore } from "../../store";
import { c, styles } from "../../theme";

/**
 * Real login. Only dispatchers and admins belong in this console - a caller or driver
 * account authenticates fine but would hit 403 on every screen, so it is refused here
 * with an explanation instead of being let in to a broken dashboard.
 */
const CONSOLE_ROLES = ["dispatcher", "admin"];

export default function Login() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const setSession = useStore((s) => s.setSession);
  const navigate = useNavigate();

  async function submit(e) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const token = await auth.login(email.trim(), password);
      setSession(token.access_token, null);        // token first so /auth/me is authorised
      const user = await auth.me();
      if (!CONSOLE_ROLES.includes(user.role)) {
        useStore.getState().logout();
        setError(`Tài khoản này là "${user.role}". Trang điều phối chỉ dành cho ` +
                 `dispatcher và admin.`);
        return;
      }
      setSession(token.access_token, user);
      navigate("/", { replace: true });
    } catch (err) {
      setError(err.message || "Đăng nhập thất bại");
      useStore.getState().logout();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={wrap}>
      <form onSubmit={submit} style={box}>
        <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 6 }}>
          <div style={logo}>+</div>
          <div>
            <div style={{ fontSize: 22, fontWeight: 700 }}>
              Smart<span style={{ color: c.primary }}>EMS</span>
            </div>
            <div style={{ color: c.muted, fontSize: 13 }}>Dispatcher Console</div>
          </div>
        </div>

        <div>
          <label style={styles.label} htmlFor="email">Email</label>
          <input id="email" style={styles.input} value={email} autoComplete="username"
                 onChange={(e) => setEmail(e.target.value)}
                 placeholder="dispatcher@smartems.local" required />
        </div>
        <div>
          <label style={styles.label} htmlFor="password">Mật khẩu</label>
          <input id="password" style={styles.input} type="password" value={password}
                 autoComplete="current-password"
                 onChange={(e) => setPassword(e.target.value)} required />
        </div>

        {error && <div style={errBox} role="alert">{error}</div>}

        <button type="submit" style={{ ...styles.btn, width: "100%", padding: 11,
                                       opacity: busy ? 0.6 : 1 }} disabled={busy}>
          {busy ? "Đang đăng nhập..." : "Đăng nhập"}
        </button>

        <div style={{ color: c.dim, fontSize: 12, textAlign: "center", lineHeight: 1.7 }}>
          Dữ liệu mẫu học thuật · Không thay thế dịch vụ 115
        </div>
      </form>
    </div>
  );
}

const wrap = {
  minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center",
  background: c.bg, color: c.text, fontFamily: "Inter, system-ui, sans-serif", padding: 20,
};
const box = {
  width: 380, background: c.panel, border: `1px solid ${c.border}`, borderRadius: 12,
  padding: 28, display: "flex", flexDirection: "column", gap: 16,
};
const logo = {
  width: 44, height: 44, borderRadius: 10, background: c.primary, color: "#fff",
  display: "flex", alignItems: "center", justifyContent: "center",
  fontSize: 30, fontWeight: 700, lineHeight: 1,
};
const errBox = {
  background: "#450a0a", border: "1px solid #7f1d1d", color: "#fecaca",
  padding: "10px 12px", borderRadius: 6, fontSize: 13, lineHeight: 1.5,
};
