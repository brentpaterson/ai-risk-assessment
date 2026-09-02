/**
 * AI Risk Assessment - Content Script Main Entry Point
 * Orchestrates DOM listeners, network bridge, and response monitors on allowed AI platforms.
 */

(async function initContentScript() {
  try {
    const allowedDomains = await getAllowedDomains();
    const hostname = normalizeDomain(window.location.hostname || window.location.href);
    const isAllowed = matchesAllowedDomain(hostname, allowedDomains);

    if (!isAllowed) {
      return;
    }

    AIRiskLogger.logInfo(`Initialized on ${window.location.hostname}`);

    // Helper to safely dispatch messages to the background worker
    function safeSendMessage(message) {
      try {
        if (typeof chrome !== "undefined" && chrome.runtime?.id && chrome.runtime?.sendMessage) {
          chrome.runtime.sendMessage(message).catch((err) => {
            if (!err?.message?.includes?.("Extension context invalidated")) {
              console.debug("[AI Risk Assessment] Dispatch message error:", err);
            }
          });
        }
      } catch {}
    }

    // Notify background service worker that this tab is active
    safeSendMessage({ type: AI_RISK_EVENTS.DOMAIN_STATUS_CHANGED, enabled: true });

    // Resolve platform adapter
    const adapter = typeof getPlatformAdapter === "function" ? getPlatformAdapter(hostname) : null;

    // Handler for finalized response (from either DOM observer or Network stream)
    function handleResponseFinalized(promptPayload, responseText, platAdapter) {
      AIRiskDOMResponseMonitor.cleanup();

      const payload = {
        platform: promptPayload.platform || platAdapter?.name || "AI",
        domain: promptPayload.domain || window.location.hostname,
        prompt: promptPayload.prompt,
        response: responseText,
        model: promptPayload.model || "auto",
        timestamp: new Date().toISOString(),
        url: promptPayload.url || window.location.href
      };

      AIRiskLogger.logInboundResponse(payload.response, payload.platform, payload.model);
      AIRiskLogger.logSessionPayload(payload);

      safeSendMessage({
        type: AI_RISK_EVENTS.RESPONSE_INTERCEPTED,
        payload
      });
    }

    // Handler for captured outbound prompt (DOM)
    function handleDOMPromptCaptured(promptText, platAdapter) {
      const trimmed = (promptText || "").trim();
      if (!trimmed) return;

      // Debounce duplicate captures
      const now = Date.now();
      if (
        (trimmed === AIRiskDOMPromptListener.lastCapturedPrompt ||
          trimmed === AIRiskNetworkBridge.lastNetworkPromptCaptured) &&
        now - AIRiskDOMPromptListener.lastCapturedTime < 1500
      ) {
        return;
      }
      AIRiskDOMPromptListener.lastCapturedPrompt = trimmed;
      AIRiskDOMPromptListener.lastCapturedTime = now;

      const payload = {
        platform: platAdapter.name,
        domain: window.location.hostname,
        prompt: trimmed,
        timestamp: new Date().toISOString(),
        url: window.location.href
      };

      AIRiskLogger.logOutboundPrompt(payload.prompt, "DOM", "DOM");
      console.log("[AI Risk Assessment] Prompt Payload:", payload);

      safeSendMessage({
        type: AI_RISK_EVENTS.PROMPT_INTERCEPTED,
        payload
      });

      // Start standby DOM response monitor
      AIRiskDOMResponseMonitor.start(payload, platAdapter, handleResponseFinalized);
    }

    // Attach Network Bridge (Main World -> Isolated World)
    AIRiskNetworkBridge.attach(adapter, {
      onNetworkPrompt(payload) {
        AIRiskLogger.logOutboundPrompt(payload.prompt, payload.model || "auto", "network");
        console.log("[AI Risk Assessment] Prompt Payload:", payload);

        safeSendMessage({
          type: AI_RISK_EVENTS.PROMPT_INTERCEPTED,
          payload
        });

        if (adapter) {
          AIRiskDOMResponseMonitor.start(payload, adapter, handleResponseFinalized);
        }
      },
      onStreamHandoff(payload) {
        if (adapter) {
          AIRiskDOMResponseMonitor.start(payload, adapter, handleResponseFinalized);
        }
      },
      onNetworkResponse(payload) {
        handleResponseFinalized(payload, payload.response, adapter);
      }
    });

    // Attach DOM Prompt Listeners
    if (adapter) {
      AIRiskDOMPromptListener.attach(adapter, handleDOMPromptCaptured);
    }
  } catch (error) {
    console.warn("[AI Risk Assessment] Content script initialization error:", error);
  }
})();

