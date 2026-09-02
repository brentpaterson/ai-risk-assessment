/**
 * AI Risk Assessment - Client-Side Network Interceptor (Main World)
 * Injected into the page execution context at document_start.
 * Intercepts raw outbound prompt JSON and inbound streaming AI responses via window.fetch and Worker channels.
 */

(function initNetworkInterceptor() {
  if (window.__AI_RISK_INTERCEPTOR_INSTALLED__) return;
  window.__AI_RISK_INTERCEPTOR_INSTALLED__ = true;

  const originalFetch = window.fetch;
  let activeNetworkPrompt = "";
  let lastDispatchedResponse = "";

  /**
   * Helper to identify if a URL is an AI conversation/completion endpoint.
   */
  /**
   * Helper to identify if a URL is an AI conversation/completion endpoint.
   */
  function isChatEndpoint(url) {
    if (!url) return false;
    const u = String(url).toLowerCase();
    return (
      u.includes("/backend-api/conversation") ||
      u.includes("/backend-api/f/conversation") ||
      u.includes("/backend-anon/conversation") ||
      u.includes("/unauth-mweb/conversation") ||
      u.includes("/chat_conversations/") ||
      u.includes("/chat/completions")
    );
  }

  /**
   * Reads raw request body text whether passed via init.body or inside a Request instance.
   */
  async function readRequestBody(input, init) {
    if (init?.body) {
      if (typeof init.body === "string") return init.body;
      if (init.body instanceof Blob) return await init.body.text();
      if (init.body instanceof ArrayBuffer) return new TextDecoder().decode(init.body);
      try {
        return new TextDecoder().decode(init.body);
      } catch {}
    }
    if (typeof Request !== "undefined" && input instanceof Request) {
      try {
        const cloned = input.clone();
        return await cloned.text();
      } catch {}
    }
    return "";
  }

  /**
   * Helper to safely extract prompt text from diverse LLM request JSON schemas.
   */
  function extractOutboundPrompt(requestData) {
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

  /**
   * Recursively searches and extracts assistant response text from any JSON object structure.
   */
  function extractResponseFromJsonObject(obj) {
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

  /**
   * Helper to parse SSE, raw JSON chunks, and stream responses from LLM backend APIs.
   */
  async function monitorResponseStream(responseClone, promptText, modelName, conversationId) {
    if (!responseClone) return;

    const partsMap = new Map();
    let directAccumulated = "";
    let detectedModel = modelName || "";
    let detectedId = conversationId || "";
    let isStreamDone = false;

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

    const dispatchResponse = () => {
      const finalCleanText = getFullResponse();
      if (finalCleanText && finalCleanText !== lastDispatchedResponse && finalCleanText.length > 0) {
        lastDispatchedResponse = finalCleanText;
        window.postMessage(
          {
            type: "AI_RISK_NETWORK_RESPONSE",
            payload: {
              platform: "ChatGPT",
              domain: window.location.hostname,
              prompt: promptText || activeNetworkPrompt,
              response: finalCleanText,
              model: detectedModel || "auto",
              conversationId: detectedId,
              timestamp: new Date().toISOString(),
              url: window.location.href,
              source: "network"
            }
          },
          "*"
        );
      }
    };

    // 1. If response is standard JSON (not a stream)
    const contentType = (responseClone.headers?.get("content-type") || "").toLowerCase();
    if (contentType.includes("application/json")) {
      try {
        const json = await responseClone.json();
        const extracted = extractResponseFromJsonObject(json);
        if (extracted) {
          directAccumulated = extracted;
          dispatchResponse();
        }
      } catch {}
      return;
    }

    // 2. If response is a ReadableStream (SSE or chunked stream)
    if (responseClone.body) {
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

            // Signal stream completion on [DONE]
            if (trimmed.includes("[DONE]")) {
              isStreamDone = true;
              break;
            }

            const rawPayload = trimmed.startsWith("data:") ? trimmed.slice(5).trim() : trimmed;
            if (!rawPayload.startsWith("{") && !rawPayload.startsWith("[")) {
              continue;
            }

            try {
              const parsed = JSON.parse(rawPayload);

              const appendToPart = (index, text) => {
                if (!text || typeof text !== "string") return;
                const prev = partsMap.get(index) || "";
                partsMap.set(index, prev + text);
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

              // 2. Batch Patch Array: {"p":"","o":"patch","v":[...]}
              if (parsed.o === "patch" && Array.isArray(parsed.v)) {
                for (const patch of parsed.v) {
                  const path = patch.p || "";
                  if (typeof patch.v === "string" && (path.includes("/parts") || path.includes("/content"))) {
                    const match = path.match(/\/parts\/(\d+)/);
                    if (match) currentPartIndex = parseInt(match[1], 10);
                    appendToPart(currentPartIndex, patch.v);
                  }
                }
              }

              // 3. Direct Path Delta: {"p":"/message/content/parts/0","o":"append","v":"..."}
              else if (parsed.p && typeof parsed.v === "string") {
                const path = parsed.p || "";
                if (path.includes("/parts") || path.includes("/content")) {
                  const match = path.match(/\/parts\/(\d+)/);
                  if (match) currentPartIndex = parseInt(match[1], 10);
                  appendToPart(currentPartIndex, parsed.v);
                }
              }

              // 4. Subsequent Delta Chunk: {"v":" received successfully..."}
              else if (typeof parsed.v === "string" && !parsed.p && !parsed.message) {
                appendToPart(currentPartIndex, parsed.v);
              }

              // 5. Array Replacement: {"p":"/message/content/parts","v":["Part 0","Part 1"]}
              else if (Array.isArray(parsed.v) && parsed.p?.includes("/parts")) {
                parsed.v.forEach((partText, idx) => {
                  if (typeof partText === "string") {
                    partsMap.set(idx, partText);
                  }
                });
              }

              // 6. Claude / Standard delta chunks
              else if (typeof parsed.delta?.text === "string") {
                appendToPart(0, parsed.delta.text);
              } else if (typeof parsed.completion === "string") {
                appendToPart(0, parsed.completion);
              }

              // 7. Extract conversation ID
              if (parsed.conversation_id || parsed.v?.conversation_id) {
                detectedId = parsed.conversation_id || parsed.v?.conversation_id;
              }

              // 8. Stream Handoff Event (e.g. Pro reasoning models)
              if (parsed.type === "stream_handoff") {
                window.postMessage(
                  {
                    type: "AI_RISK_STREAM_HANDOFF",
                    payload: {
                      platform: "ChatGPT",
                      domain: window.location.hostname,
                      prompt: promptText || activeNetworkPrompt,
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

        dispatchResponse();
      } catch (err) {
        dispatchResponse();
      }
    }
  }

  // 1. Hook window.fetch
  window.fetch = async function (...args) {
    const [input, init] = args;
    const url = typeof input === "string" ? input : input?.url || "";

    const isMatch = isChatEndpoint(url);
    let extractedPrompt = "";
    let modelName = "";
    let conversationId = "";

    if (isMatch) {
      try {
        const bodyStr = await readRequestBody(input, init);
        if (bodyStr) {
          const parsedBody = JSON.parse(bodyStr);
          extractedPrompt = extractOutboundPrompt(parsedBody);
          modelName = parsedBody.model || "";
          conversationId = parsedBody.conversation_id || "";

          if (extractedPrompt) {
            activeNetworkPrompt = extractedPrompt;
            window.postMessage(
              {
                type: "AI_RISK_NETWORK_PROMPT",
                payload: {
                  platform: "ChatGPT",
                  domain: window.location.hostname,
                  prompt: extractedPrompt,
                  model: modelName || "auto",
                  conversationId: conversationId,
                  timestamp: new Date().toISOString(),
                  url: window.location.href,
                  source: "network"
                }
              },
              "*"
            );
          }
        }
      } catch (err) {
        console.debug("[NetworkInterceptor] Error reading request body:", err);
      }
    }

    // Call native fetch unaltered
    const response = await originalFetch.apply(this, args);

    // If this was a conversation request, clone and monitor the response stream asynchronously
    if (response.ok && isMatch) {
      try {
        const responseClone = response.clone();
        monitorResponseStream(responseClone, extractedPrompt || activeNetworkPrompt, modelName, conversationId);
      } catch (cloneErr) {
        console.debug("[NetworkInterceptor] Could not clone response stream:", cloneErr);
      }
    }

    return response;
  };

  // 2. Hook window.WebSocket for live conduit / handoff streams
  const OriginalWebSocket = window.WebSocket;
  if (OriginalWebSocket) {
    window.WebSocket = function (...args) {
      const ws = new OriginalWebSocket(...args);

      ws.addEventListener("message", async (event) => {
        let rawText = "";
        if (typeof event.data === "string") {
          rawText = event.data;
        } else if (event.data instanceof ArrayBuffer) {
          rawText = new TextDecoder().decode(event.data);
        } else if (event.data instanceof Blob) {
          rawText = await event.data.text();
        }

        if (rawText) {
          const trimmed = rawText.trim();
          let payloadToProcess = trimmed;
          if (trimmed.startsWith("data:")) {
            payloadToProcess = trimmed.slice(5).trim();
          }

          try {
            const parsed = JSON.parse(payloadToProcess);

            // Check for conduit wrapped base64 body: {"body": "..."}
            if (typeof parsed.body === "string") {
              try {
                const decodedBody = atob(parsed.body);
                const innerParsed = JSON.parse(decodedBody.startsWith("data:") ? decodedBody.slice(5).trim() : decodedBody);
                const innerText = extractResponseFromJsonObject(innerParsed);
                if (innerText && activeNetworkPrompt) {
                  window.postMessage(
                    {
                      type: "AI_RISK_NETWORK_RESPONSE",
                      payload: {
                        platform: "ChatGPT",
                        domain: window.location.hostname,
                        prompt: activeNetworkPrompt,
                        response: innerText,
                        model: "auto",
                        timestamp: new Date().toISOString(),
                        url: window.location.href,
                        source: "websocket"
                      }
                    },
                    "*"
                  );
                }
              } catch {}
            }

            const extracted = extractResponseFromJsonObject(parsed);
            if (extracted && activeNetworkPrompt) {
              window.postMessage(
                {
                  type: "AI_RISK_NETWORK_RESPONSE",
                  payload: {
                    platform: "ChatGPT",
                    domain: window.location.hostname,
                    prompt: activeNetworkPrompt,
                    response: extracted,
                    model: "auto",
                    timestamp: new Date().toISOString(),
                    url: window.location.href,
                    source: "websocket"
                  }
                },
                "*"
              );
            }
          } catch {}
        }
      });

      return ws;
    };
    window.WebSocket.prototype = OriginalWebSocket.prototype;
  }

  console.log("%c[AI Risk Assessment] 🌐 Network & Worker Interceptor active in Main World", "color: #059669; font-weight: bold;");
})();
