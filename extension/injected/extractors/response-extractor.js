/**
 * AI Risk Assessment - Inbound Response Extractor (Main World)
 * Recursively extracts assistant response text from SSE chunks, JSON-patch deltas, and standard JSON objects.
 */

const AIRiskResponseExtractor = {
  /**
   * Helper to verify if a JSON patch path is valid assistant content.
   */
  isAssistantPath(p) {
    if (!p || typeof p !== "string") return false;
    const lower = p.toLowerCase();
    if (
      lower.includes("/thought") ||
      lower.includes("/status") ||
      lower.includes("/metadata") ||
      lower.includes("/weight") ||
      lower.includes("/recipient") ||
      lower.includes("/end_turn") ||
      lower.includes("/finish")
    ) {
      return false;
    }
    return lower.includes("/parts") || lower.includes("/content") || lower.includes("/text");
  },

  /**
   * Extracts clean assistant response text from a parsed JSON payload.
   */
  extract(obj) {
    if (!obj) return "";
    if (typeof obj === "string") return obj.trim();

    // If obj is an array, iterate and collect from elements
    if (Array.isArray(obj)) {
      let combined = "";
      for (const item of obj) {
        const text = this.extract(item);
        if (text) combined += text;
      }
      return combined;
    }

    if (typeof obj !== "object") return "";

    // Unwrap nested payload containers (e.g. WebSocket messages)
    if (obj.payload && typeof obj.payload === "object") {
      const inner = this.extract(obj.payload);
      if (inner) return inner;
    }

    // Unwrap base64 body if present
    if (typeof obj.body === "string") {
      try {
        const decoded = atob(obj.body);
        const parsed = JSON.parse(decoded.startsWith("data:") ? decoded.slice(5).trim() : decoded);
        const inner = this.extract(parsed);
        if (inner) return inner;
      } catch {}
    }

    // 1. JSON Patch array (with or without o: "patch")
    if (Array.isArray(obj.v)) {
      let patchText = "";
      for (const patch of obj.v) {
        if (!patch || typeof patch !== "object") continue;
        if (typeof patch.v === "string") {
          const p = patch.p || "";
          if (this.isAssistantPath(p)) {
            patchText += patch.v;
          }
        }
      }
      if (patchText) return patchText;
    } else if (obj.o === "patch" && typeof obj.v === "string") {
      if (!obj.p || this.isAssistantPath(obj.p)) {
        return obj.v;
      }
    }

    // 2. Direct or Wrapped Assistant Message (strictly ignore user / system echoes)
    const msg = obj.message || obj.v?.message || obj.data?.message;
    if (msg) {
      const role = msg.author?.role || msg.role;
      if (role === "user" || role === "system") {
        return "";
      }
      if (Array.isArray(msg.content?.parts)) {
        const joined = msg.content.parts.filter((p) => typeof p === "string").join("\n").trim();
        if (joined) return joined;
      }
      if (typeof msg.content === "string") return msg.content.trim();
      if (typeof msg.content?.text === "string") return msg.content.text.trim();
    }

    // 3. Single Delta patch
    if (typeof obj.v === "string" && (obj.o === "append" || obj.o === "add" || obj.p)) {
      if (!obj.p || this.isAssistantPath(obj.p)) {
        return obj.v;
      }
    }
    if (typeof obj.delta === "string") return obj.delta;
    if (typeof obj.delta?.text === "string") return obj.delta.text;
    if (typeof obj.delta?.content === "string") return obj.delta.content;
    if (typeof obj.d === "string") return obj.d;

    // 4. Direct string properties
    if (typeof obj.response === "string") return obj.response.trim();
    if (typeof obj.text === "string") return obj.text.trim();
    if (typeof obj.completion === "string") return obj.completion.trim();
    if (typeof obj.output === "string") return obj.output.trim();

    return "";
  }
};

