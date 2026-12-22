/**
 * REST client for the SmartEMS backend.
 *
 * The token is read from the store on every call rather than captured once, so a login or
 * a logout takes effect immediately. A 401 means the session died (expired token, backend
 * restarted with a new SECRET_KEY) - the client clears the session so the router sends the
 * user back to the login page instead of leaving a half-broken screen behind.
 */
import { useStore } from "../store";

const API = import.meta.env.VITE_API_URL || "http://localhost:8000/api/v1";

export class ApiError extends Error {
  constructor(status, detail) {
    super(detail || `HTTP ${status}`);
    this.name = "ApiError";
    this.status = status;
  }
}

async function parseError(res) {
  try {
    const body = await res.json();
    if (typeof body.detail === "string") return body.detail;
    // FastAPI validation errors come back as a list of {loc, msg}
    if (Array.isArray(body.detail)) {
      return body.detail.map((d) => `${d.loc?.slice(1).join(".")}: ${d.msg}`).join("; ");
    }
  } catch {
    // not JSON
  }
  return res.statusText;
}

export async function api(path, { method = "GET", body, signal } = {}) {
  const token = useStore.getState().token;
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal,
  });
  if (res.status === 401 && token) {
    useStore.getState().logout();
    throw new ApiError(401, "Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại");
  }
  if (!res.ok) throw new ApiError(res.status, await parseError(res));
  return res.status === 204 ? null : res.json();
}

/** The backend uses OAuth2 password flow, so login is form-encoded, not JSON. */
export async function login(email, password) {
  const res = await fetch(`${API}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ username: email, password }),
  });
  if (!res.ok) {
    throw new ApiError(res.status,
      res.status === 401 ? "Email hoặc mật khẩu không đúng" : await parseError(res));
  }
  return res.json();
}

export const auth = {
  login,
  me: () => api("/auth/me"),
};

export const emergencies = {
  list: (status) => api(`/emergencies${status ? `?status=${status}` : ""}`),
  get: (id) => api(`/emergencies/${id}`),
  recommendations: (id) => api(`/emergencies/${id}/recommendations`),
  cancel: (id) => api(`/emergencies/${id}`, { method: "DELETE" }),
  /** Caller asked to cancel after a driver accepted: approve stands the ambulance down. */
  resolveCancel: (id, approve, note) =>
    api(`/emergencies/${id}/cancel-request/resolve`, { method: "POST", body: { approve, note } }),
};

export const dispatches = {
  list: () => api("/dispatch"),
  confirm: (emergency_id, ambulance_id, score) =>
    api("/dispatch", { method: "POST", body: { emergency_id, ambulance_id, score } }),
  auto: (emergency_id) => api(`/dispatch/auto/${emergency_id}`, { method: "POST" }),
  cancel: (id) => api(`/dispatch/${id}/cancel`, { method: "POST" }),
};

export const ambulances = {
  list: (status) => api(`/ambulances${status ? `?status=${status}` : ""}`),
  create: (data) => api("/ambulances", { method: "POST", body: data }),
  update: (id, data) => api(`/ambulances/${id}`, { method: "PATCH", body: data }),
  remove: (id) => api(`/ambulances/${id}`, { method: "DELETE" }),
  track: (id, limit = 200) => api(`/ambulances/${id}/track?limit=${limit}`),
};

export const hospitals = {
  list: (near) => api(`/hospitals${near ? `?near=${near}` : ""}`),
  create: (data) => api("/hospitals", { method: "POST", body: data }),
  update: (id, data) => api(`/hospitals/${id}`, { method: "PATCH", body: data }),
  remove: (id) => api(`/hospitals/${id}`, { method: "DELETE" }),
};

export const stations = {
  list: (near) => api(`/stations${near ? `?near=${near}` : ""}`),
  create: (data) => api("/stations", { method: "POST", body: data }),
  update: (id, data) => api(`/stations/${id}`, { method: "PATCH", body: data }),
  remove: (id) => api(`/stations/${id}`, { method: "DELETE" }),
};

export const users = {
  list: (role) => api(`/users${role ? `?role=${role}` : ""}`),
  create: (data) => api("/users", { method: "POST", body: data }),
  update: (id, data) => api(`/users/${id}`, { method: "PATCH", body: data }),
  assignAmbulance: (id, ambulance_id) =>
    api(`/users/${id}/ambulance`, { method: "PUT", body: { ambulance_id } }),
  deactivate: (id) => api(`/users/${id}`, { method: "DELETE" }),
};

export const stats = {
  dashboard: () => api("/stats/dashboard"),
  audit: (limit = 100) => api(`/stats/audit?limit=${limit}`),
};

export const routing = {
  status: () => api("/routing/status"),
  route: (origin, destination) =>
    api(`/routing/route?origin=${origin}&destination=${destination}`),
};
