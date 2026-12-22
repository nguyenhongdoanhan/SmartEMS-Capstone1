/**
 * WebSocket client with reconnect-with-backoff and a heartbeat.
 *
 * The project plan lists "real-time WebSocket communication failure" as risk R2 with
 * EXTREME impact, and promises connection monitoring, reconnection and heartbeats as the
 * mitigation. This is that mitigation:
 *
 *   - reconnect with exponential backoff, capped, so a backend restart recovers by itself
 *   - a 4401 close (bad/expired token) is NOT retried: it would loop forever
 *   - a ping every 20 s; if no pong comes back within 10 s the socket is treated as dead
 *     even though the OS still believes it is open (the classic half-open connection)
 */
const PING_INTERVAL_MS = 20000;
const PONG_TIMEOUT_MS = 10000;
const BACKOFF_MS = [1000, 2000, 4000, 8000, 15000, 30000];

export function connectSocket(token, onMessage, onStatus) {
  const base = import.meta.env.VITE_WS_URL || "ws://localhost:8000/ws";
  let ws = null;
  let attempt = 0;
  let closedByUs = false;
  let pingTimer = null;
  let pongTimer = null;

  const status = (s) => onStatus && onStatus(s);

  function clearTimers() {
    if (pingTimer) clearInterval(pingTimer);
    if (pongTimer) clearTimeout(pongTimer);
    pingTimer = pongTimer = null;
  }

  function heartbeat() {
    clearTimers();
    pingTimer = setInterval(() => {
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      try {
        ws.send("ping");
      } catch {
        return;
      }
      // No pong in time means the connection is half-open: drop it so onclose fires
      // and the backoff loop reconnects.
      pongTimer = setTimeout(() => {
        try {
          ws.close();
        } catch {
          // already gone
        }
      }, PONG_TIMEOUT_MS);
    }, PING_INTERVAL_MS);
  }

  function open() {
    status(attempt === 0 ? "connecting" : "reconnecting");
    ws = new WebSocket(`${base}?token=${encodeURIComponent(token)}`);

    ws.onopen = () => {
      attempt = 0;
      status("connected");
      heartbeat();
    };

    ws.onmessage = (event) => {
      let data;
      try {
        data = JSON.parse(event.data);
      } catch {
        return; // not JSON - ignore rather than crash the console
      }
      if (data.type === "pong") {
        if (pongTimer) clearTimeout(pongTimer);
        pongTimer = null;
        return;
      }
      onMessage(data);
    };

    ws.onerror = () => {
      // onclose always follows, so the reconnect is handled there.
    };

    ws.onclose = (event) => {
      clearTimers();
      if (closedByUs) return status("closed");
      if (event.code === 4401) return status("unauthorized");
      const delay = BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length - 1)];
      attempt += 1;
      status("reconnecting");
      setTimeout(() => {
        if (!closedByUs) open();
      }, delay);
    };
  }

  open();

  return {
    close() {
      closedByUs = true;
      clearTimers();
      try {
        ws && ws.close();
      } catch {
        // already closed
      }
    },
  };
}
