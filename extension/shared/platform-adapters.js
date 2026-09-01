const PLATFORM_ADAPTERS = [
  {
    name: "ChatGPT",
    domains: ["chatgpt.com", "openai.com"],
    inputSelectors: [
      "#prompt-textarea",
      "div#prompt-textarea[contenteditable='true']",
      "div[contenteditable='true']",
      "div[data-placeholder*='Ask ChatGPT']",
      "div[data-placeholder*='Message']",
      "textarea[data-id='root']",
      "textarea[placeholder*='Message']",
      "textarea[placeholder*='Ask']",
      "div[role='textbox']"
    ],
    sendButtonSelectors: [
      "button[data-testid='send-button']",
      "button[data-testid='composer-speech-button'] + button",
      "button[aria-label*='Send prompt']",
      "button[aria-label*='Send']",
      "button[aria-label*='Ask']",
      "button.mb-1.mr-1"
    ],
    extractText(element) {
      if (!element) return "";
      if (element.tagName === "TEXTAREA" || element.tagName === "INPUT") {
        return element.value.trim();
      }
      return (element.innerText || element.textContent || "").trim();
    }
  },
  {
    name: "Claude",
    domains: ["claude.ai", "anthropic.com"],
    inputSelectors: [
      "div[contenteditable='true'].ProseMirror",
      "div[contenteditable='true']",
      "fieldset div[contenteditable='true']",
      "div[role='textbox']"
    ],
    sendButtonSelectors: [
      "button[aria-label*='Send Message']",
      "button[aria-label*='Send']",
      "fieldset button:not([disabled])"
    ],
    extractText(element) {
      if (!element) return "";
      return (element.innerText || element.textContent || "").trim();
    }
  },
  {
    name: "Gemini",
    domains: ["gemini.google.com", "bard.google.com"],
    inputSelectors: [
      "rich-textarea textarea",
      "div.ql-editor[contenteditable='true']",
      "div[contenteditable='true']",
      "div[role='textbox']"
    ],
    sendButtonSelectors: [
      "button.send-button",
      "button[aria-label*='Send message']",
      "button[aria-label*='Send']"
    ],
    extractText(element) {
      if (!element) return "";
      if (element.tagName === "TEXTAREA") return element.value.trim();
      return (element.innerText || element.textContent || "").trim();
    }
  },
  {
    name: "Generic LLM",
    domains: [],
    inputSelectors: [
      "textarea",
      "div[contenteditable='true']",
      "[role='textbox']"
    ],
    sendButtonSelectors: [
      "button[type='submit']",
      "button[aria-label*='Send']",
      "button[aria-label*='Submit']",
      "button"
    ],
    extractText(element) {
      if (!element) return "";
      if (element.tagName === "TEXTAREA" || element.tagName === "INPUT") {
        return element.value.trim();
      }
      return (element.innerText || element.textContent || "").trim();
    }
  }
];


/**
 * Resolves the platform adapter matching the current hostname.
 */
function getPlatformAdapter(hostname = window.location.hostname) {
  const normHost = typeof normalizeDomain === "function" ? normalizeDomain(hostname) : hostname.toLowerCase();

  for (const adapter of PLATFORM_ADAPTERS) {
    if (adapter.domains.some((d) => normHost === d || normHost.endsWith(`.${d}`))) {
      return adapter;
    }
  }

  // Return the generic fallback adapter
  return PLATFORM_ADAPTERS[PLATFORM_ADAPTERS.length - 1];
}

