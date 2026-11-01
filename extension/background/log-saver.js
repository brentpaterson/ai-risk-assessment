/**
 * AI Risk Assessment - Log Saver (Background Worker)
 *
 * Selects the authoritative prompt/response per turn (Network Intercept over DOM)
 * and forwards each entry via Chrome Native Messaging ("com.airisk.logger")
 * to be silently appended to a single local JSONL log file.
 */

const AIRiskLogSaver = {
  HOST_NAME: "com.airisk.logger",

  // Ephemeral in-memory state for debounce and deduplication
  pendingDomPrompt: null,
  domPromptTimer: null,
  lastSavedPromptText: "",
  lastSavedPromptTime: 0,
  lastSavedPromptSource: "",

  pendingDomResponse: null,
  domResponseTimer: null,
  lastSavedResponseText: "",
  lastSavedResponseTime: 0,
  lastSavedResponseSource: "",

  /**
   * Builds a clean log record containing the prompt or response.
   */
  buildEntry(type, payload, resolvedSource) {
    return {
      timestamp: payload.timestamp || new Date().toISOString(),
      type,
      platform: payload.platform || "ChatGPT",
      model: payload.model || "auto",
      source: resolvedSource,
      text: type === "prompt" ? (payload.prompt || "") : (payload.response || "")
    };
  },

  /**
   * Sends a single entry to the local Native Messaging writer to append to the log file.
   */
  commitEntry(type, payload, resolvedSource) {
    const entry = this.buildEntry(type, payload, resolvedSource);
    return this.sendToNativeHost(entry);
  },

  /**
   * Dispatches the log entry over Chrome Native Messaging with zero user UI impact.
   */
  sendToNativeHost(entry) {
    if (typeof chrome === "undefined" || !chrome.runtime?.sendNativeMessage) {
      console.warn("[AIRiskLogSaver] chrome.runtime.sendNativeMessage is not available");
      return Promise.resolve({ ok: false, error: "nativeMessaging unavailable" });
    }

    return new Promise((resolve) => {
      try {
        chrome.runtime.sendNativeMessage(this.HOST_NAME, entry, (response) => {
          if (chrome.runtime.lastError) {
            console.warn(
              `[AIRiskLogSaver] Native host (${this.HOST_NAME}) error:`,
              chrome.runtime.lastError.message
            );
            resolve({ ok: false, error: chrome.runtime.lastError.message });
          } else {
            resolve(response || { ok: true });
          }
        });
      } catch (err) {
        console.error("[AIRiskLogSaver] Failed to message native host:", err);
        resolve({ ok: false, error: err.message });
      }
    });
  },

  /**
   * Handles an outbound prompt event.
   * Deduplication: Only saves Network Intercept if it exists; saves DOM only if Intercept does not exist.
   */
  handlePrompt(payload) {
    if (!payload?.prompt) return;
    const now = Date.now();
    const isNetwork = payload.source === "network";

    if (isNetwork) {
      if (this.domPromptTimer) {
        clearTimeout(this.domPromptTimer);
        this.domPromptTimer = null;
        this.pendingDomPrompt = null;
      }

      if (
        this.lastSavedPromptText === payload.prompt &&
        this.lastSavedPromptSource === "network" &&
        now - this.lastSavedPromptTime < 2000
      ) {
        return;
      }

      this.lastSavedPromptText = payload.prompt;
      this.lastSavedPromptTime = now;
      this.lastSavedPromptSource = "network";

      this.commitEntry("prompt", payload, "network");
    } else {
      if (
        this.lastSavedPromptText === payload.prompt &&
        this.lastSavedPromptSource === "network" &&
        now - this.lastSavedPromptTime < 4000
      ) {
        return;
      }

      if (this.domPromptTimer) clearTimeout(this.domPromptTimer);
      this.pendingDomPrompt = payload;

      this.domPromptTimer = setTimeout(() => {
        if (this.pendingDomPrompt) {
          const domPayload = this.pendingDomPrompt;
          this.pendingDomPrompt = null;
          this.domPromptTimer = null;

          this.lastSavedPromptText = domPayload.prompt;
          this.lastSavedPromptTime = Date.now();
          this.lastSavedPromptSource = "dom";

          this.commitEntry("prompt", domPayload, "dom");
        }
      }, 750);
    }
  },

  /**
   * Handles an inbound response event.
   * Deduplication: Only saves Network Intercept if it exists; saves DOM only if Intercept does not exist.
   */
  handleResponse(payload) {
    if (!payload?.response) return;
    const now = Date.now();
    const isNetwork = payload.source === "network";

    if (isNetwork) {
      if (this.domResponseTimer) {
        clearTimeout(this.domResponseTimer);
        this.domResponseTimer = null;
        this.pendingDomResponse = null;
      }

      if (
        this.lastSavedResponseText === payload.response &&
        this.lastSavedResponseSource === "network" &&
        now - this.lastSavedResponseTime < 3000
      ) {
        return;
      }

      this.lastSavedResponseText = payload.response;
      this.lastSavedResponseTime = now;
      this.lastSavedResponseSource = "network";

      this.commitEntry("response", payload, "network");
    } else {
      if (
        this.lastSavedResponseSource === "network" &&
        now - this.lastSavedResponseTime < 6000
      ) {
        return;
      }

      if (this.domResponseTimer) clearTimeout(this.domResponseTimer);
      this.pendingDomResponse = payload;

      this.domResponseTimer = setTimeout(() => {
        if (this.pendingDomResponse) {
          const domPayload = this.pendingDomResponse;
          this.pendingDomResponse = null;
          this.domResponseTimer = null;

          this.lastSavedResponseText = domPayload.response;
          this.lastSavedResponseTime = Date.now();
          this.lastSavedResponseSource = "dom";

          this.commitEntry("response", domPayload, "dom");
        }
      }, 1200);
    }
  }
};

if (typeof module !== "undefined" && module.exports) {
  module.exports = { AIRiskLogSaver };
}
