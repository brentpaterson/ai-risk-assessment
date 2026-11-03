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
   * Attaches the postMessage event listener.
   */
  attach(adapter, callbacks) {
    const { onNetworkPrompt, onStreamHandoff, onNetworkResponse } = callbacks;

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
      }

      // 2. Stream Handoff Event (e.g. Pro / Thinking models)
      if (event.data.type === "AI_RISK_STREAM_HANDOFF" && event.data.payload) {
        const payload = event.data.payload;
        if (typeof onStreamHandoff === "function") {
          onStreamHandoff(payload);
        }
      }

      // 3. Final Inbound Response from Network/WebSocket stream
      if (event.data.type === "AI_RISK_NETWORK_RESPONSE" && event.data.payload) {
        if (event.data.payload.response && event.data.payload.response.length > 0) {
          const payload = event.data.payload;
          if (typeof onNetworkResponse === "function") {
            onNetworkResponse(payload);
          }
        }
      }
    });
  }
};
