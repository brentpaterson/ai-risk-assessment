/**
 * AI Risk Assessment - Centralized Logger
 * Formats styled badges for outbound prompts and inbound responses with automatic secret redaction.
 */

const AIRiskLogger = {
  enabled: false, // Default is OFF
  complexEnabled: false, // Default is OFF

  /**
   * Initializes logging state from user preferences.
   */
  async init() {
    if (typeof AIRiskLoggingConfig !== "undefined") {
      AIRiskLoggingConfig.onLoggingChanged(({ loggingEnabled, complexLoggingEnabled }) => {
        this.enabled = loggingEnabled;
        this.complexEnabled = complexLoggingEnabled;
      });
      const { loggingEnabled, complexLoggingEnabled } = await AIRiskLoggingConfig.getAllConfig();
      this.enabled = loggingEnabled;
      this.complexEnabled = complexLoggingEnabled;
    }
  },

  /**
   * Redacts sensitive JWTs, bearer tokens, and hashes from console output.
   */
  sanitize(text) {
    if (typeof text !== "string") return text;
    return text
      .replace(/eyJ[a-zA-Z0-9_-]{10,}\.[a-zA-Z0-9_-]{10,}\.[a-zA-Z0-9_-]{10,}/g, "[REDACTED_JWT]")
      .replace(/bearer\s+[a-zA-Z0-9_\-\.]{20,}/gi, "Bearer [REDACTED_TOKEN]");
  },

  /**
   * Builds a lightweight copy of payload for console display so multi-MB file contents do not freeze DevTools.
   */
  summarizePayloadForConsole(payload) {
    if (!payload || !Array.isArray(payload.files) || payload.files.length === 0) {
      return payload;
    }
    return {
      ...payload,
      files: payload.files.map((f) => ({
        filename: f.filename,
        mimeType: f.mimeType,
        sizeBytes: f.sizeBytes,
        encoding: f.encoding,
        truncated: f.truncated,
        contentPreview:
          typeof f.content === "string" && f.content.length > 200
            ? `${f.content.slice(0, 200)}... (${f.content.length} chars)`
            : f.content
      }))
    };
  },

  /**
   * Styled badge for outbound prompt logging.
   */
  logOutboundPrompt(promptText, model = "auto", source = "DOM", files = []) {
    if (!this.enabled) return;
    const cleanText = this.sanitize(promptText || "");
    const label = source === "network" ? `[${model}]` : `(${source})`;
    const fileBadge =
      Array.isArray(files) && files.length > 0
        ? ` [+${files.length} file(s): ${files.map((f) => f.filename).join(", ")}]`
        : "";
    console.log(
      `%c[AI Risk Assessment] 📤 Outbound Prompt ${label}${fileBadge}:`,
      "color: #0284c7; font-weight: bold; font-size: 13px;",
      cleanText || "(file-only prompt)"
    );
  },

  /**
   * Styled badge for inbound AI assistant response logging.
   */
  logInboundResponse(responseText, platform = "AI", model = "auto", files = []) {
    if (!this.enabled) return;
    const cleanText = this.sanitize(responseText || "");
    const label = model && model !== "auto" ? `[${model}]` : `on ${platform}`;
    const fileBadge =
      Array.isArray(files) && files.length > 0
        ? ` [+${files.length} file(s): ${files.map((f) => f.filename).join(", ")}]`
        : "";
    console.log(
      `%c[AI Risk Assessment] 📥 Inbound Response ${label}${fileBadge}:`,
      "color: #059669; font-weight: bold; font-size: 13px;",
      cleanText || "(file-only response)"
    );
  },

  /**
   * Logs outbound prompt payload dictionary.
   */
  logPromptPayload(payload) {
    if (!this.enabled) return;
    console.log("[AI Risk Assessment] Prompt Payload:", this.summarizePayloadForConsole(payload));
  },

  /**
   * Logs complete session payload dictionary.
   */
  logSessionPayload(payload) {
    if (!this.enabled) return;
    console.log(
      "[AI Risk Assessment] Complete Chat Session Payload:",
      this.summarizePayloadForConsole(payload)
    );
  },

  /**
   * Informational status badge.
   */
  logInfo(message) {
    if (!this.enabled) return;
    console.log(`%c[AI Risk Assessment] ${message}`, "color: #2563eb; font-weight: bold;");
  },

  /**
   * Verbose diagnostic / complex logging (SSE chunks, WebSocket packets, DOM checks).
   * Only outputs if BOTH console logging and complex logging are enabled.
   */
  logComplex(tag, ...args) {
    if (!this.enabled || !this.complexEnabled) return;
    console.log(`%c[Diagnostic ${tag}]`, "color: #8b5cf6; font-weight: bold;", ...args);
  }
};

// Initialize logger
AIRiskLogger.init();

if (typeof module !== "undefined" && module.exports) {
  module.exports = { AIRiskLogger };
}
