/**
 * Content Script
 * 
 * Runs in an isolated execution world within the context of loaded web pages.
 * Can read and manipulate the page DOM, and communicate with popup/background via messages.
 */

console.log('[Content Script] Chrome Extension Starter loaded on:', window.location.href);

let headingsHighlighted = false;

// Helper: Show non-intrusive toast in page
function showToast(message) {
  let toast = document.getElementById('__ext_starter_toast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = '__ext_starter_toast';
    document.body.appendChild(toast);
  }

  toast.textContent = message;
  toast.classList.add('__ext_visible');

  setTimeout(() => {
    toast.classList.remove('__ext_visible');
  }, 2500);
}

// Batch DOM element class toggling using requestAnimationFrame to prevent jank
async function batchToggleClass(elements, className, shouldAdd) {
  const BATCH_SIZE = 20;
  for (let i = 0; i < elements.length; i += BATCH_SIZE) {
    await new Promise((resolve) => {
      requestAnimationFrame(() => {
        const batch = elements.slice(i, i + BATCH_SIZE);
        batch.forEach((el) => {
          if (shouldAdd) {
            el.classList.add(className);
          } else {
            el.classList.remove(className);
          }
        });
        resolve();
      });
    });
  }
}

// Listen for messages from popup
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  (async () => {
    try {
      if (message.action === 'GET_PAGE_STATS') {
        const text = document.body ? document.body.innerText || '' : '';
        const words = text.trim() ? text.trim().split(/\s+/).length : 0;
        const headings = document.querySelectorAll('h1, h2, h3, h4, h5, h6').length;
        const links = document.querySelectorAll('a').length;

        showToast(`📊 Page Stats: ${words.toLocaleString()} words, ${headings} headings, ${links} links`);

        sendResponse({
          words,
          headings,
          links,
          url: window.location.href,
          title: document.title
        });
      } else if (message.action === 'TOGGLE_HEADINGS') {
        const headingElements = Array.from(document.querySelectorAll('h1, h2, h3, h4, h5, h6'));
        headingsHighlighted = !headingsHighlighted;

        await batchToggleClass(headingElements, '__ext_starter_highlight', headingsHighlighted);

        const status = headingsHighlighted
          ? `Highlighted ${headingElements.length} heading(s)`
          : 'Removed heading highlights';

        showToast(`✏️ ${status}`);
        sendResponse({ status, count: headingElements.length, isHighlighted: headingsHighlighted });
      } else {
        sendResponse({ error: 'Unknown action' });
      }
    } catch (err) {
      console.error('[Content Script] Message handling error:', err);
      sendResponse({ error: err.message });
    }
  })();

  return true; // Keep channel open for async response
});

