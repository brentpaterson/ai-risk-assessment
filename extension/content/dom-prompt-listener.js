/**
 * AI Risk Assessment - DOM Prompt Listener (Content Script)
 * Intercepts user prompt submissions in the web UI via typing input, Enter key presses, and Send button clicks.
 */

const AIRiskDOMPromptListener = {
  activeDraft: "",
  lastCapturedPrompt: "",
  lastCapturedTime: 0,

  /**
   * Finds the prompt input element matching the platform adapter selectors.
   */
  findInputElement(adapter) {
    for (const selector of adapter.inputSelectors) {
      const el = document.querySelector(selector);
      if (el) return el;
    }
    return null;
  },

  /**
   * Reads text from an input or contenteditable element.
   */
  extractTextFromTarget(target, adapter) {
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
  },

  /**
   * Checks if an event target or its parent matches the send button.
   */
  isSendTrigger(target, adapter) {
    if (!target) return false;
    for (const selector of adapter.sendButtonSelectors) {
      if (target.matches?.(selector) || target.closest?.(selector)) {
        return true;
      }
    }
    const btn = target.closest?.("button");
    if (btn) {
      const aria = (btn.getAttribute("aria-label") || "").toLowerCase();
      const testid = (btn.getAttribute("data-testid") || "").toLowerCase();
      if (aria.includes("send") || aria.includes("ask") || testid.includes("send")) {
        return true;
      }
    }
    return false;
  },

  /**
   * Checks if there are staged files waiting to be submitted with the prompt.
   */
  hasStagedFiles() {
    return (
      typeof AIRiskNetworkBridge !== "undefined" &&
      Array.isArray(AIRiskNetworkBridge.stagedFilesSnapshot) &&
      AIRiskNetworkBridge.stagedFilesSnapshot.length > 0
    );
  },

  /**
   * Attaches real-time key, input, and click listeners to intercept user prompt submissions.
   */
  attach(adapter, onPromptCaptured) {
    // 1. Continuously buffer typed text from any input/contenteditable
    const updateDraft = (event) => {
      const text = this.extractTextFromTarget(event.target, adapter);
      if (text) {
        this.activeDraft = text;
      }
    };

    document.addEventListener("input", updateDraft, true);
    document.addEventListener("keyup", updateDraft, true);

    // 2. Capture Enter key press on input
    document.addEventListener(
      "keydown",
      (event) => {
        if (event.key === "Enter" && !event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey && !event.isComposing) {
          const inputEl = this.findInputElement(adapter) || document.activeElement;
          const currentText = this.extractTextFromTarget(inputEl, adapter) || this.activeDraft;
          if (currentText || this.hasStagedFiles()) {
            onPromptCaptured(currentText || "", adapter);
            setTimeout(() => { this.activeDraft = ""; }, 500);
          }
        }
      },
      true
    );

    // 3. Capture pointerdown and clicks on Send buttons
    const handleButtonSubmit = (event) => {
      if (this.isSendTrigger(event.target, adapter)) {
        const inputEl = this.findInputElement(adapter) || document.activeElement;
        const currentText = this.extractTextFromTarget(inputEl, adapter) || this.activeDraft;
        if (currentText || this.hasStagedFiles()) {
          onPromptCaptured(currentText || "", adapter);
          setTimeout(() => { this.activeDraft = ""; }, 500);
        }
      }
    };

    document.addEventListener("pointerdown", handleButtonSubmit, true);
    document.addEventListener("click", handleButtonSubmit, true);
  }
};
