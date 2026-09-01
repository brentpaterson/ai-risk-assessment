importScripts("/shared/allowed-domains.js");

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
  if (message?.type === "DOMAIN_STATUS_CHANGED") {
    const tabId = sender?.tab?.id;
    setIconState(tabId, Boolean(message.enabled));
    sendResponse({ ok: true });
    return true;
  }

  if (message?.type === "PROMPT_INTERCEPTED" && message?.payload) {
    const { platform, domain, prompt } = message.payload;
    console.log(`[ServiceWorker] Intercepted prompt on ${platform} (${domain}):`, prompt);

    (async () => {
      try {
        const { capturedPrompts = [] } = await chrome.storage.local.get("capturedPrompts");
        const updated = [message.payload, ...capturedPrompts.slice(0, 49)];
        await chrome.storage.local.set({ capturedPrompts: updated });
        sendResponse({ success: true });
      } catch (err) {
        console.warn("[ServiceWorker] Could not save captured prompt:", err);
        sendResponse({ success: false, error: err.message });
      }
    })();

    return true;
  }

  if (message?.type === "RESPONSE_INTERCEPTED" && message?.payload) {
    const { platform, domain, prompt, response } = message.payload;
    console.log(`[ServiceWorker] Intercepted response on ${platform} (${domain}):`, response);
    console.log("[ServiceWorker] Full Turn:", { prompt, response });

    (async () => {
      try {
        const { capturedSessions = [] } = await chrome.storage.local.get("capturedSessions");
        const updated = [message.payload, ...capturedSessions.slice(0, 49)];
        await chrome.storage.local.set({ capturedSessions: updated });
        sendResponse({ success: true });
      } catch (err) {
        console.warn("[ServiceWorker] Could not save captured response session:", err);
        sendResponse({ success: false, error: err.message });
      }
    })();

    return true;
  }
});


// Lifecycle events
chrome.runtime.onInstalled.addListener(() => {
  updateActiveTabIcon();
});

chrome.runtime.onStartup.addListener(() => {
  updateActiveTabIcon();
});

updateActiveTabIcon();






