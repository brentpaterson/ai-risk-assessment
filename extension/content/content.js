/**
 * AI Risk Assessment - Content Script
 * Intercepts outbound user prompts on approved LLM web interfaces in real time.
 */

let activePromptDraft = "";
let lastCapturedPrompt = "";
let lastCapturedTime = 0;

/**
 * Dispatches the captured prompt payload to the background service worker.
 */
function handlePromptCaptured(promptText, adapter) {
  const trimmed = (promptText || "").trim();
  if (!trimmed) return;

  // Debounce duplicate captures (e.g. if Enter and Send click occur simultaneously)
  const now = Date.now();
  if (trimmed === lastCapturedPrompt && now - lastCapturedTime < 1000) {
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
    `%c[AI Risk Assessment] Intercepted Prompt on ${adapter.name}:`,
    "color: #2563eb; font-weight: bold; font-size: 13px;",
    payload.prompt
  );
  console.log("[AI Risk Assessment] Payload:", payload);

  if (chrome?.runtime?.sendMessage) {
    chrome.runtime.sendMessage({
      type: "PROMPT_INTERCEPTED",
      payload
    }).catch((err) => {
      console.debug("Could not dispatch prompt payload to background:", err);
    });
  }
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

  console.log(`%c[AI Risk Assessment] Prompt listener active for ${adapter.name}`, "color: #16a34a; font-weight: bold;");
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
    if (chrome?.runtime?.sendMessage) {
      chrome.runtime.sendMessage({ type: "DOMAIN_STATUS_CHANGED", enabled: true }).catch(() => {});
    }

    // Resolve platform adapter and attach prompt listeners
    const adapter = typeof getPlatformAdapter === "function" ? getPlatformAdapter(hostname) : null;
    if (adapter) {
      attachPromptListeners(adapter);
    }
  } catch (error) {
    console.warn("AI Risk Assessment content script initialization error:", error);
  }
})();





