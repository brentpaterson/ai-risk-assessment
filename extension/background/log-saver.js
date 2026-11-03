/**
 * AI Risk Assessment - Log Saver (Background Worker)
 *
 * Selects the authoritative prompt/response per turn (Network Intercept over DOM)
 * and forwards each entry (including any uploaded files) via Chrome Native Messaging
 * ("com.airisk.logger") to be silently appended to a single local JSONL log file.
 */

const AIRiskLogSaver = {
  HOST_NAME: "com.airisk.logger",

  // Ephemeral in-memory state for debounce and deduplication
  pendingDomPrompt: null,
  domPromptTimer: null,
  lastSavedPromptKey: "",
  lastSavedPromptTime: 0,
  lastSavedPromptSource: "",

  pendingDomResponse: null,
  domResponseTimer: null,
  lastSavedResponseText: "",
  lastSavedResponseTime: 0,
  lastSavedResponseSource: "",

  /**
   * Computes a deduplication signature combining prompt text and attached file descriptors.
   */
  computePromptKey(payload) {
    const textPart = payload?.prompt || "";
    const filesPart = Array.isArray(payload?.files)
      ? payload.files.map((f) => `${f.filename || ""}:${f.sizeBytes || 0}`).join("|")
      : "";
    return `${textPart}::${filesPart}`;
  },

  /**
   * Builds a clean log record containing the prompt (plus any uploaded files) or response.
   */
  buildEntry(type, payload, resolvedSource) {
    const entry = {
      timestamp: payload.timestamp || new Date().toISOString(),
      type,
      platform: payload.platform || "ChatGPT",
      model: payload.model || "auto",
      source: resolvedSource,
      text: type === "prompt" ? (payload.prompt || "") : (payload.response || "")
    };

    if (type === "prompt" && Array.isArray(payload.files) && payload.files.length > 0) {
      entry.files = payload.files.map((f) => ({
        filename: String(f.filename || "unnamed_upload"),
        mimeType: String(f.mimeType || "application/octet-stream"),
        sizeBytes: typeof f.sizeBytes === "number" ? f.sizeBytes : 0,
        encoding: String(f.encoding || "utf-8"),
        truncated: Boolean(f.truncated),
        content: typeof f.content === "string" ? f.content : ""
      }));
    }

    return entry;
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
   * Handles an outbound prompt event (including file-only prompts).
   * Deduplication: Only saves Network Intercept if it exists; saves DOM only if Intercept does not exist.
   */
  handlePrompt(payload) {
    const hasFiles = Array.isArray(payload?.files) && payload.files.length > 0;
    if (!payload?.prompt && !hasFiles) return;

    const now = Date.now();
    const isNetwork = payload.source === "network";
    const promptKey = this.computePromptKey(payload);

    if (isNetwork) {
      if (this.domPromptTimer) {
        clearTimeout(this.domPromptTimer);
        this.domPromptTimer = null;
        this.pendingDomPrompt = null;
      }

      if (
        this.lastSavedPromptKey === promptKey &&
        this.lastSavedPromptSource === "network" &&
        now - this.lastSavedPromptTime < 2000
      ) {
        return;
      }

      this.lastSavedPromptKey = promptKey;
      this.lastSavedPromptTime = now;
      this.lastSavedPromptSource = "network";

      this.commitEntry("prompt", payload, "network");
    } else {
      if (
        this.lastSavedPromptSource === "network" &&
        (this.lastSavedPromptKey === promptKey ||
          (payload.prompt && this.lastSavedPromptKey.startsWith(`${payload.prompt}::`))) &&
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

          this.lastSavedPromptKey = this.computePromptKey(domPayload);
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
