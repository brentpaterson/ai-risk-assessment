/**
 * AI Risk Assessment - Content Script
 * Intercepts outbound user prompts on approved LLM web interfaces in real time.
 */

let activePromptDraft = "";
let lastCapturedPrompt = "";
let lastCapturedTime = 0;

let activeMonitoringTimer = null;
let activeObserver = null;

/**
 * Cleans assistant text by removing buttons, svgs, user prompts, and UI noise.
 */
function cleanAssistantText(element, promptText = "") {
  if (!element) return "";
  const clone = element.cloneNode(true);
  clone.querySelectorAll?.("[data-message-author-role='user'], button, svg, [role='toolbar'], .sr-only").forEach((el) => el.remove());
  let text = (clone.innerText || clone.textContent || "").trim();
  if (promptText && text.startsWith(promptText)) {
    text = text.slice(promptText.length).trim();
  }
  return text;
}

/**
 * Validates whether an extracted text block is an actual AI assistant message.
 */
function isValidAssistantText(text, promptText) {
  if (!text || text.length < 2) return false;
  if (text === promptText) return false;
  if (promptText && text.toLowerCase().startsWith(promptText.toLowerCase()) && text.length === promptText.length) {
    return false;
  }

  const lower = text.toLowerCase();

  // Filter out ChatGPT UI controls, buttons, placeholders, and disclaimers
  if (lower === "ask chatgpt" || lower === "log in" || lower === "sign up" || lower === "new chat") return false;
  if (lower.startsWith("how can i help") || lower.startsWith("what can i help with") || lower.startsWith("what are you working on")) return false;
  if (lower.includes("chatgpt is ai and can make mistakes")) return false;
  if (lower.includes("get responses tailored to you")) return false;
  if (lower.includes("log in to get answers based on saved chats")) return false;
  if (lower.includes("see plans and pricing")) return false;

  // Filter out sponsored ads (e.g. Odoo or conference widgets)
  if (
    lower.includes("odoo") ||
    lower.includes("tech & business event") ||
    lower.includes("sponsored") ||
    lower.startsWith("ad\n") ||
    lower.includes("\nad\n")
  ) {
    return false;
  }

  return true;
}

/**
 * Retrieves all valid assistant responses currently in the DOM.
 */
function getAllCurrentAssistantResponses(promptText = "") {
  const responses = [];

  // 1. Primary: Direct Assistant role containers
  const assistantNodes = document.querySelectorAll(
    "[data-message-author-role='assistant'], div[data-testid*='conversation-turn-assistant'], div.agent-turn, div.markdown"
  );

  for (const node of assistantNodes) {
    // Exclude sidebars, forms, and user messages
    if (node.closest("nav, aside, header, footer, form, #prompt-textarea, [data-message-author-role='user']")) {
      continue;
    }
    const clone = node.cloneNode(true);
    clone.querySelectorAll?.("button, svg, [role='toolbar'], [role='button'], img, .sr-only").forEach((n) => n.remove());
    const text = (clone.innerText || clone.textContent || "").trim();
    if (isValidAssistantText(text, promptText)) {
      const existingIndex = responses.findIndex((existing) => text.includes(existing) || existing.includes(text));
      if (existingIndex === -1) {
        responses.push(text);
      } else if (text.length > responses[existingIndex].length) {
        responses[existingIndex] = text;
      }
    }
  }

  // 2. Fallback: Paragraph and container elements in main
  if (responses.length === 0) {
    const main = document.querySelector("main") || document.body;
    const elements = main.querySelectorAll("p, div.whitespace-pre-wrap, pre, article");

    for (let i = 0; i < elements.length; i++) {
      const el = elements[i];
      if (el.closest("nav, aside, header, footer, form, #prompt-textarea, [contenteditable='true'], [data-message-author-role='user']")) {
        continue;
      }
      if (el.matches?.("[data-message-author-role='user']") || el.closest?.("[data-message-author-role='user']")) {
        continue;
      }

      let container = el;
      const parent = el.parentElement;
      if (
        parent &&
        parent !== main &&
        !parent.matches("nav, aside, header, footer, form, main") &&
        !parent.querySelector("form, #prompt-textarea, nav, aside, [data-message-author-role='user']")
      ) {
        container = parent;
      }

      const clone = container.cloneNode(true);
      clone.querySelectorAll?.("button, svg, [role='toolbar'], [role='button'], img, .sr-only").forEach((n) => n.remove());
      const text = (clone.innerText || clone.textContent || "").trim();

      if (isValidAssistantText(text, promptText)) {
        const existingIndex = responses.findIndex((existing) => text.includes(existing) || existing.includes(text));
        if (existingIndex === -1) {
          responses.push(text);
        } else if (text.length > responses[existingIndex].length) {
          responses[existingIndex] = text;
        }
      }
    }
  }

  return responses;
}

