/**
 * AI Risk Assessment - Network Event Bridge (Content Script)
 * Listens for window postMessage events dispatched from the Main World network interceptor.
 */

const AIRiskNetworkBridge = {
  lastNetworkPromptCaptured: "",
  lastCapturedTime: 0,

  /**
   * Attaches the postMessage event listener.
   */
  attach(adapter, callbacks) {
    const { onNetworkPrompt, onStreamHandoff, onNetworkResponse } = callbacks;

    window.addEventListener("message", (event) => {
      if (event.source !== window || !event.data?.type) return;

      // 1. Inbound Outbound Prompt from Fetch Interceptor
      if (event.data.type === "AI_RISK_NETWORK_PROMPT" && event.data.payload) {
        const payload = event.data.payload;
        this.lastNetworkPromptCaptured = payload.prompt || "";
        this.lastCapturedTime = Date.now();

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

