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

/**
 * Initializes and wires up the console logging toggle.
 */
async function initLoggingToggle() {
  const loggingToggle = document.getElementById("loggingToggle");
  if (!loggingToggle || typeof AIRiskLoggingConfig === "undefined") return;

  // Load current saved state (defaults to false)
  const isEnabled = await AIRiskLoggingConfig.isLoggingEnabled();
  loggingToggle.checked = isEnabled;

  // Save changes on user toggle
  loggingToggle.addEventListener("change", async () => {
    await AIRiskLoggingConfig.setLoggingEnabled(loggingToggle.checked);
  });
}

document.addEventListener("DOMContentLoaded", () => {
  updateStatus();
  initLoggingToggle();
});
