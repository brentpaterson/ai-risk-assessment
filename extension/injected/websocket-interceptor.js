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
          state.logComplex?.("WebSocket", "🔌 WS message packet:", trimmed.slice(0, 150));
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
                state.logComplex?.("WebSocket", "🔌 WS decoded Base64 conduit body:", decodedBody.slice(0, 150));
                const innerParsed = JSON.parse(decodedBody.startsWith("data:") ? decodedBody.slice(5).trim() : decodedBody);
                const innerText = AIRiskResponseExtractor.extract(innerParsed);
                if (innerText && state.activeNetworkPrompt) {
                  window.postMessage(
                    {
                      type: "AI_RISK_NETWORK_RESPONSE",
                      payload: {
                        platform: "ChatGPT",
                        domain: window.location.hostname,
                        prompt: state.activeNetworkPrompt,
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

            const extracted = AIRiskResponseExtractor.extract(parsed);
            if (extracted && state.activeNetworkPrompt) {
              window.postMessage(
                {
                  type: "AI_RISK_NETWORK_RESPONSE",
                  payload: {
                    platform: "ChatGPT",
                    domain: window.location.hostname,
                    prompt: state.activeNetworkPrompt,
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
};

