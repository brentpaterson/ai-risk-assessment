/**
 * AI Risk Assessment - Inbound Response Extractor (Main World)
 * Recursively extracts assistant response text from SSE chunks, JSON-patch deltas, and standard JSON objects.
 */

const AIRiskResponseExtractor = {
  /**
   * Extracts clean assistant response text from a parsed JSON payload.
   */
  extract(obj) {
    if (!obj || typeof obj !== "object") return "";

    // 1. JSON Patch array or single patch
    if (obj.o === "patch") {
      if (Array.isArray(obj.v)) {
        let patchText = "";
        for (const patch of obj.v) {
          if (typeof patch.v === "string") {
            const p = patch.p || "";
            if (!p.includes("/status") && !p.includes("/metadata") && !p.includes("/weight") && !p.includes("/recipient")) {
              patchText += patch.v;
            }
          }
        }
        if (patchText) return patchText;
      } else if (typeof obj.v === "string") {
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
      return obj.v;
    }
    if (typeof obj.delta === "string") return obj.delta;
    if (typeof obj.delta?.text === "string") return obj.delta.text;
    if (typeof obj.d === "string") return obj.d;

    // 4. Direct string properties
    if (typeof obj.response === "string") return obj.response.trim();
    if (typeof obj.text === "string") return obj.text.trim();
    if (typeof obj.completion === "string") return obj.completion.trim();
    if (typeof obj.output === "string") return obj.output.trim();

    return "";
  }
};

