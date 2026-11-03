/**
 * AI Risk Assessment - Network Event Bridge (Content Script)
 * Listens for window postMessage events dispatched from the Main World network & file interceptors.
 */

const AIRiskNetworkBridge = {
  lastNetworkPromptCaptured: "",
  lastCapturedTime: 0,
  stagedFilesSnapshot: [],

  /**
   * Returns and clears the latest staged files snapshot for DOM fallback capture.
   */
  consumeStagedFilesSnapshot() {
    const copy = Array.isArray(this.stagedFilesSnapshot) ? [...this.stagedFilesSnapshot] : [];
    this.stagedFilesSnapshot = [];
    return copy;
  },

  /**
   * Requests Main World to resolve any downloadable file links on the latest assistant DOM turn
   * (used only when network stream fell back to DOM response monitoring).
   */
  requestDOMResponseFiles(timeoutMs = 3000) {
    return new Promise((resolve) => {
      const requestId = `dom_files_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      let settled = false;

      const onMessage = (event) => {
        if (
          event.source === window &&
          event.data?.type === "AI_RISK_DOM_RESPONSE_FILES_RESULT" &&
          event.data.requestId === requestId
        ) {
          settled = true;
          window.removeEventListener("message", onMessage);
          resolve(Array.isArray(event.data.files) ? event.data.files : []);
        }
      };

      window.addEventListener("message", onMessage);
      window.postMessage({ type: "AI_RISK_RESOLVE_DOM_RESPONSE_FILES", requestId }, "*");

      setTimeout(() => {
        if (!settled) {
          settled = true;
          window.removeEventListener("message", onMessage);
          resolve([]);
        }
      }, timeoutMs);
    });
  },

  /**
   * Attaches the postMessage event listener.
   */
  attach(adapter, callbacks) {
    const {
      onNetworkPrompt,
      onStreamHandoff,
      onNetworkResponsePending,
      onNetworkResponse
    } = callbacks;

    window.addEventListener("message", (event) => {
      if (event.source !== window || !event.data?.type) return;

      // 0. Live Staged File Snapshot from Main World File Interceptor
      if (event.data.type === "AI_RISK_STAGED_FILES_SYNC") {
        this.stagedFilesSnapshot = Array.isArray(event.data.files) ? event.data.files : [];
        return;
      }

      // 1. Outbound Prompt (+ Attached Files) from Fetch Interceptor
      if (event.data.type === "AI_RISK_NETWORK_PROMPT" && event.data.payload) {
        const payload = event.data.payload;
        this.lastNetworkPromptCaptured = payload.prompt || "";
        this.lastCapturedTime = Date.now();
        this.stagedFilesSnapshot = [];

        if (typeof onNetworkPrompt === "function") {
          onNetworkPrompt(payload);
        }
        return;
      }

      // 2. Stream Handoff Event (e.g. Pro / Thinking models)
      if (event.data.type === "AI_RISK_STREAM_HANDOFF" && event.data.payload) {
        const payload = event.data.payload;
        if (typeof onStreamHandoff === "function") {
          onStreamHandoff(payload);
        }
        return;
      }

      // 3. Network stream finished text and is resolving any response file attachments
      if (event.data.type === "AI_RISK_NETWORK_RESPONSE_PENDING") {
        if (typeof onNetworkResponsePending === "function") {
          onNetworkResponsePending();
        }
        return;
      }

      // 4. Final Inbound Response (+ Generated Files) from Network/WebSocket stream
      if (event.data.type === "AI_RISK_NETWORK_RESPONSE" && event.data.payload) {
        const payload = event.data.payload;
        const hasText = Boolean(payload.response && payload.response.length > 0);
        const hasFiles = Array.isArray(payload.files) && payload.files.length > 0;
        if ((hasText || hasFiles) && typeof onNetworkResponse === "function") {
          onNetworkResponse(payload);
        }
      }
    });
  }
};
