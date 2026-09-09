/**
 * AI Risk Assessment - WebSocket Interceptor (Main World)
 * Hooks window.WebSocket for live conduit / handoff streams, decodes base64 conduit bodies and extracts responses.
 */

const AIRiskWebSocketInterceptor = {
  /**
   * Installs the window.WebSocket hook.
   */
  install(state) {
    const OriginalWebSocket = window.WebSocket;
    if (!OriginalWebSocket) return;

    window.WebSocket = function (...args) {
      const ws = new OriginalWebSocket(...args);
      state.logComplex?.("WebSocket", "🔌 WebSocket connection opened:", args[0]);

      // State for accumulating turn-based stream frames on this socket
      const turnPartsMap = new Map();
      let activeTurnTopic = "";
      let currentPartIndex = 0;
      let isDispatched = false;

      const getFullTurnText = () => {
        if (turnPartsMap.size > 0) {
          return Array.from(turnPartsMap.entries())
            .sort((a, b) => a[0] - b[0])
            .map((entry) => entry[1])
            .join("\n\n")
            .trim();
        }
        return "";
      };

      const dispatchTurnResponse = (reason) => {
        if (isDispatched) return;
        const finalText = getFullTurnText();
        if (finalText && finalText.length > 0 && state.activeNetworkPrompt) {
          isDispatched = true;
          state.logComplex?.("WebSocket", `🏁 Dispatching WS Turn (${reason}). Length: ${finalText.length}`);
          window.postMessage(
            {
              type: "AI_RISK_NETWORK_RESPONSE",
              payload: {
                platform: "ChatGPT",
                domain: window.location.hostname,
                prompt: state.activeNetworkPrompt,
                response: finalText,
                model: state.activeNetworkModel || "auto",
                conversationId: state.activeConversationId || "",
                timestamp: new Date().toISOString(),
                url: window.location.href,
                source: "network"
              }
            },
            "*"
          );
        }
      };

      const appendToPart = (idx, text) => {
        if (!text || typeof text !== "string") return;
        const prev = turnPartsMap.get(idx) || "";
        turnPartsMap.set(idx, prev + text);
      };

      const processStreamPayload = (payload) => {
        if (!payload || typeof payload !== "object") return;

        // Base64 conduit body wrapper
        if (typeof payload.body === "string") {
          try {
            const decodedBody = atob(payload.body);
            const innerParsed = JSON.parse(decodedBody.startsWith("data:") ? decodedBody.slice(5).trim() : decodedBody);
            processStreamPayload(innerParsed);
            return;
          } catch {}
        }

        // Direct Message objects with content.parts
        const msg = payload.message || payload.v?.message || payload.data?.message;
        if (msg && (msg.author?.role === "assistant" || msg.role === "assistant")) {
          if (Array.isArray(msg.content?.parts)) {
            msg.content.parts.forEach((partText, idx) => {
              if (typeof partText === "string" && partText.length > 0) {
                turnPartsMap.set(idx, partText);
              }
            });
          } else if (typeof msg.content?.text === "string" && msg.content.text.length > 0) {
            turnPartsMap.set(0, msg.content.text);
          }
          if (msg.metadata?.model_slug && !state.activeNetworkModel) {
            state.activeNetworkModel = msg.metadata.model_slug;
          }
        }

        // Batch Patch Array: {"p":"","o":"patch","v":[...]}
        if (payload.o === "patch" && Array.isArray(payload.v)) {
          for (const patch of payload.v) {
            const path = patch.p || "";
            if (path.includes("/status") && patch.v === "finished_successfully") {
              dispatchTurnResponse("status_finished");
            }
            if (typeof patch.v === "string" && (path.includes("/parts") || path.includes("/content"))) {
              const match = path.match(/\/parts\/(\d+)/);
              if (match) currentPartIndex = parseInt(match[1], 10);
              appendToPart(currentPartIndex, patch.v);
            }
          }
        }

        // Direct Path Delta: {"p":"/message/content/parts/0","o":"append","v":"..."}
        else if (payload.p && typeof payload.v === "string") {
          const path = payload.p || "";
          if (path.includes("/parts") || path.includes("/content")) {
            const match = path.match(/\/parts\/(\d+)/);
            if (match) currentPartIndex = parseInt(match[1], 10);
            appendToPart(currentPartIndex, payload.v);
          }
        }

        // Subsequent Delta Chunk: {"v":" received successfully..."}
        else if (typeof payload.v === "string" && !payload.p && !payload.message) {
          appendToPart(currentPartIndex, payload.v);
        }

        // Array Replacement: {"p":"/message/content/parts","v":["Part 0","Part 1"]}
        else if (Array.isArray(payload.v) && payload.p?.includes("/parts")) {
          payload.v.forEach((partText, idx) => {
            if (typeof partText === "string") {
              turnPartsMap.set(idx, partText);
            }
          });
        }

        // Standard delta chunks
        else if (typeof payload.delta?.text === "string") {
          appendToPart(0, payload.delta.text);
        } else if (typeof payload.completion === "string") {
          appendToPart(0, payload.completion);
        }

        // Fallback to response-extractor
        else {
          const fallbackText = AIRiskResponseExtractor.extract(payload);
          if (fallbackText) {
            appendToPart(currentPartIndex, fallbackText);
          }
        }
      };

      ws.addEventListener("message", async (event) => {
        let rawText = "";
        if (typeof event.data === "string") {
          rawText = event.data;
        } else if (event.data instanceof ArrayBuffer) {
          rawText = new TextDecoder().decode(event.data);
        } else if (event.data instanceof Blob) {
          rawText = await event.data.text();
        }

        if (!rawText) return;

        const trimmed = rawText.trim();
        state.logComplex?.("WebSocket", "🔌 WS message packet:", trimmed.slice(0, 300));

        let payloadToProcess = trimmed;
        if (trimmed.startsWith("data:")) {
          payloadToProcess = trimmed.slice(5).trim();
        }

        try {
          const parsed = JSON.parse(payloadToProcess);
          const items = Array.isArray(parsed) ? parsed : [parsed];

          for (const item of items) {
            if (!item || typeof item !== "object") continue;

            // Track subscription to turn topic
            if (item.type === "reply" && item.reply?.type === "subscribe") {
              if (item.reply.topic_id?.startsWith("conversation-turn-")) {
                activeTurnTopic = item.reply.topic_id;
                isDispatched = false;
                turnPartsMap.clear();
                currentPartIndex = 0;
                state.logComplex?.("WebSocket", "🎯 Subscribed to turn topic:", activeTurnTopic);
              }
            }

            // Inbound stream message
            if (item.type === "message") {
              // 1. Live Turn Stream
              if (item.payload?.type === "conversation-turn-stream") {
                const streamData = item.payload.payload;
                processStreamPayload(streamData);
              }

              // 2. Turn Complete Signal
              if (item.payload?.type === "conversation-turn-complete") {
                dispatchTurnResponse("conversation-turn-complete");
              }

              // 3. Standalone Message or Conduit
              if (item.payload?.body) {
                processStreamPayload(item.payload);
              }
            }

            // Unsubscribe reply (stream finished)
            if (item.type === "reply" && item.reply?.type === "unsubscribe") {
              if (item.reply.topic_id === activeTurnTopic) {
                dispatchTurnResponse("unsubscribe");
              }
            }
          }
        } catch (err) {
          // Non-JSON or binary frame
        }
      });

      return ws;
    };

    window.WebSocket.prototype = OriginalWebSocket.prototype;
  }
};

