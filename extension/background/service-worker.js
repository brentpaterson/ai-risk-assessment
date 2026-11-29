importScripts(
  "/shared/constants.js",
  "/shared/allowed-domains.js",
  "/background/backend-dispatcher.js",
  "/background/crypto-helper.js",
  "/background/log-saver.js"
);

const ON_ICONS = {
  16: "/icons/icon-16-on.png",
  48: "/icons/icon-48-on.png",
  128: "/icons/icon-128-on.png"
};

const OFF_ICONS = {
  16: "/icons/icon-16-off.png",
  48: "/icons/icon-48-off.png",
  128: "/icons/icon-128-off.png"
};

// Set icon state for a specific tab and sync the global action icon
async function setIconState(tabId, enabled) {
  const iconPaths = enabled ? ON_ICONS : OFF_ICONS;

  if (tabId) {
    try {
      await chrome.action.setIcon({ tabId: Number(tabId), path: iconPaths });
    } catch {
      // Tab may have closed
    }
  }

  try {
    await chrome.action.setIcon({ path: iconPaths });
  } catch (error) {
    console.warn("Could not set global action icon:", error);
  }
}

// Update the icon based on a tab's URL
async function updateIconForTab(tabId) {
  if (!tabId) return;

  try {
    const tab = await chrome.tabs.get(tabId);
    const rawUrl = tab?.url || tab?.pendingUrl || "";
    const hostname = rawUrl ? normalizeDomain(rawUrl) : "";
    const allowedDomains = await getAllowedDomains();
    const enabled = Boolean(hostname) && matchesAllowedDomain(hostname, allowedDomains);

    await setIconState(tabId, enabled);
  } catch (error) {
    console.debug("Could not get tab for icon update:", tabId, error);
  }
}

// Query the active tab and update its icon immediately
async function updateActiveTabIcon() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (tab?.id) {
      await updateIconForTab(tab.id);
      return;
    }

    const [fallbackTab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (fallbackTab?.id) {
      await updateIconForTab(fallbackTab.id);
    }
  } catch (error) {
    console.warn("Could not query active tab:", error);
  }
}

// Listen for tab activation (switching tabs)
chrome.tabs.onActivated.addListener(({ tabId }) => {
  if (tabId) updateIconForTab(tabId);
});

// Listen for navigation and URL updates
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  const hasUrl = Boolean(tab?.url || changeInfo?.url);
  if (hasUrl || changeInfo?.status === "complete") {
    updateIconForTab(tabId);
  }
});

// Listen for window focus change (switching Chrome windows)
chrome.windows.onFocusChanged.addListener((windowId) => {
  if (windowId !== chrome.windows.WINDOW_ID_NONE) {
    updateActiveTabIcon();
  }
});

// Listen for direct status signals and intercepted prompts
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === AI_RISK_EVENTS.DOMAIN_STATUS_CHANGED) {
    const tabId = sender?.tab?.id;
    setIconState(tabId, Boolean(message.enabled));
    sendResponse({ ok: true });
    return true;
  }

  if (message?.type === AI_RISK_EVENTS.PROMPT_INTERCEPTED && message?.payload) {
    if (typeof AIRiskLogSaver !== "undefined") {
      AIRiskLogSaver.handlePrompt(message.payload);
    }
    AIRiskBackendDispatcher.dispatchPrompt(message.payload).then((res) => {
      sendResponse(res);
    });
    return true;
  }

  if (message?.type === AI_RISK_EVENTS.RESPONSE_INTERCEPTED && message?.payload) {
    if (typeof AIRiskLogSaver !== "undefined") {
      AIRiskLogSaver.handleResponse(message.payload);
    }
    AIRiskBackendDispatcher.dispatchSession(message.payload).then((res) => {
      sendResponse(res);
    });
    return true;
  }
});

// Lifecycle events
chrome.runtime.onInstalled.addListener(() => {
  // Purge any legacy prompt/session data previously written to disk
  chrome.storage.local.remove(["capturedPrompts", "capturedSessions"]).catch(() => {});
  if (typeof AIRiskCrypto !== "undefined") {
    AIRiskCrypto.refreshPublicKey().catch(() => {});
  }
  updateActiveTabIcon();
});

chrome.runtime.onStartup.addListener(() => {
  if (typeof AIRiskCrypto !== "undefined") {
    AIRiskCrypto.refreshPublicKey().catch(() => {});
  }
  updateActiveTabIcon();
});

updateActiveTabIcon();
