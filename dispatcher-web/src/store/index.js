/**
 * Global state for the dispatcher console.
 *
 * Live data (ambulance positions, the emergency queue) is kept here so every page sees
 * the same picture and a page change does not drop the WebSocket feed.
 *
 * Positions are deliberately NOT stored per-render-sensitive: `positions` is a plain
 * object keyed by ambulance id that the map reads imperatively. At one GPS ping per
 * ambulance per second a React re-render per ping would be wasted work and would eat
 * into the < 1.5 s latency budget.
 */
import { create } from "zustand";

const TOKEN_KEY = "smartems.token";
const USER_KEY = "smartems.user";

function restore() {
  try {
    const token = localStorage.getItem(TOKEN_KEY);
    const raw = localStorage.getItem(USER_KEY);
    return { token: token || null, user: raw ? JSON.parse(raw) : null };
  } catch {
    return { token: null, user: null };
  }
}

export const useStore = create((set, get) => ({
  ...restore(),

  /** 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'unauthorized' | 'closed' */
  wsStatus: "idle",
  /** Rolling list of the latest measured GPS latencies in ms (for the Analytics tab). */
  latencies: [],

  emergencies: [],
  ambulances: [],
  /** { [ambulance_id]: { latitude, longitude, speed, heading, eta_minutes, at } } */
  positions: {},
  /** { [emergency_id]: candidates[] } pushed by the matching engine */
  recommendations: {},
  /** Short feed of notable events for the console's activity strip. */
  activity: [],
  /** Bumped whenever a cancellation request appears / is decided, so lists reload. */
  cancelTick: 0,

  setSession: (token, user) => {
    try {
      localStorage.setItem(TOKEN_KEY, token);
      localStorage.setItem(USER_KEY, JSON.stringify(user));
    } catch {
      // private browsing - the session just will not survive a reload
    }
    set({ token, user });
  },

  logout: () => {
    try {
      localStorage.removeItem(TOKEN_KEY);
      localStorage.removeItem(USER_KEY);
    } catch {
      // ignore
    }
    set({ token: null, user: null, wsStatus: "idle", positions: {}, emergencies: [],
          ambulances: [], recommendations: {}, activity: [] });
  },

  setWsStatus: (wsStatus) => set({ wsStatus }),
  setEmergencies: (emergencies) => set({ emergencies }),
  setAmbulances: (ambulances) => set({ ambulances }),

  pushActivity: (entry) => set((s) => ({
    activity: [{ ...entry, at: entry.at || new Date().toISOString() }, ...s.activity].slice(0, 50),
  })),

  /** One WebSocket message -> state. Everything realtime funnels through here. */
  handleMessage: (msg) => {
    const s = get();
    switch (msg.type) {
      case "ambulance_position": {
        if (msg.client_sent_at) {
          const latency = Date.now() - Date.parse(msg.client_sent_at);
          if (Number.isFinite(latency) && latency >= 0 && latency < 60000) {
            set({ latencies: [...s.latencies, latency].slice(-500) });
          }
        }
        set({
          positions: {
            ...s.positions,
            [msg.ambulance_id]: {
              latitude: msg.latitude, longitude: msg.longitude,
              speed: msg.speed, heading: msg.heading,
              eta_minutes: msg.eta_minutes, distance_km: msg.distance_km,
              emergency_id: msg.emergency_id, at: msg.sent_at,
            },
          },
        });
        break;
      }
      case "new_emergency": {
        const without = s.emergencies.filter((e) => e.id !== msg.emergency_id);
        set({
          emergencies: [{
            id: msg.emergency_id, status: msg.status || "CREATED", priority: msg.priority,
            description: msg.description, address: msg.address,
            latitude: msg.latitude, longitude: msg.longitude, created_at: msg.created_at,
          }, ...without],
        });
        s.pushActivity({ kind: "sos", text: `SOS mới #${msg.emergency_id}` +
          (msg.address ? ` · ${msg.address}` : "") });
        break;
      }
      case "dispatch_recommendation": {
        set({ recommendations: { ...s.recommendations, [msg.emergency_id]: msg.candidates } });
        break;
      }
      case "trip_status": {
        const emergencies = s.emergencies.map((e) =>
          e.id === msg.emergency_id
            ? { ...e, trip_status: msg.status, trip_event: msg.event, trip_id: msg.trip_id,
                plate_number: msg.plate_number, status: statusFromEvent(msg.event, e.status) }
            : e);
        set({ emergencies });
        s.pushActivity({
          kind: "trip",
          text: `#${msg.emergency_id} ${EVENT_LABELS[msg.event] || msg.event}` +
                (msg.plate_number ? ` · ${msg.plate_number}` : ""),
        });
        break;
      }
      case "dispatch_assigned": {
        s.pushActivity({ kind: "dispatch",
          text: `Đã điều ${msg.plate_number || msg.ambulance_id} cho #${msg.emergency_id}` });
        break;
      }
      case "dispatch_rejected": {
        s.pushActivity({ kind: "reject",
          text: `Tài xế từ chối ca #${msg.emergency_id}` });
        break;
      }
      case "dispatch_expired": {
        // Offer unanswered for too long: the backend already withdrew it and re-dispatched.
        s.pushActivity({ kind: "reject",
          text: `Xe ${msg.ambulance_id} không phản hồi ca #${msg.emergency_id}, chuyển xe khác` });
        set({ cancelTick: s.cancelTick + 1 });
        break;
      }
      case "emergency_cancelled": {
        set({ cancelTick: s.cancelTick + 1,
              emergencies: s.emergencies.map((e) =>
                e.id === msg.emergency_id ? { ...e, status: "CANCELLED" } : e) });
        s.pushActivity({ kind: "cancel", text: `Ca #${msg.emergency_id} đã bị huỷ` });
        break;
      }
      case "cancel_requested": {
        // The caller wants to cancel a case a driver already accepted: a dispatcher has to
        // call back and decide. The tick makes the Emergencies page reload its list.
        set({ cancelTick: s.cancelTick + 1 });
        s.pushActivity({ kind: "cancel", text: `Người gọi xin huỷ ca #${msg.emergency_id}` +
          (msg.reason ? ` · ${msg.reason}` : "") + " — cần xác nhận" });
        break;
      }
      case "cancel_rejected": {
        set({ cancelTick: s.cancelTick + 1 });
        break;
      }
      case "reassign_offer": {
        s.pushActivity({ kind: "reassign",
          text: `Tái điều động xe đang về cho #${msg.emergency_id}` });
        break;
      }
      default:
        break;
    }
  },
}));

const EVENT_LABELS = {
  SOS_CREATED: "đã tạo yêu cầu",
  AMBULANCE_ASSIGNED: "đã phân xe",
  DRIVER_ACCEPTED: "tài xế nhận ca",
  DRIVER_EN_ROUTE: "đang tới hiện trường",
  ARRIVED_ON_SCENE: "đã tới hiện trường",
  TRANSPORTING: "đang chuyển bệnh nhân",
  AT_HOSPITAL: "đã tới bệnh viện",
  RETURNING: "đang về trạm",
  TRIP_COMPLETED: "hoàn tất",
};

/** Keep the emergency's own status column in step with the trip events we receive. */
function statusFromEvent(event, current) {
  if (event === "AMBULANCE_ASSIGNED") return "ASSIGNED";
  if (event === "TRIP_COMPLETED" || event === "RETURNING") return "COMPLETED";
  if (event) return "IN_PROGRESS";
  return current;
}

export { EVENT_LABELS };
