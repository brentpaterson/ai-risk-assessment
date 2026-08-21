/**
 * Background Service Worker (Manifest V3)
 * 
 * Note: In Manifest V3, background scripts are ephemeral service workers.
 * They start when an event fires and terminate after ~30s of inactivity.
 * NEVER store persistent state in global JS variables; always use chrome.storage.
 */

// 1. Lifecycle: Triggered when extension is installed or updated
chrome.runtime.onInstalled.addListener(async (details) => {
  console.log('[Service Worker] Extension installed/updated:', details.reason);

  // Initialize default storage values if not already present
  const data = await chrome.storage.local.get(['clickCount', 'installedAt']);
  if (data.clickCount === undefined) {
    await chrome.storage.local.set({
      clickCount: 0,
      installedAt: new Date().toISOString()
    });
  }

  // Set initial badge background color
  await chrome.action.setBadgeBackgroundColor({ color: '#2563eb' });
});

// 2. Message Passing: Listen for messages from popup or content scripts
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  console.log('[Service Worker] Received message:', message, 'from:', sender);

  // Use an async IIFE and return true to keep the message channel open for async response
  (async () => {
    try {
      if (message.action === 'PING') {
        const { clickCount = 0 } = await chrome.storage.local.get('clickCount');
        sendResponse({
          reply: 'PONG from Background Service Worker!',
          storedCount: clickCount,
          receivedAt: new Date().toLocaleTimeString()
        });
      } else {
        sendResponse({ error: 'Unknown action' });
      }
    } catch (err) {
      console.error('[Service Worker] Error processing message:', err);
      sendResponse({ error: err.message });
    }
  })();

  return true; // Keeps the sendResponse callback valid asynchronously
});

