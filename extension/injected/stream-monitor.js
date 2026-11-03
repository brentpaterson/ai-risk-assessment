/**
 * AI Risk Assessment - Stream & SSE Monitor (Main World)
 * Consumes ReadableStream responses, parses SSE data lines, collects generated file attachments,
 * tracks stream handoffs, and dispatches complete responses.
 */

const AIRiskStreamMonitor = {
  /**
   * Helper to parse SSE, raw JSON chunks, and stream responses from LLM backend APIs.
   */
  async monitor(responseClone, promptText, modelName, conversationId, activePromptGetter, state) {
    if (!responseClone) return;

    const partsMap = new Map();
    let directAccumulated = "";
    let detectedModel = modelName || "";
    let detectedId = conversationId || "";
    let isStreamDone = false;
    const fileCollector =
      typeof AIRiskResponseFileResolver !== "undefined"
        ? AIRiskResponseFileResolver.createCollector()
        : null;

    const getFullResponse = () => {
      if (partsMap.size > 0) {
        return Array.from(partsMap.entries())
          .sort((a, b) => a[0] - b[0])
          .map((entry) => entry[1])
          .join("\n\n")
          .trim();
      }
      return directAccumulated.trim();
    };

    const dispatchResponse = async () => {
      const finalCleanText = getFullResponse();
      if (fileCollector && finalCleanText) {
        AIRiskResponseFileResolver.collectFromMarkdown(finalCleanText, fileCollector);
      }

      const hasCandidateFiles = Boolean(fileCollector && fileCollector.items.length > 0);
      state?.logComplex?.("Stream", "🏁 dispatchResponse attempt. Text length:", finalCleanText.length);

      if ((!finalCleanText || finalCleanText.length === 0) && !hasCandidateFiles) {
        return;
      }

      // Notify Content Script immediately so DOM fallback monitor does not race while files download
      window.postMessage({ type: "AI_RISK_NETWORK_RESPONSE_PENDING" }, "*");

      const resolvedConvId = detectedId || state?.activeConversationId || "";
      const responseFiles =
        fileCollector && typeof AIRiskResponseFileResolver !== "undefined"
          ? await AIRiskResponseFileResolver.resolveAll(fileCollector, resolvedConvId, state)
          : [];

      if (state) {
        state.hasActiveNetworkTurn = false;
      }

      window.postMessage(
        {
          type: "AI_RISK_NETWORK_RESPONSE",
          payload: {
            platform: "ChatGPT",
            domain: window.location.hostname,
            prompt: promptText || (typeof activePromptGetter === "function" ? activePromptGetter() : ""),
            response: finalCleanText,
            files: responseFiles,
            model: detectedModel || "auto",
            conversationId: resolvedConvId,
            timestamp: new Date().toISOString(),
            url: window.location.href,
            source: "network"
          }
        },
        "*"
      );
    };

    // 1. If response is standard JSON (not a stream)
    const contentType = (responseClone.headers?.get("content-type") || "").toLowerCase();
    if (contentType.includes("application/json")) {
      try {
        const json = await responseClone.json();
        if (fileCollector) {
          AIRiskResponseFileResolver.collectFromPayload(json, fileCollector);
        }
        const extracted = AIRiskResponseExtractor.extract(json);
        if (extracted || (fileCollector && fileCollector.items.length > 0)) {
          directAccumulated = extracted || "";
          await dispatchResponse();
        }
      } catch {}
      return;
    }

    // 2. If response is a ReadableStream (SSE or chunked stream)
    if (responseClone.body) {
      state?.logComplex?.("Stream", "🌊 Reader loop starting for response body stream...");
      try {
        const reader = responseClone.body.getReader();
        const decoder = new TextDecoder("utf-8");
        let currentPartIndex = 0;

        while (true) {
          const { done, value } = await reader.read();
          if (done) {
            isStreamDone = true;
            break;
          }

          const chunk = decoder.decode(value, { stream: true });
          const lines = chunk.split("\n");

          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed) continue;

            state?.logComplex?.("Stream", "📦 SSE line:", trimmed.slice(0, 150));

            // Signal stream completion on [DONE]
            if (trimmed.includes("[DONE]")) {
              state?.logComplex?.("Stream", "🏁 Found [DONE] in stream!");
              isStreamDone = true;
              break;
            }

            const rawPayload = trimmed.startsWith("data:") ? trimmed.slice(5).trim() : trimmed;
            if (!rawPayload.startsWith("{") && !rawPayload.startsWith("[")) {
              continue;
            }

            try {
              const parsed = JSON.parse(rawPayload);

              if (fileCollector) {
                AIRiskResponseFileResolver.collectFromPayload(parsed, fileCollector);
              }

              const appendToPart = (index, text) => {
                if (!text || typeof text !== "string") return;
                const prev = partsMap.get(index) || "";
                partsMap.set(index, prev + text);
              };

              const isAssistantContentPath = (path) => {
                if (!path || typeof path !== "string") return false;
                const lower = path.toLowerCase();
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
              };

              // 1. Direct message objects with content.parts
              const msg = parsed.message || parsed.v?.message || parsed.data?.message;
              if (msg) {
                const role = msg.author?.role || msg.role;
                if (role === "assistant") {
                  if (Array.isArray(msg.content?.parts)) {
                    msg.content.parts.forEach((partText, idx) => {
                      if (typeof partText === "string" && partText.length > 0) {
                        partsMap.set(idx, partText);
                      }
                    });
                  } else if (typeof msg.content?.text === "string" && msg.content.text.length > 0) {
                    partsMap.set(0, msg.content.text);
                  }
                }
                if (msg.metadata?.model_slug) {
                  detectedModel = msg.metadata.model_slug;
                }
              }

              // 2. Patch Array / Operations in parsed.v:
              // Handles {"o":"patch","v":[...]} AND {"v":[{"p":"...","o":"append","v":"..."}],"c":4}
              if (Array.isArray(parsed.v)) {
                if (parsed.p?.includes("/parts") && typeof parsed.v[0] === "string") {
                  // Direct array replacement: {"p":"/message/content/parts","v":["Part 0","Part 1"]}
                  parsed.v.forEach((partText, idx) => {
                    if (typeof partText === "string") {
                      partsMap.set(idx, partText);
                    }
                  });
                } else {
                  for (const patch of parsed.v) {
                    if (!patch || typeof patch !== "object") continue;
                    const path = patch.p || "";
                    if (typeof patch.v === "string" && isAssistantContentPath(path)) {
                      const match = path.match(/\/parts\/(\d+)/);
                      if (match) currentPartIndex = parseInt(match[1], 10);
                      appendToPart(currentPartIndex, patch.v);
                    }
                  }
                }
              }

              // 3. Direct Path Delta: {"p":"/message/content/parts/0","o":"append","v":"..."}
              else if (parsed.p && typeof parsed.v === "string") {
                const path = parsed.p || "";
                if (isAssistantContentPath(path)) {
                  const match = path.match(/\/parts\/(\d+)/);
                  if (match) currentPartIndex = parseInt(match[1], 10);
                  appendToPart(currentPartIndex, parsed.v);
                }
              }

              // 4. Subsequent Delta Chunk: {"v":" received successfully..."}
              else if (typeof parsed.v === "string" && !parsed.p && !parsed.message) {
                appendToPart(currentPartIndex, parsed.v);
              }

              // 5. Claude / OpenAI / Standard delta chunks
              else if (typeof parsed.delta?.text === "string") {
                appendToPart(0, parsed.delta.text);
              } else if (typeof parsed.delta?.content === "string") {
                appendToPart(0, parsed.delta.content);
              } else if (typeof parsed.completion === "string") {
                appendToPart(0, parsed.completion);
              }

              // 7. Extract conversation ID
              if (parsed.conversation_id || parsed.v?.conversation_id) {
                detectedId = parsed.conversation_id || parsed.v?.conversation_id;
                if (state && detectedId) {
                  state.activeConversationId = detectedId;
                }
              }

              // 8. Stream Handoff Event (e.g. Pro reasoning models)
              if (parsed.type === "stream_handoff") {
                state?.logComplex?.("Stream", "🔄 stream_handoff event received!");
                window.postMessage(
                  {
                    type: "AI_RISK_STREAM_HANDOFF",
                    payload: {
                      platform: "ChatGPT",
                      domain: window.location.hostname,
                      prompt: promptText || (typeof activePromptGetter === "function" ? activePromptGetter() : ""),
                      model: detectedModel || "auto",
                      conversationId: detectedId,
                      timestamp: new Date().toISOString(),
                      url: window.location.href
                    }
                  },
                  "*"
                );
              }
            } catch (jsonErr) {}
          }

          if (isStreamDone) {
            break;
          }
        }

        await dispatchResponse();
      } catch (err) {
        await dispatchResponse();
      }
    }
  }
};