/**
 * Checks if the generation stop button is currently active on the page.
 */
function isStopButtonVisible(adapter) {
  for (const selector of adapter.stopButtonSelectors) {
    const btn = document.querySelector(selector);
    if (btn && btn.offsetParent !== null) {
      return true;
    }
  }
  return false;
}

/**
 * Safely dispatches a message to the extension runtime without throwing on context invalidation.
 */
function safeSendMessage(message) {
  try {
    if (typeof chrome !== "undefined" && chrome.runtime?.id && chrome.runtime?.sendMessage) {
      chrome.runtime.sendMessage(message).catch((err) => {
        if (!err?.message?.includes?.("Extension context invalidated")) {
          console.debug("[AI Risk Assessment] Dispatch message error:", err);
        }
      });
    }
  } catch {
    // Gracefully handle context invalidation if extension was reloaded in background
  }
}

/**
 * Finalizes and dispatches the intercepted response payload.
 */
function finalizeResponse(promptPayload, responseText, adapter) {
  cleanupMonitor();

  const payload = {
    platform: promptPayload.platform,
    domain: promptPayload.domain,
    prompt: promptPayload.prompt,
    response: responseText,
    timestamp: new Date().toISOString(),
    url: promptPayload.url
  };

  console.log(
    `%c[AI Risk Assessment] Intercepted Response on ${adapter.name}:`,
    "color: #16a34a; font-weight: bold; font-size: 13px;",
    payload.response
  );
  console.log("[AI Risk Assessment] Complete Chat Session Payload:", payload);

  safeSendMessage({
    type: "RESPONSE_INTERCEPTED",
    payload
  });
}

let currentMonitoringPrompt = "";

/**
 * Stops any active response monitoring intervals or observers.
 */
function cleanupMonitor() {
  currentMonitoringPrompt = "";
  if (activeMonitoringTimer) {
    clearInterval(activeMonitoringTimer);
    activeMonitoringTimer = null;
  }
  if (activeObserver) {
    activeObserver.disconnect();
    activeObserver = null;
  }
}

/**
 * Monitors the real-time response stream and triggers completion when streaming finishes.
 */
function startResponseMonitoring(promptPayload, adapter) {
  // If already actively monitoring this exact prompt, do not reset baseline
  if (activeMonitoringTimer && currentMonitoringPrompt === promptPayload.prompt) {
    return;
  }
  cleanupMonitor();
  currentMonitoringPrompt = promptPayload.prompt;

  const initialPath = window.location.pathname;
  // Snapshot prior assistant responses in this conversation to ignore them
  const baselineResponses = getAllCurrentAssistantResponses(promptPayload.prompt);
  const baselineCount = baselineResponses.length;
  let lastObservedText = "";
  let stableRounds = 0;
  const startTime = Date.now();

  const checkProgress = () => {
    // If user explicitly leaves an active chat to go back to the root homepage, abort
    if (initialPath.startsWith("/c/") && (window.location.pathname === "/" || window.location.pathname === "")) {
      cleanupMonitor();
      return;
    }

    // If user switches from one chat thread to a completely different chat thread, abort
    if (initialPath.startsWith("/c/") && window.location.pathname.startsWith("/c/") && window.location.pathname !== initialPath) {
      cleanupMonitor();
      return;
    }

    const currentResponses = getAllCurrentAssistantResponses(promptPayload.prompt);
    let newResponseText = "";

    // 1. Check if a new turn was added beyond the baseline count
    if (currentResponses.length > baselineCount) {
      newResponseText = currentResponses[currentResponses.length - 1];
    } else if (currentResponses.length > 0) {
      // 2. Check the last turn to see if it grew longer or differed from the baseline snapshot
      const lastCandidate = currentResponses[currentResponses.length - 1];
      const baselineLast = baselineResponses[baselineResponses.length - 1] || "";
      if (lastCandidate !== baselineLast && isValidAssistantText(lastCandidate, promptPayload.prompt)) {
        newResponseText = lastCandidate;
      }
    }

    if (newResponseText) {
      if (newResponseText === lastObservedText) {
        stableRounds++;
      } else {
        stableRounds = 0;
        lastObservedText = newResponseText;
      }
    }

    const stopButtonPresent = isStopButtonVisible(adapter);
    const elapsedMs = Date.now() - startTime;

    // A response is complete only when the full stream finishes and text has stabilized
    const isComplete =
      lastObservedText &&
      !stopButtonPresent &&
      (stableRounds >= 4 || (elapsedMs > 2500 && stableRounds >= 2));

    if (isComplete) {
      finalizeResponse(promptPayload, lastObservedText, adapter);
    } else if (elapsedMs > 300000) {
      if (lastObservedText) {
        finalizeResponse(promptPayload, lastObservedText, adapter);
      } else {
        cleanupMonitor();
      }
    }
  };

  activeMonitoringTimer = setInterval(checkProgress, 500);

  try {
    activeObserver = new MutationObserver(() => {
      checkProgress();
    });
    activeObserver.observe(document.body, { childList: true, subtree: true, characterData: true });
  } catch (err) {
    console.debug("Could not attach MutationObserver for response:", err);
  }
}



