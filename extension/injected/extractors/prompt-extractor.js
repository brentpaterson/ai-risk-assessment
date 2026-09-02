/**
 * AI Risk Assessment - Outbound Prompt Extractor (Main World)
 * Parses prompt text from diverse LLM request JSON schemas (ChatGPT, Claude, Gemini, standard LLMs).
 */

const AIRiskPromptExtractor = {
  /**
   * Helper to safely extract prompt text from diverse LLM request JSON schemas.
   */
  extract(requestData) {
    if (!requestData || typeof requestData !== "object") return "";

    // 1. ChatGPT Schema: messages[...].content.parts
    if (Array.isArray(requestData.messages)) {
      for (let i = requestData.messages.length - 1; i >= 0; i--) {
        const msg = requestData.messages[i];
        if (msg.author?.role === "user" || msg.role === "user" || !msg.author) {
          if (Array.isArray(msg.content?.parts)) {
            const joined = msg.content.parts.filter((p) => typeof p === "string").join("\n").trim();
            if (joined) return joined;
          }
          if (typeof msg.content === "string" && msg.content.trim()) {
            return msg.content.trim();
          }
        }
      }
    }

    // 2. Claude / Standard LLM Schemas
    if (typeof requestData.prompt === "string") return requestData.prompt.trim();
    if (typeof requestData.input === "string") return requestData.input.trim();
    if (Array.isArray(requestData.input) && typeof requestData.input[0] === "string") {
      return requestData.input.join("\n").trim();
    }

    return "";
  }
};

