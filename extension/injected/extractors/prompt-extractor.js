/**
 * AI Risk Assessment - Outbound Prompt Extractor (Main World)
 * Parses prompt text and attachment metadata from diverse LLM request JSON schemas
 * (ChatGPT, Claude, Gemini, standard LLMs).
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
  },

  /**
   * Extracts attachment metadata hints from the outbound prompt request JSON so staged
   * local File uploads can be accurately matched to the turn (ignoring removed files).
   */
  extractAttachments(requestData) {
    const result = {
      isStructuredChatRequest: false,
      hasAttachmentsInPayload: false,
      hints: []
    };

    if (!requestData || typeof requestData !== "object") {
      return result;
    }

    const seenKeys = new Set();
    const pushHint = (name, sizeBytes, mimeType, inlineContent = "") => {
      const cleanName = typeof name === "string" ? name.trim() : "";
      const cleanSize = typeof sizeBytes === "number" && sizeBytes >= 0 ? sizeBytes : 0;
      const key = `${cleanName}::${cleanSize}`;
      if (cleanName && seenKeys.has(key)) return;
      if (cleanName) seenKeys.add(key);

      result.hints.push({
        name: cleanName,
        sizeBytes: cleanSize,
        mimeType: typeof mimeType === "string" ? mimeType : "",
        inlineContent: typeof inlineContent === "string" ? inlineContent : ""
      });
      result.hasAttachmentsInPayload = true;
    };

    // 1. ChatGPT messages[...] schema
    if (Array.isArray(requestData.messages)) {
      result.isStructuredChatRequest = true;

      for (let i = requestData.messages.length - 1; i >= 0; i--) {
        const msg = requestData.messages[i];
        if (msg.author?.role === "user" || msg.role === "user" || !msg.author) {
          const metaAttachments = msg.metadata?.attachments || msg.attachments;
          if (Array.isArray(metaAttachments)) {
            for (const att of metaAttachments) {
              if (!att || typeof att !== "object") continue;
              pushHint(
                att.name || att.file_name || att.filename || "",
                att.size ?? att.size_bytes ?? att.file_size ?? 0,
                att.mime_type || att.mimeType || att.file_type || ""
              );
            }
          }

          // Check multimodal content parts (e.g. image_asset_pointer / audio_asset_pointer)
          if (Array.isArray(msg.content?.parts)) {
            for (const part of msg.content.parts) {
              if (part && typeof part === "object") {
                const isAsset =
                  typeof part.asset_pointer === "string" ||
                  (typeof part.content_type === "string" && part.content_type.includes("asset_pointer"));
                if (isAsset) {
                  const size = part.size_bytes ?? part.size ?? 0;
                  // Avoid adding duplicate unnamed hint if metadata.attachments already matched this size
                  const alreadyMatchedBySize =
                    size > 0 && result.hints.some((h) => h.sizeBytes === size);
                  if (!alreadyMatchedBySize) {
                    pushHint(part.name || "", size, part.mime_type || "");
                  }
                }
              }
            }
          }
          break;
        }
      }
    }

    // 2. Claude / Generic top-level attachments schema
    if (Array.isArray(requestData.attachments)) {
      result.isStructuredChatRequest = true;
      for (const att of requestData.attachments) {
        if (!att || typeof att !== "object") continue;
        pushHint(
          att.file_name || att.name || att.filename || "",
          att.file_size ?? att.size ?? att.size_bytes ?? 0,
          att.file_type || att.mime_type || "",
          att.extracted_content || ""
        );
      }
    }

    if (Array.isArray(requestData.files) && requestData.files.length > 0 && !result.hasAttachmentsInPayload) {
      result.hasAttachmentsInPayload = true;
      for (const f of requestData.files) {
        if (typeof f === "string") {
          result.hints.push({ name: "", sizeBytes: 0, mimeType: "", inlineContent: "" });
        } else if (f && typeof f === "object") {
          pushHint(f.name || f.file_name || "", f.size ?? f.file_size ?? 0, f.mime_type || "");
        }
      }
    }

    return result;
  }
};

if (typeof module !== "undefined" && module.exports) {
  module.exports = { AIRiskPromptExtractor };
}
