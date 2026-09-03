/**
 * AI Risk Assessment - Logging Configuration Manager
 * Manages console logging preferences in chrome.storage.local.
 * Defaults to FALSE (no console logging by default).
 */

const AIRiskLoggingConfig = {
  STORAGE_KEY: "loggingEnabled",
  DEFAULT_STATE: false, // Default is OFF

  /**
   * Gets whether console logging is enabled. Defaults to false.
   */
  async isLoggingEnabled() {
    try {
      if (typeof chrome !== "undefined" && chrome.storage?.local) {
        const result = await chrome.storage.local.get(this.STORAGE_KEY);
        return result[this.STORAGE_KEY] === true;
      }
    } catch {}
    return this.DEFAULT_STATE;
  },

  /**
   * Sets whether console logging is enabled.
   */
  async setLoggingEnabled(enabled) {
    try {
      if (typeof chrome !== "undefined" && chrome.storage?.local) {
        await chrome.storage.local.set({ [this.STORAGE_KEY]: Boolean(enabled) });
        return true;
      }
    } catch {}
    return false;
  },

  /**
   * Listens for live updates to the logging preference and calls callback(enabled).
   */
  onLoggingChanged(callback) {
    if (typeof chrome !== "undefined" && chrome.storage?.onChanged) {
      chrome.storage.onChanged.addListener((changes, areaName) => {
        if (areaName === "local" && this.STORAGE_KEY in changes) {
          callback(changes[this.STORAGE_KEY].newValue === true);
        }
      });
    }
  }
};

if (typeof module !== "undefined" && module.exports) {
  module.exports = { AIRiskLoggingConfig };
}

