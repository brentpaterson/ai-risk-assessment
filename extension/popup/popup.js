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
 * Initializes and wires up console logging and complex logging toggles.
 */
async function initLoggingToggle() {
  const loggingToggle = document.getElementById("loggingToggle");
  const complexLoggingRow = document.getElementById("complexLoggingRow");
  const complexLoggingToggle = document.getElementById("complexLoggingToggle");

  if (!loggingToggle || typeof AIRiskLoggingConfig === "undefined") return;

  // Load current saved state
  const { loggingEnabled, complexLoggingEnabled } = await AIRiskLoggingConfig.getAllConfig();
  loggingToggle.checked = loggingEnabled;
  if (complexLoggingToggle) {
    complexLoggingToggle.checked = complexLoggingEnabled;
  }

  // Update visibility of the complex logging row
  const updateVisibility = (isConsoleOn) => {
    if (complexLoggingRow) {
      complexLoggingRow.style.display = isConsoleOn ? "flex" : "none";
    }
  };

  updateVisibility(loggingEnabled);

  // Main console logging toggle handler
  loggingToggle.addEventListener("change", async () => {
    const isChecked = loggingToggle.checked;
    await AIRiskLoggingConfig.setLoggingEnabled(isChecked);
    updateVisibility(isChecked);

    // If main logging is turned off, automatically disable complex logging
    if (!isChecked && complexLoggingToggle) {
      complexLoggingToggle.checked = false;
      await AIRiskLoggingConfig.setComplexLoggingEnabled(false);
    }
  });

  // Complex logging toggle handler
  if (complexLoggingToggle) {
    complexLoggingToggle.addEventListener("change", async () => {
      await AIRiskLoggingConfig.setComplexLoggingEnabled(complexLoggingToggle.checked);
    });
  }
}

document.addEventListener("DOMContentLoaded", () => {
  updateStatus();
  initLoggingToggle();
});