let lastNetworkPromptCaptured = "";

/**
 * Dispatches the captured prompt payload and starts listening for the assistant response.
 */
function handlePromptCaptured(promptText, adapter) {
  const trimmed = (promptText || "").trim();
  if (!trimmed) return;

  // Debounce duplicate captures
  const now = Date.now();
  if ((trimmed === lastCapturedPrompt || trimmed === lastNetworkPromptCaptured) && now - lastCapturedTime < 1500) {
    return;
  }
  lastCapturedPrompt = trimmed;
  lastCapturedTime = now;

  const payload = {
    platform: adapter.name,
    domain: window.location.hostname,
    prompt: trimmed,
    timestamp: new Date().toISOString(),
    url: window.location.href
  };

  console.log(
    `%c[AI Risk Assessment] 📤 Outbound Prompt (DOM):`,
    "color: #0284c7; font-weight: bold; font-size: 13px;",
    payload.prompt
  );
  console.log("[AI Risk Assessment] Prompt Payload:", payload);

  safeSendMessage({
    type: "PROMPT_INTERCEPTED",
    payload
  });

  // Start monitoring the response stream fallback
  startResponseMonitoring(payload, adapter);
}


/**
 * Finds the prompt input element matching the platform adapter selectors.
 */
function findInputElement(adapter) {
  for (const selector of adapter.inputSelectors) {
    const el = document.querySelector(selector);
    if (el) return el;
  }
  return null;
}

/**
 * Reads text from an input or contenteditable element.
 */
function extractTextFromTarget(target, adapter) {
  if (!target) return "";
  if (typeof adapter?.extractText === "function") {
    const txt = adapter.extractText(target);
    if (txt) return txt;
  }
  if (target.tagName === "TEXTAREA" || target.tagName === "INPUT") {
    return (target.value || "").trim();
  }
  if (target.isContentEditable || target.getAttribute?.("contenteditable") === "true") {
    return (target.innerText || target.textContent || "").trim();
  }
  const editableParent = target.closest?.("[contenteditable='true'], textarea, [role='textbox']");
  if (editableParent) {
    return (editableParent.innerText || editableParent.value || editableParent.textContent || "").trim();
  }
  return "";
}

/**
 * Checks if an event target or its parent matches the send button.
 */
function isSendTrigger(target, adapter) {
  if (!target) return false;
  for (const selector of adapter.sendButtonSelectors) {
    if (target.matches?.(selector) || target.closest?.(selector)) {
      return true;
    }
  }
  // Check for SVG / button click in composer
  const btn = target.closest?.("button");
  if (btn) {
    const aria = (btn.getAttribute("aria-label") || "").toLowerCase();
    const testid = (btn.getAttribute("data-testid") || "").toLowerCase();
    if (aria.includes("send") || aria.includes("ask") || testid.includes("send")) {
      return true;
    }
  }
  return false;
}

/**
 * Attaches real-time key, input, and click listeners to intercept user prompt submissions.
 */
