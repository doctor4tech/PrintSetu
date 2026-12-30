/* PrintSetu Zero-Dependency Realtime Broadcast Client
 * Connects via standard WebSocket (Phoenix protocol v1) with heartbeat,
 * exponential backoff, visibility/online recovery, and graceful polling fallback.
 * Receives zero-PII invalidation signals only; portals re-fetch via authenticated APIs.
 */
(function () {
  "use strict";

  const HEARTBEAT_MS = 25000;
  const BACKOFF_MS = [2000, 4000, 8000, 16000, 30000];

  function toWsUrl(baseUrl, anonKey) {
    const clean = String(baseUrl || "").trim().replace(/\/+$/, "");
    if (!clean || !anonKey) return "";
    const wsBase = clean.replace(/^https:\/\//i, "wss://").replace(/^http:\/\//i, "ws://");
    return `${wsBase}/realtime/v1/websocket?apikey=${encodeURIComponent(String(anonKey).trim())}&vsn=1.0.0`;
  }

  function connect(opts) {
    const options = opts || {};
    const topic = String(options.topic || "").trim();
    const eventName = String(options.event || "order_update").trim();
    const onMessage = typeof options.onMessage === "function" ? options.onMessage : () => {};
    const onStatus = typeof options.onStatus === "function" ? options.onStatus : () => {};
    const wsUrl = toWsUrl(options.url, options.anonKey);

    let ws = null;
    let hbTimer = null;
    let retryTimer = null;
    let retryCount = 0;
    let refSeq = 1;
    let joinRef = null;
    let closed = false;
    let state = "fallback";

    const setState = (next) => {
      if (state === next) return;
      state = next;
      try { onStatus(next); } catch {}
    };

    if (!wsUrl || !topic || typeof WebSocket === "undefined") {
      setState("fallback");
      return { close: () => {}, getState: () => state };
    }

    const clearTimers = () => {
      if (hbTimer) { clearInterval(hbTimer); hbTimer = null; }
      if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
    };

    const scheduleReconnect = (delayOverride) => {
      if (closed || retryTimer) return;
      const delay = typeof delayOverride === "number"
        ? delayOverride
        : BACKOFF_MS[Math.min(retryCount, BACKOFF_MS.length - 1)];
      retryCount = Math.min(retryCount + 1, BACKOFF_MS.length);
      retryTimer = setTimeout(() => {
        retryTimer = null;
        openSocket();
      }, delay);
    };

    const sendFrame = (frame) => {
      if (!ws || ws.readyState !== 1) return false;
      try {
        ws.send(JSON.stringify(frame));
        return true;
      } catch {
        return false;
      }
    };

    const openSocket = () => {
      if (closed) return;
      if (ws) {
        try { ws.onopen = ws.onmessage = ws.onerror = ws.onclose = null; ws.close(); } catch {}
        ws = null;
      }
      clearTimers();
      setState("connecting");
      let sock;
      try {
        sock = new WebSocket(wsUrl);
      } catch {
        setState("fallback");
        scheduleReconnect();
        return;
      }
      ws = sock;
      const fullTopic = topic.startsWith("realtime:") ? topic : `realtime:${topic}`;

      sock.onopen = () => {
        if (closed || sock !== ws) return;
        joinRef = String(refSeq++);
        sendFrame({
          topic: fullTopic,
          event: "phx_join",
          payload: {
            config: {
              broadcast: { self: false, ack: false },
              presence: { key: "" },
            },
          },
          ref: joinRef,
        });
        hbTimer = setInterval(() => {
          sendFrame({ topic: "phoenix", event: "heartbeat", payload: {}, ref: String(refSeq++) });
        }, HEARTBEAT_MS);
      };

      sock.onmessage = (ev) => {
        if (closed || sock !== ws) return;
        let msg;
        try { msg = JSON.parse(String(ev.data || "")); } catch { return; }
        if (!msg || typeof msg !== "object") return;
        if (msg.event === "phx_reply" && msg.ref === joinRef) {
          if (msg.payload && msg.payload.status === "ok") {
            retryCount = 0;
            setState("live");
          } else {
            setState("fallback");
          }
          return;
        }
        if (msg.event === "broadcast" && msg.topic === fullTopic) {
          const inner = msg.payload || {};
          if (!eventName || inner.event === eventName) {
            try { onMessage(inner.payload || {}, inner.event || eventName); } catch {}
          }
          return;
        }
        if (msg.event === "phx_error" || msg.event === "phx_close") {
          setState("fallback");
        }
      };

      sock.onerror = () => {
        if (closed || sock !== ws) return;
        setState("fallback");
      };

      sock.onclose = () => {
        if (closed || sock !== ws) return;
        if (hbTimer) { clearInterval(hbTimer); hbTimer = null; }
        setState("fallback");
        scheduleReconnect();
      };
    };

    const onOnline = () => {
      if (closed || state === "live") return;
      retryCount = 0;
      if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
      openSocket();
    };

    const onVisibility = () => {
      if (closed || document.visibilityState !== "visible") return;
      if (!ws || ws.readyState === 2 || ws.readyState === 3) {
        onOnline();
      }
    };

    if (typeof window !== "undefined") window.addEventListener("online", onOnline);
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisibility);

    openSocket();

    return {
      getState: () => state,
      close: () => {
        if (closed) return;
        closed = true;
        clearTimers();
        if (typeof window !== "undefined") window.removeEventListener("online", onOnline);
        if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisibility);
        if (ws) {
          try { ws.onopen = ws.onmessage = ws.onerror = ws.onclose = null; ws.close(); } catch {}
          ws = null;
        }
        state = "fallback";
      },
    };
  }

  window.PrintSetuRealtime = { connect, toWsUrl };
})();
