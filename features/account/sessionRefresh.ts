export const SESSION_CHANNEL = "brenvio:cabinet-session";
export const REFRESH_SESSIONS = "refresh-sessions";

// Send an invalidation only. Each receiving tab verifies its own cookie with /me.
export function notifySessionChange() {
  try {
    const channel = new BroadcastChannel(SESSION_CHANNEL);
    try { channel.postMessage(REFRESH_SESSIONS); }
    finally { channel.close(); }
  } catch {
    // The local change still invalidates the settings view without BroadcastChannel.
    window.dispatchEvent(new Event(REFRESH_SESSIONS));
  }
}
