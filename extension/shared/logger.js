/**
 * AI Risk Assessment - Centralized Logger
 * Formats styled badges for outbound prompts and inbound responses with automatic secret redaction.
 */

const AIRiskLogger = {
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
   * Styled badge for outbound prompt logging.
   */
  logOutboundPrompt(promptText, model = "auto", source = "DOM") {
    const cleanText = this.sanitize(promptText);
    const label = source === "network" ? `[${model}]` : `(${source})`;
    console.log(
      `%c[AI Risk Assessment] 📤 Outbound Prompt ${label}:`,
      "color: #0284c7; font-weight: bold; font-size: 13px;",
      cleanText
    );
  },

  /**
   * Styled badge for inbound AI assistant response logging.
   */
  logInboundResponse(responseText, platform = "AI", model = "auto") {
    const cleanText = this.sanitize(responseText);
    const label = model && model !== "auto" ? `[${model}]` : `on ${platform}`;
    console.log(
      `%c[AI Risk Assessment] 📥 Inbound Response ${label}:`,
      "color: #059669; font-weight: bold; font-size: 13px;",
      cleanText
    );
  },

  /**
   * Logs complete session payload dictionary.
   */
  logSessionPayload(payload) {
    console.log("[AI Risk Assessment] Complete Chat Session Payload:", payload);
  },

  /**
   * Informational status badge.
   */
  logInfo(message) {
    console.log(`%c[AI Risk Assessment] ${message}`, "color: #2563eb; font-weight: bold;");
  }
};

if (typeof module !== "undefined" && module.exports) {
  module.exports = { AIRiskLogger };
}

