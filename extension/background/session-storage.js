/**
 * AI Risk Assessment - Session Storage Manager (Background Worker)
 * Persists captured prompts, response turns, and full chat sessions to chrome.storage.local.
 */

const AIRiskStorageManager = {
  MAX_ENTRIES: 50,

  /**
   * Saves an intercepted prompt to local storage.
   */
  async savePrompt(promptPayload) {
    try {
      const { capturedPrompts = [] } = await chrome.storage.local.get("capturedPrompts");
      const updated = [promptPayload, ...capturedPrompts.slice(0, this.MAX_ENTRIES - 1)];
      await chrome.storage.local.set({ capturedPrompts: updated });
      return { success: true };
    } catch (err) {
      console.warn("[StorageManager] Could not save captured prompt:", err);
      return { success: false, error: err.message };
    }
  },

  /**
   * Saves an intercepted response turn to local storage.
   */
  async saveSession(sessionPayload) {
    try {
      const { capturedSessions = [] } = await chrome.storage.local.get("capturedSessions");
      const updated = [sessionPayload, ...capturedSessions.slice(0, this.MAX_ENTRIES - 1)];
      await chrome.storage.local.set({ capturedSessions: updated });
      return { success: true };
    } catch (err) {
      console.warn("[StorageManager] Could not save captured session:", err);
      return { success: false, error: err.message };
    }
  }
};