function attachPromptListeners(adapter) {
  // 1. Continuously buffer typed text from any input/contenteditable
  const updateDraft = (event) => {
    const text = extractTextFromTarget(event.target, adapter);
    if (text) {
      activePromptDraft = text;
    }
  };

  document.addEventListener("input", updateDraft, true);
  document.addEventListener("keyup", updateDraft, true);

  // 2. Capture Enter key press (without Shift/Ctrl/Alt/Meta) on input
  document.addEventListener(
    "keydown",
    (event) => {
      if (event.key === "Enter" && !event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey && !event.isComposing) {
        const inputEl = findInputElement(adapter) || document.activeElement;
        const currentText = extractTextFromTarget(inputEl, adapter) || activePromptDraft;
        if (currentText) {
          handlePromptCaptured(currentText, adapter);
          setTimeout(() => { activePromptDraft = ""; }, 500);
        }
      }
    },
    true // Capture phase to read input before the page clears it
  );

  // 3. Capture pointerdown and clicks on Send buttons
  const handleButtonSubmit = (event) => {
    if (isSendTrigger(event.target, adapter)) {
      const inputEl = findInputElement(adapter) || document.activeElement;
      const currentText = extractTextFromTarget(inputEl, adapter) || activePromptDraft;
      if (currentText) {
        handlePromptCaptured(currentText, adapter);
        setTimeout(() => { activePromptDraft = ""; }, 500);
      }
    }
  };

  document.addEventListener("pointerdown", handleButtonSubmit, true);
  document.addEventListener("click", handleButtonSubmit, true);

  console.debug(`[AI Risk Assessment] Prompt listener active for ${adapter.name}`);
}

/**
 * Listens for raw API payloads dispatched from the Main World network interceptor.
 */
function attachNetworkBridge(adapter) {
  window.addEventListener("message", (event) => {
    if (event.source !== window || !event.data?.type) return;

    if (event.data.type === "AI_RISK_NETWORK_PROMPT" && event.data.payload) {
      const payload = event.data.payload;
      lastNetworkPromptCaptured = payload.prompt || "";
      lastCapturedTime = Date.now();

      console.log(
        `%c[AI Risk Assessment] 📤 Outbound Prompt [${payload.model || "auto"}]:`,
        "color: #0284c7; font-weight: bold; font-size: 13px;",
        payload.prompt
      );
      console.log("[AI Risk Assessment] Prompt Payload:", payload);
      safeSendMessage({
        type: "PROMPT_INTERCEPTED",
        payload
      });

      // Start standby DOM monitor in case of stream handoff
      if (adapter) {
        startResponseMonitoring(payload, adapter);
      }
    }

    if (event.data.type === "AI_RISK_STREAM_HANDOFF" && event.data.payload) {
      const payload = event.data.payload;
      if (adapter) {
        startResponseMonitoring(payload, adapter);
      }
    }

    if (event.data.type === "AI_RISK_NETWORK_RESPONSE" && event.data.payload) {
      if (event.data.payload.response && event.data.payload.response.length > 0) {
        cleanupMonitor();
        const payload = event.data.payload;
        console.log(
          `%c[AI Risk Assessment] 📥 Inbound Response [${payload.model || "auto"}]:`,
          "color: #059669; font-weight: bold; font-size: 13px;",
          payload.response
        );
        console.log("[AI Risk Assessment] Full Session Payload:", payload);
        safeSendMessage({
          type: "RESPONSE_INTERCEPTED",
          payload
        });
      }
    }
  });
}

// Initialize content script on allowed domains
(async function init() {
  try {
    const allowedDomains = await getAllowedDomains();
    const hostname = normalizeDomain(window.location.hostname || window.location.href);
    const isAllowed = matchesAllowedDomain(hostname, allowedDomains);

    if (!isAllowed) {
      return;
    }

    console.log(`%c[AI Risk Assessment] Initialized on ${window.location.hostname}`, "color: #2563eb; font-weight: bold;");

    // Notify background service worker that this tab is active
    safeSendMessage({ type: "DOMAIN_STATUS_CHANGED", enabled: true });

    // Resolve platform adapter
    const adapter = typeof getPlatformAdapter === "function" ? getPlatformAdapter(hostname) : null;

    // Attach Main World network bridge listener
    attachNetworkBridge(adapter);

    // Attach DOM prompt listeners
    if (adapter) {
      attachPromptListeners(adapter);
    }
  } catch (error) {
    console.warn("AI Risk Assessment content script initialization error:", error);
  }
})();

