/**
 * AI Risk Assessment - Log Saver (Background Worker)
 * 
 * Manages saving outbound prompts and inbound responses to a 12-hour block log file:
 * - File naming: YYYY-MM-DD_6am-6pm.log or YYYY-MM-DD_6pm-6am.log
 * - Deduplication rule: Intercept takes priority over DOM.
 *   Only saves intercept if it exists, only saves DOM if intercept does not exist.
 *   Never saves both for the same turn.
 */

const AIRiskLogSaver = {
  // Ephemeral in-memory state for debounce and deduplication
  pendingDomPrompt: null,
  domPromptTimer: null,
  lastSavedPromptText: "",
  lastSavedPromptTime: 0,
  lastSavedPromptSource: "",

  pendingDomResponse: null,
  domResponseTimer: null,
  lastSavedResponseText: "",
  lastSavedResponseTime: 0,
  lastSavedResponseSource: "",

  // In-memory cache for the active 12-hour block content
  activeFileName: "",
  activeContent: "",

  /**
   * Computes the 12-hour block filename from a given date.
   * Blocks: 6am-6pm (06:00 - 17:59) and 6pm-6am (18:00 - 05:59 next day).
   * @param {Date} [date=new Date()]
   * @returns {string} E.g. "2026-10-08_6am-6pm.log" or "2026-10-08_6pm-6am.log"
   */
  getLogFileName(date = new Date()) {
    const d = new Date(date);
    const hours = d.getHours();
    let block = "";
    let fileDate = new Date(d);

    if (hours >= 6 && hours < 18) {
      block = "6am-6pm";
    } else {
      block = "6pm-6am";
      if (hours < 6) {
        // Hours 00:00 - 05:59 belong to the 6pm-6am block that started the previous evening
        fileDate.setDate(fileDate.getDate() - 1);
      }
    }

    const year = fileDate.getFullYear();
    const month = String(fileDate.getMonth() + 1).padStart(2, "0");
    const day = String(fileDate.getDate()).padStart(2, "0");

    return `${year}-${month}-${day}_${block}.log`;
  },

  /**
   * Formats a single log entry.
   */
  formatEntry(type, payload, resolvedSource) {
    const timestamp = payload.timestamp || new Date().toISOString();
    const platform = payload.platform || "ChatGPT";
    const model = payload.model || "auto";
    const content = type === "OUTBOUND PROMPT" ? (payload.prompt || "") : (payload.response || "");

    return [
      `================================================================================`,
      `[${timestamp}] ${type}`,
      `Platform: ${platform}`,
      `Model:    ${model}`,
      `Source:   ${resolvedSource}`,
      `URL:      ${payload.url || ""}`,
      `--------------------------------------------------------------------------------`,
      content,
      `================================================================================`,
      ``
    ].join("\n");
  },

  /**
   * Commits an entry to the active 12-hour block log file.
   */
  async commitEntry(type, payload, resolvedSource) {
    const targetFile = this.getLogFileName();
    const formatted = this.formatEntry(type, payload, resolvedSource);

    // Load active buffer from chrome.storage.session (RAM only) if needed
    if (this.activeFileName !== targetFile) {
      this.activeFileName = targetFile;
      this.activeContent = "";
      if (typeof chrome !== "undefined" && chrome.storage?.session) {
        try {
          const stored = await chrome.storage.session.get("aiRiskActiveLog");
          if (stored?.aiRiskActiveLog?.fileName === targetFile) {
            this.activeContent = stored.aiRiskActiveLog.content || "";
          }
        } catch {}
      }
    }

    this.activeContent += formatted;

    // Persist in RAM session storage
    if (typeof chrome !== "undefined" && chrome.storage?.session) {
      try {
        await chrome.storage.session.set({
          aiRiskActiveLog: {
            fileName: this.activeFileName,
            content: this.activeContent
          }
        });
      } catch {}
    }

    // Save to disk
    await this.saveToDisk(this.activeFileName, this.activeContent);
  },

  /**
   * Initializes the active log session in memory. Does NOT write to disk.
   */
  async init() {
    const targetFile = this.getLogFileName();
    this.activeFileName = targetFile;
    if (typeof chrome !== "undefined" && chrome.storage?.session) {
      try {
        const stored = await chrome.storage.session.get("aiRiskActiveLog");
        if (stored?.aiRiskActiveLog?.fileName === targetFile && stored.aiRiskActiveLog.content) {
          this.activeContent = stored.aiRiskActiveLog.content;
        }
      } catch {}
    }
  },

  /**
   * Writes the log content to disk. Only called when an actual prompt or response is committed.
   */
  async saveToDisk(fileName, fullContent) {
    if (typeof chrome === "undefined" || !chrome.downloads?.download) {
      console.warn("[AIRiskLogSaver] chrome.downloads API not available");
      return;
    }

    try {
      const base64Content = btoa(unescape(encodeURIComponent(fullContent)));
      const dataUrl = `data:text/plain;base64,${base64Content}`;

      const attemptDownload = (folderName) => {
        chrome.downloads.download(
          {
            url: dataUrl,
            filename: `${folderName}/${fileName}`,
            conflictAction: "overwrite",
            saveAs: false
          },
          (downloadId) => {
            if (chrome.runtime.lastError) {
              const errMsg = chrome.runtime.lastError.message || "";
              console.warn(`[AIRiskLogSaver] Could not save into '${folderName}':`, errMsg);
              if (
                folderName === ".ai-risk-logs" &&
                (errMsg.includes("filename") || errMsg.includes("reserved") || errMsg.includes("invalid"))
              ) {
                console.log("[AIRiskLogSaver] Retrying with standard folder: ai-risk-logs");
                attemptDownload("ai-risk-logs");
              }
            } else {
              console.log(`[AIRiskLogSaver] ✅ Log written: ${folderName}/${fileName} (ID: ${downloadId})`);
            }
          }
        );
      };

      attemptDownload(".ai-risk-logs");
    } catch (err) {
      console.error("[AIRiskLogSaver] Error writing log file:", err);
    }
  },

  /**
   * Handles an outbound prompt event.
   * Deduplication: If intercept exists, only save intercept. If intercept does not exist, save DOM.
   */
  handlePrompt(payload) {
    if (!payload?.prompt) return;
    const now = Date.now();
    const isNetwork = payload.source === "network";

    if (isNetwork) {
      // Network intercept arrived! Cancel any pending DOM prompt.
      if (this.domPromptTimer) {
        clearTimeout(this.domPromptTimer);
        this.domPromptTimer = null;
        this.pendingDomPrompt = null;
      }

      // Prevent duplicate network prompt if dispatched repeatedly within 2s
      if (
        this.lastSavedPromptText === payload.prompt &&
        this.lastSavedPromptSource === "network" &&
        now - this.lastSavedPromptTime < 2000
      ) {
        return;
      }

      this.lastSavedPromptText = payload.prompt;
      this.lastSavedPromptTime = now;
      this.lastSavedPromptSource = "network";

      this.commitEntry("OUTBOUND PROMPT", payload, "Network Intercept");
    } else {
      // DOM prompt arrived.
      // If a network prompt for this exact text was already saved recently, ignore DOM.
      if (
        this.lastSavedPromptText === payload.prompt &&
        this.lastSavedPromptSource === "network" &&
        now - this.lastSavedPromptTime < 4000
      ) {
        return;
      }

      // Hold DOM prompt briefly (750ms) to see if network intercept fires.
      if (this.domPromptTimer) clearTimeout(this.domPromptTimer);
      this.pendingDomPrompt = payload;

      this.domPromptTimer = setTimeout(() => {
        // Network intercept never arrived! Commit DOM prompt.
        if (this.pendingDomPrompt) {
          const domPayload = this.pendingDomPrompt;
          this.pendingDomPrompt = null;
          this.domPromptTimer = null;

          this.lastSavedPromptText = domPayload.prompt;
          this.lastSavedPromptTime = Date.now();
          this.lastSavedPromptSource = "dom";

          this.commitEntry("OUTBOUND PROMPT", domPayload, "DOM");
        }
      }, 750);
    }
  },

  /**
   * Handles an inbound response event.
   * Deduplication: If intercept exists, only save intercept. If intercept does not exist, save DOM.
   */
  handleResponse(payload) {
    if (!payload?.response) return;
    const now = Date.now();
    const isNetwork = payload.source === "network";

    if (isNetwork) {
      // Network intercept response arrived! Cancel any pending DOM response.
      if (this.domResponseTimer) {
        clearTimeout(this.domResponseTimer);
        this.domResponseTimer = null;
        this.pendingDomResponse = null;
      }

      // Prevent duplicate network response
      if (
        this.lastSavedResponseText === payload.response &&
        this.lastSavedResponseSource === "network" &&
        now - this.lastSavedResponseTime < 3000
      ) {
        return;
      }

      this.lastSavedResponseText = payload.response;
      this.lastSavedResponseTime = now;
      this.lastSavedResponseSource = "network";

      this.commitEntry("INBOUND RESPONSE", payload, "Network Intercept");
    } else {
      // DOM response arrived.
      // If a network response was already saved recently for this turn, ignore DOM.
      if (
        this.lastSavedResponseSource === "network" &&
        now - this.lastSavedResponseTime < 6000
      ) {
        return;
      }

      // Hold DOM response briefly (1200ms) to ensure network stream hasn't just completed.
      if (this.domResponseTimer) clearTimeout(this.domResponseTimer);
      this.pendingDomResponse = payload;

      this.domResponseTimer = setTimeout(() => {
        if (this.pendingDomResponse) {
          const domPayload = this.pendingDomResponse;
          this.pendingDomResponse = null;
          this.domResponseTimer = null;

          this.lastSavedResponseText = domPayload.response;
          this.lastSavedResponseTime = Date.now();
          this.lastSavedResponseSource = "dom";

          this.commitEntry("INBOUND RESPONSE", domPayload, "DOM");
        }
      }, 1200);
    }
  }
};

if (typeof module !== "undefined" && module.exports) {
  module.exports = { AIRiskLogSaver };
}

