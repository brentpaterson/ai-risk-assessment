async function updateStatus() {
  const statusText = document.getElementById("statusText");
  const statusIndicator = document.getElementById("statusIndicator");

  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const rawUrl = tab?.url || tab?.pendingUrl || "";
    const hostname = rawUrl ? normalizeDomain(rawUrl) : "";
    const allowedDomains = await getAllowedDomains();
    const isEnabled = Boolean(hostname) && matchesAllowedDomain(hostname, allowedDomains);

    if (isEnabled) {
      statusText.textContent = `Active: ${hostname || "allowed domain"}`;
      statusText.className = "status-msg enabled";
      if (statusIndicator) statusIndicator.className = "status-dot enabled";
    } else {
      statusText.textContent = `Inactive: ${hostname || "this page"} is not monitored`;
      statusText.className = "status-msg disabled";
      if (statusIndicator) statusIndicator.className = "status-dot disabled";
    }

    // Synchronize icon with current status
    if (tab?.id && chrome?.runtime?.sendMessage) {
      chrome.runtime.sendMessage({ type: "DOMAIN_STATUS_CHANGED", enabled: isEnabled }).catch(() => {});
    }
  } catch (error) {
    console.warn("Could not check tab status:", error);
    statusText.textContent = "Disabled: unable to check page";
    statusText.className = "status-msg disabled";
    if (statusIndicator) statusIndicator.className = "status-dot disabled";
  }
}

document.addEventListener("DOMContentLoaded", updateStatus);




