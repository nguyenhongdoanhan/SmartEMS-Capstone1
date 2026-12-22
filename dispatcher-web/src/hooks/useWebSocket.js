import { useEffect } from "react";
import { connectSocket } from "../services/socket";
import { useStore } from "../store";

/**
 * Keeps exactly one WebSocket alive for the whole session.
 *
 * Mounted once in the layout, not per page: a page change must not drop the feed and
 * reconnect, otherwise the console loses ambulance positions every time the dispatcher
 * clicks a menu item.
 */
export function useWebSocket() {
  const token = useStore((s) => s.token);

  useEffect(() => {
    if (!token) return undefined;
    const { handleMessage, setWsStatus } = useStore.getState();
    const socket = connectSocket(token, handleMessage, setWsStatus);
    return () => socket.close();
  }, [token]);
}
