/**
 * AI Risk Assessment - Fetch Interceptor (Main World)
 * Hooks window.fetch to inspect conversation requests, extract prompts & uploaded files,
 * and clone response streams.
 */

const AIRiskFetchInterceptor = {
  /**
   * Helper to identify if a URL is an AI conversation/completion endpoint.
   */
  isChatEndpoint(url) {
    if (!url) return false;
    const u = String(url).toLowerCase();
    if (
      u.includes("/conversation/init") ||
      u.includes("/conversation/prepare") ||
      u.includes("/conversation/gen_title")
    ) {
      return false;
    }
    return (
      u.includes("/backend-api/conversation") ||
      u.includes("/backend-api/f/conversation") ||
      u.includes("/backend-anon/conversation") ||
      u.includes("/backend-anon/f/conversation") ||
      u.includes("/unauth-mweb/conversation") ||
      u.includes("/chat_conversations/") ||
      u.includes("/chat/completions")
    );
  },

  /**
   * Reads raw request body text whether passed via init.body or inside a Request instance.
   */
  async readRequestBody(input, init) {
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
  },

  /**
   * Installs the window.fetch hook.
   */
  install(state) {
    const originalFetch = window.fetch;

    window.fetch = async function (...args) {
      const [input, init] = args;
      const url = typeof input === "string" ? input : input?.url || "";
      const method = (init?.method || (typeof Request !== "undefined" && input instanceof Request ? input.method : "GET") || "GET").toUpperCase();

      const isMatch = method === "POST" && AIRiskFetchInterceptor.isChatEndpoint(url);
      let extractedPrompt = "";
      let modelName = "";
      let conversationId = "";
      let isPromptTurn = false;

      if (isMatch) {
        state.logComplex?.("Fetch", "🎯 isChatEndpoint matched:", url);
        try {
          const bodyStr = await AIRiskFetchInterceptor.readRequestBody(input, init);
          if (bodyStr) {
            const parsedBody = JSON.parse(bodyStr);
            extractedPrompt = AIRiskPromptExtractor.extract(parsedBody);
            const attachmentInfo =
              typeof AIRiskPromptExtractor.extractAttachments === "function"
                ? AIRiskPromptExtractor.extractAttachments(parsedBody)
                : { isStructuredChatRequest: false, hasAttachmentsInPayload: false, hints: [] };

            modelName = parsedBody.model || "";
            conversationId = parsedBody.conversation_id || "";

            if (extractedPrompt || attachmentInfo.hasAttachmentsInPayload) {
              isPromptTurn = true;
              const attachedFiles =
                typeof AIRiskFileInterceptor !== "undefined"
                  ? await AIRiskFileInterceptor.consumeForRequest(attachmentInfo)
                  : [];

              state.activeNetworkPrompt = extractedPrompt;
              state.activeNetworkModel = modelName || "auto";
              state.activeConversationId = conversationId || "";

              window.postMessage(
                {
                  type: "AI_RISK_NETWORK_PROMPT",
                  payload: {
                    platform: "ChatGPT",
                    domain: window.location.hostname,
                    prompt: extractedPrompt,
                    files: attachedFiles,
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

      // If this was a conversation turn request, clone and monitor the response stream asynchronously
      if (response.ok && isMatch && (isPromptTurn || state.activeNetworkPrompt)) {
        state.logComplex?.(
          "Fetch",
          `📥 Response for ${url}: status=${response.status}, contentType=${response.headers.get("content-type")}`
        );
        try {
          state.logComplex?.("Fetch", "🚀 Cloning response to monitor stream for:", url);
          const responseClone = response.clone();
          AIRiskStreamMonitor.monitor(
            responseClone,
            extractedPrompt || state.activeNetworkPrompt,
            modelName,
            conversationId,
            () => state.activeNetworkPrompt,
            state
          );
        } catch (cloneErr) {
          console.debug("[NetworkInterceptor] Could not clone response stream:", cloneErr);
        }
      }

      return response;
    };
  }
};
