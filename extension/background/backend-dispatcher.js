/**
 * AI Risk Assessment - Backend Dispatcher (Background Worker)
 * Forwards intercepted prompts and full chat turns to the local network backend in real time.
 *
 * PRIVACY & SECURITY NOTE:
 * Operates purely in memory (RAM). Zero prompt or response data is written to disk / chrome.storage.
 */

const AIRiskBackendDispatcher = {
  // Local network backend configuration (ready for future local LLM service)
  CONFIG: {
    ENABLED: false, // Set to true when local backend service is active
    BASE_URL: "http://localhost:8000/api",
    TIMEOUT_MS: 5000
  },

  /**
   * Forwards an intercepted outbound prompt to the risk pipeline in real time.
   * @param {Object} promptPayload - { platform, domain, prompt, model, timestamp, url }
   * @returns {Promise<{success: boolean, status: string, error?: string}>}
   */
  async dispatchPrompt(promptPayload) {
    if (!this.CONFIG.ENABLED) {
      // Ephemeral mode: payload exists only in transient memory during this event.
      return { success: true, status: "ephemeral_skipped" };
    }

    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), this.CONFIG.TIMEOUT_MS);

      const response = await fetch(`${this.CONFIG.BASE_URL}/prompts`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(promptPayload),
        signal: controller.signal
      });
      clearTimeout(timeoutId);

      return { success: response.ok, status: response.statusText };
    } catch (err) {
      console.warn("[BackendDispatcher] Failed to transmit prompt to local backend:", err.message);
      return { success: false, status: "error", error: err.message };
    }
  },

  /**
   * Forwards an intercepted complete chat session (prompt + response) to the risk pipeline in real time.
   * @param {Object} sessionPayload - { platform, domain, prompt, response, model, source, timestamp, url }
   * @returns {Promise<{success: boolean, status: string, error?: string}>}
   */
  async dispatchSession(sessionPayload) {
    if (!this.CONFIG.ENABLED) {
      // Ephemeral mode: payload exists only in transient memory during this event.
      return { success: true, status: "ephemeral_skipped" };
    }

    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), this.CONFIG.TIMEOUT_MS);

      const response = await fetch(`${this.CONFIG.BASE_URL}/sessions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(sessionPayload),
        signal: controller.signal
      });
      clearTimeout(timeoutId);

      return { success: response.ok, status: response.statusText };
    } catch (err) {
      console.warn("[BackendDispatcher] Failed to transmit session to local backend:", err.message);
      return { success: false, status: "error", error: err.message };
    }
  }
};

if (typeof module !== "undefined" && module.exports) {
  module.exports = { AIRiskBackendDispatcher };
}

