/**
 * AI Risk Assessment - Logging Configuration Manager
 * Manages console logging preferences in chrome.storage.local.
 * Defaults to FALSE (no console logging by default).
 */

const AIRiskLoggingConfig = {
  STORAGE_KEY: "loggingEnabled",
  COMPLEX_STORAGE_KEY: "complexLoggingEnabled",
  DEFAULT_STATE: false, // Default is OFF

  /**
   * Gets whether standard console logging is enabled. Defaults to false.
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
   * Sets whether standard console logging is enabled.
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
   * Gets whether complex (verbose / diagnostic) logging is enabled. Defaults to false.
   */
  async isComplexLoggingEnabled() {
    try {
      if (typeof chrome !== "undefined" && chrome.storage?.local) {
        const result = await chrome.storage.local.get(this.COMPLEX_STORAGE_KEY);
        return result[this.COMPLEX_STORAGE_KEY] === true;
      }
    } catch {}
    return this.DEFAULT_STATE;
  },

  /**
   * Sets whether complex (verbose / diagnostic) logging is enabled.
   */
  async setComplexLoggingEnabled(enabled) {
    try {
      if (typeof chrome !== "undefined" && chrome.storage?.local) {
        await chrome.storage.local.set({ [this.COMPLEX_STORAGE_KEY]: Boolean(enabled) });
        return true;
      }
    } catch {}
    return false;
  },

  /**
   * Listens for live updates to logging preferences and calls callback({ loggingEnabled, complexLoggingEnabled }).
   */
  onLoggingChanged(callback) {
    if (typeof chrome !== "undefined" && chrome.storage?.onChanged) {
      chrome.storage.onChanged.addListener((changes, areaName) => {
        if (areaName === "local" && (this.STORAGE_KEY in changes || this.COMPLEX_STORAGE_KEY in changes)) {
          this.getAllConfig().then(callback);
        }
      });
    }
  },

  /**
   * Retrieves all logging config flags at once.
   */
  async getAllConfig() {
    try {
      if (typeof chrome !== "undefined" && chrome.storage?.local) {
        const res = await chrome.storage.local.get([this.STORAGE_KEY, this.COMPLEX_STORAGE_KEY]);
        return {
          loggingEnabled: res[this.STORAGE_KEY] === true,
          complexLoggingEnabled: res[this.COMPLEX_STORAGE_KEY] === true
        };
      }
    } catch {}
    return {
      loggingEnabled: this.DEFAULT_STATE,
      complexLoggingEnabled: this.DEFAULT_STATE
    };
  }
};

if (typeof module !== "undefined" && module.exports) {
  module.exports = { AIRiskLoggingConfig };
}

