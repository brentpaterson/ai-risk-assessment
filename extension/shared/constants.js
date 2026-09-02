/**
 * AI Risk Assessment - Shared Constants
 * Shared event types and constant identifiers across all extension execution contexts.
 */

const AI_RISK_EVENTS = {
  // Main World <-> Isolated World postMessage events
  NETWORK_PROMPT: "AI_RISK_NETWORK_PROMPT",
  NETWORK_RESPONSE: "AI_RISK_NETWORK_RESPONSE",
  STREAM_HANDOFF: "AI_RISK_STREAM_HANDOFF",

  // Isolated World <-> Background runtime messages
  PROMPT_INTERCEPTED: "PROMPT_INTERCEPTED",
  RESPONSE_INTERCEPTED: "RESPONSE_INTERCEPTED",
  DOMAIN_STATUS_CHANGED: "DOMAIN_STATUS_CHANGED"
};

if (typeof module !== "undefined" && module.exports) {
  module.exports = { AI_RISK_EVENTS };
}

