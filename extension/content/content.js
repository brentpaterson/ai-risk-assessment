// If the page is on an allowed domain, this script initializes AI Risk Assessment features.
(async function init() {
  try {
    const allowedDomains = await getAllowedDomains();
    const hostname = normalizeDomain(window.location.hostname || window.location.href);
    const isAllowed = matchesAllowedDomain(hostname, allowedDomains);

    if (!isAllowed) {
      return;
    }

    console.log("AI Risk Assessment active on allowed domain:", window.location.href);
    console.log("Allowed domains:", allowedDomains);

    // Notify background service worker that this tab is active
    if (chrome?.runtime?.sendMessage) {
      chrome.runtime.sendMessage({ type: "DOMAIN_STATUS_CHANGED", enabled: true }).catch(() => {});
    }
  } catch (error) {
    console.warn("AI Risk Assessment content script initialization error:", error);
  }
})();



