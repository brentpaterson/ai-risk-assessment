/**
 * AI Risk Assessment - DOM Response Monitor (Content Script)
 * Monitors real-time assistant responses rendered in the DOM, tracking turn count, stop button, and text stability.
 */

const AIRiskDOMResponseMonitor = {
  activeTimer: null,
  activeObserver: null,
  currentMonitoringPrompt: "",

  /**
   * Validates whether an extracted text block is an actual AI assistant message.
   */
  isValidAssistantText(text, promptText = "") {
    if (!text || text.length < 2) return false;
    if (text === promptText) return false;
    if (promptText && text.toLowerCase().startsWith(promptText.toLowerCase()) && text.length === promptText.length) {
      return false;
    }

    const lower = text.toLowerCase();

    // Filter out thinking / reasoning headers
    if (lower === "thinking" || lower.startsWith("thought for") || lower.startsWith("thinking\n")) {
      return false;
    }

    // Filter out ChatGPT UI controls, buttons, placeholders, and disclaimers
    if (lower === "ask chatgpt" || lower === "log in" || lower === "sign up" || lower === "new chat") return false;
    if (lower.startsWith("how can i help") || lower.startsWith("what can i help with") || lower.startsWith("what are you working on")) return false;
    if (lower.includes("chatgpt is ai and can make mistakes")) return false;
    if (lower.includes("get responses tailored to you")) return false;
    if (lower.includes("log in to get answers based on saved chats")) return false;
    if (lower.includes("see plans and pricing")) return false;

    // Filter out sponsored ads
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
  },

  /**
   * Retrieves all valid assistant responses currently in the DOM.
   */
  getAllCurrentAssistantResponses(promptText = "") {
    const responses = [];

    // 1. Primary: Direct Assistant role containers
    const assistantNodes = document.querySelectorAll(
      "[data-message-author-role='assistant'], div[data-testid*='conversation-turn-assistant'], div.agent-turn, div.markdown"
    );

    for (const node of assistantNodes) {
      if (node.closest("nav, aside, header, footer, form, #prompt-textarea, [data-message-author-role='user']")) {
        continue;
      }
      const clone = node.cloneNode(true);
      clone.querySelectorAll?.("button, svg, [role='toolbar'], [role='button'], img, .sr-only, [data-testid*='thought'], [class*='thought'], details, summary").forEach((n) => n.remove());
      const text = (clone.innerText || clone.textContent || "").trim();
      if (this.isValidAssistantText(text, promptText)) {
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
        clone.querySelectorAll?.("button, svg, [role='toolbar'], [role='button'], img, .sr-only, [data-testid*='thought'], [class*='thought'], details, summary").forEach((n) => n.remove());
        const text = (clone.innerText || clone.textContent || "").trim();

        if (this.isValidAssistantText(text, promptText)) {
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
  },

  /**
   * Checks if the generation stop button is currently active on the page.
   */
  isStopButtonVisible(adapter) {
    if (!adapter?.stopButtonSelectors) return false;
    for (const selector of adapter.stopButtonSelectors) {
      const btn = document.querySelector(selector);
      if (btn && btn.offsetParent !== null) {
        return true;
      }
    }
    return false;
  },

  /**
   * Stops any active response monitoring intervals or observers.
   */
  cleanup() {
    this.currentMonitoringPrompt = "";
    if (this.activeTimer) {
      clearInterval(this.activeTimer);
      this.activeTimer = null;
    }
    if (this.activeObserver) {
      this.activeObserver.disconnect();
      this.activeObserver = null;
    }
  },

  /**
   * Monitors the real-time response stream and triggers completion when streaming finishes.
   */
  start(promptPayload, adapter, onFinalized) {
    // If already actively monitoring this exact prompt, do not reset baseline
    if (this.activeTimer && this.currentMonitoringPrompt === promptPayload.prompt) {
      return;
    }
    this.cleanup();
    this.currentMonitoringPrompt = promptPayload.prompt;

    const initialPath = window.location.pathname;
    const baselineResponses = this.getAllCurrentAssistantResponses(promptPayload.prompt);
    const baselineCount = baselineResponses.length;
    let lastObservedText = "";
    let stableRounds = 0;
    let lastMutationTime = Date.now();
    let lastTextChangeTime = Date.now();
    const startTime = Date.now();

    AIRiskLogger.logComplex("DOM", "🚀 startResponseMonitoring initiated. baseline count:", baselineCount);

    const checkProgress = () => {
      // If user explicitly navigates back to homepage or switches threads, abort
      if (initialPath.startsWith("/c/") && (window.location.pathname === "/" || window.location.pathname === "")) {
        this.cleanup();
        return;
      }
      if (initialPath.startsWith("/c/") && window.location.pathname.startsWith("/c/") && window.location.pathname !== initialPath) {
        this.cleanup();
        return;
      }

      const currentResponses = this.getAllCurrentAssistantResponses(promptPayload.prompt);
      let newResponseText = "";

      // 1. Check if a new turn was added beyond the baseline count
      if (currentResponses.length > baselineCount) {
        newResponseText = currentResponses[currentResponses.length - 1];
      } else if (currentResponses.length > 0) {
        // 2. Check the last turn to see if it grew longer or differed from the baseline snapshot
        const lastCandidate = currentResponses[currentResponses.length - 1];
        const baselineLast = baselineResponses[baselineResponses.length - 1] || "";
        if (lastCandidate !== baselineLast && this.isValidAssistantText(lastCandidate, promptPayload.prompt)) {
          newResponseText = lastCandidate;
        }
      }

      const now = Date.now();
      if (newResponseText) {
        if (newResponseText === lastObservedText) {
          stableRounds++;
        } else {
          stableRounds = 0;
          lastTextChangeTime = now;
          lastObservedText = newResponseText;
        }
      }

      const stopButtonPresent = this.isStopButtonVisible(adapter);
      const elapsedMs = now - startTime;
      const msSinceLastMutation = now - lastMutationTime;
      const msSinceLastTextChange = now - lastTextChangeTime;

      AIRiskLogger.logComplex("DOM", "🔍 Progress check:", {
        currentCount: currentResponses.length,
        candidatePreview: (newResponseText || "").slice(0, 30),
        stableRounds,
        stopBtn: stopButtonPresent,
        msSinceMutation: msSinceLastMutation
      });

      // Complete when:
      // 1. We have non-empty text
      // 2. Stop button is completely gone
      // 3. No DOM mutations for at least 1,000ms (typewriter animations and flushes fully complete)
      // 4. Text has stayed identical for at least 1,500ms (stableRounds >= 3 checks)
      const isComplete =
        lastObservedText &&
        !stopButtonPresent &&
        msSinceLastMutation >= 1000 &&
        msSinceLastTextChange >= 1500 &&
        stableRounds >= 3;

      if (isComplete) {
        AIRiskLogger.logComplex("DOM", "✅ Response complete detected! Length:", lastObservedText.length);
        this.cleanup();
        onFinalized(promptPayload, lastObservedText, adapter);
      } else if (elapsedMs > 300000) {
        this.cleanup();
        if (lastObservedText) {
          onFinalized(promptPayload, lastObservedText, adapter);
        }
      }
    };

    this.activeTimer = setInterval(checkProgress, 500);

    try {
      this.activeObserver = new MutationObserver(() => {
        lastMutationTime = Date.now();
      });
      this.activeObserver.observe(document.body, { childList: true, subtree: true, characterData: true });
    } catch (err) {
      console.debug("Could not attach MutationObserver for response:", err);
    }
  }
};

