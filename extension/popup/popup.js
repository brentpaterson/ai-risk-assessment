document.addEventListener('DOMContentLoaded', async () => {
  // DOM Elements
  const counterValue = document.getElementById('counterValue');
  const incrementBtn = document.getElementById('incrementBtn');
  const resetCounterBtn = document.getElementById('resetCounterBtn');
  const getStatsBtn = document.getElementById('getStatsBtn');
  const highlightBtn = document.getElementById('highlightBtn');
  const pingWorkerBtn = document.getElementById('pingWorkerBtn');
  const statusMessage = document.getElementById('statusMessage');

  const statsResults = document.getElementById('statsResults');
  const wordCount = document.getElementById('wordCount');
  const headingCount = document.getElementById('headingCount');
  const linkCount = document.getElementById('linkCount');

  // Helper: Display user feedback in status bar
  function setStatus(text, duration = 3000) {
    statusMessage.textContent = text;
    if (duration > 0) {
      setTimeout(() => {
        if (statusMessage.textContent === text) {
          statusMessage.textContent = 'Ready';
        }
      }, duration);
    }
  }

  // --- 1. Persistent Storage (chrome.storage.local) ---
  async function loadCounter() {
    try {
      const { clickCount = 0 } = await chrome.storage.local.get('clickCount');
      counterValue.textContent = clickCount;
    } catch (err) {
      console.error('Error loading counter:', err);
    }
  }

  incrementBtn.addEventListener('click', async () => {
    try {
      const { clickCount = 0 } = await chrome.storage.local.get('clickCount');
      const updated = clickCount + 1;
      await chrome.storage.local.set({ clickCount: updated });
      counterValue.textContent = updated;
      
      // Update badge on extension icon
      await chrome.action.setBadgeText({ text: String(updated) });
      await chrome.action.setBadgeBackgroundColor({ color: '#2563eb' });

      setStatus(`Counter updated to ${updated}`);
    } catch (err) {
      console.error('Failed to increment counter:', err);
      setStatus('Storage update failed');
    }
  });

  resetCounterBtn.addEventListener('click', async () => {
    try {
      await chrome.storage.local.set({ clickCount: 0 });
      counterValue.textContent = 0;
      await chrome.action.setBadgeText({ text: '' });
      setStatus('Counter reset to 0');
    } catch (err) {
      console.error('Failed to reset counter:', err);
      setStatus('Reset failed');
    }
  });

  // --- 2. Active Tab & Content Script Communication ---
  async function getActiveTab() {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    return tab;
  }

  getStatsBtn.addEventListener('click', async () => {
    try {
      const tab = await getActiveTab();
      if (!tab || !tab.id) {
        setStatus('No active tab found');
        return;
      }

      setStatus('Querying webpage...');
      const response = await chrome.tabs.sendMessage(tab.id, { action: 'GET_PAGE_STATS' });

      if (response) {
        wordCount.textContent = response.words.toLocaleString();
        headingCount.textContent = response.headings;
        linkCount.textContent = response.links;
        statsResults.classList.remove('hidden');
        setStatus('Page stats loaded');
      }
    } catch (err) {
      console.warn('Could not contact content script:', err);
      setStatus('Content script not active on this page (try refreshing the webpage)');
    }
  });

  highlightBtn.addEventListener('click', async () => {
    try {
      const tab = await getActiveTab();
      if (!tab || !tab.id) {
        setStatus('No active tab found');
        return;
      }

      const response = await chrome.tabs.sendMessage(tab.id, { action: 'TOGGLE_HEADINGS' });
      if (response) {
        setStatus(response.status);
      }
    } catch (err) {
      console.warn('Could not contact content script:', err);
      setStatus('Cannot modify this page (e.g. chrome:// or restricted page)');
    }
  });

  // --- 3. Background Service Worker Communication ---
  pingWorkerBtn.addEventListener('click', async () => {
    try {
      setStatus('Pinging background worker...');
      const response = await chrome.runtime.sendMessage({
        action: 'PING',
        timestamp: Date.now()
      });

      if (response && response.reply) {
        setStatus(`Worker replied: "${response.reply}"`);
      }
    } catch (err) {
      console.error('Error pinging background worker:', err);
      setStatus('Worker ping failed');
    }
  });

  // Initial load
  await loadCounter();
});

