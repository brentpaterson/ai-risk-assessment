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

    // Sync logging state to Main World
    if (typeof AIRiskLoggingConfig !== "undefined") {
      const syncToMainWorld = (config) => {
        window.postMessage(
          {
            type: "AI_RISK_LOGGING_STATE",
            enabled: config.loggingEnabled,
            complexEnabled: config.complexLoggingEnabled
          },
          "*"
        );
      };

      const initialConfig = await AIRiskLoggingConfig.getAllConfig();
      syncToMainWorld(initialConfig);
      AIRiskLoggingConfig.onLoggingChanged(syncToMainWorld);
    }

    // Helper to safely dispatch messages to the background worker
    async function safeSendMessage(message) {
      try {
        if (typeof chrome !== "undefined" && chrome.runtime?.id && chrome.runtime?.sendMessage) {
          await chrome.runtime.sendMessage(message);
        }
      } catch (err) {
        if (!err?.message?.includes?.("Extension context invalidated")) {
          console.debug("[AI Risk Assessment] Dispatch message error:", err);
        }
      }
    }

    // Notify background service worker that this tab is active
    safeSendMessage({ type: AI_RISK_EVENTS.DOMAIN_STATUS_CHANGED, enabled: true });

    // Resolve platform adapter
    const adapter = typeof getPlatformAdapter === "function" ? getPlatformAdapter(hostname) : null;

    // Track dispatched prompts to ensure exactly one authoritative response per turn
    let lastDispatchedPrompt = null;
    let lastDispatchedSource = "";
    let networkResponsePending = false;

    // Handler for finalized response (from either DOM observer or Network stream)
    async function handleResponseFinalized(
      promptPayload,
      responseText,
      platAdapter,
      source = "dom",
      responseFiles = []
    ) {
      const promptText = promptPayload.prompt || "";

      // If Network is pending file downloads or already dispatched this prompt's response, ignore DOM fallback
      if (source === "dom" && (networkResponsePending || (lastDispatchedPrompt === promptText && lastDispatchedSource === "network"))) {
        return;
      }

      let resolvedFiles = Array.isArray(responseFiles) ? responseFiles : [];
      if (source === "dom" && resolvedFiles.length === 0 && typeof AIRiskNetworkBridge !== "undefined") {
        resolvedFiles = await AIRiskNetworkBridge.requestDOMResponseFiles();
        if (networkResponsePending || (lastDispatchedPrompt === promptText && lastDispatchedSource === "network")) {
          return;
        }
      }

      if (source === "network") {
        networkResponsePending = false;
      }

      lastDispatchedPrompt = promptText;
      lastDispatchedSource = source;
      AIRiskDOMResponseMonitor.cleanup();

      const payload = {
        platform: promptPayload.platform || platAdapter?.name || "AI",
        domain: promptPayload.domain || window.location.hostname,
        prompt: promptText,
        response: responseText || "",
        files: resolvedFiles,
        model: promptPayload.model || "auto",
        source: source,
        timestamp: new Date().toISOString(),
        url: promptPayload.url || window.location.href
      };

      AIRiskLogger.logInboundResponse(
        payload.response,
        payload.platform,
        payload.model,
        payload.files
      );
      AIRiskLogger.logSessionPayload(payload);

      safeSendMessage({
        type: AI_RISK_EVENTS.RESPONSE_INTERCEPTED,
        payload
      });
    }

    // Handler for captured outbound prompt (DOM fallback)
    function handleDOMPromptCaptured(promptText, platAdapter) {
      const trimmed = (promptText || "").trim();
      const stagedFiles =
        typeof AIRiskNetworkBridge !== "undefined"
          ? AIRiskNetworkBridge.consumeStagedFilesSnapshot()
          : [];

      if (!trimmed && stagedFiles.length === 0) return;

      // Debounce duplicate captures
      const now = Date.now();
      if (
        trimmed &&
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
        files: stagedFiles,
        source: "dom",
        timestamp: new Date().toISOString(),
        url: window.location.href
      };

      AIRiskLogger.logOutboundPrompt(payload.prompt, "DOM", "DOM", payload.files);
      AIRiskLogger.logPromptPayload(payload);

      safeSendMessage({
        type: AI_RISK_EVENTS.PROMPT_INTERCEPTED,
        payload
      });

      // Start standby DOM response monitor
      AIRiskDOMResponseMonitor.start(payload, platAdapter, (p, text, ad) => {
        handleResponseFinalized(p, text, ad, "dom", []);
      });
    }

    // Attach Network Bridge (Main World -> Isolated World)
    AIRiskNetworkBridge.attach(adapter, {
      onNetworkPrompt(payload) {
        networkResponsePending = false;
        AIRiskLogger.logOutboundPrompt(
          payload.prompt,
          payload.model || "auto",
          "network",
          payload.files
        );
        AIRiskLogger.logPromptPayload(payload);

        safeSendMessage({
          type: AI_RISK_EVENTS.PROMPT_INTERCEPTED,
          payload
        });

        if (adapter) {
          AIRiskDOMResponseMonitor.start(payload, adapter, (p, text, ad) => {
            handleResponseFinalized(p, text, ad, "dom", []);
          });
        }
      },
      onStreamHandoff(payload) {
        networkResponsePending = false;
        if (adapter) {
          AIRiskDOMResponseMonitor.start(payload, adapter, (p, text, ad) => {
            handleResponseFinalized(p, text, ad, "dom", []);
          });
        }
      },
      onNetworkResponsePending() {
        networkResponsePending = true;
        AIRiskDOMResponseMonitor.cleanup();
      },
      onNetworkResponse(payload) {
        handleResponseFinalized(
          payload,
          payload.response,
          adapter,
          "network",
          payload.files
        );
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
