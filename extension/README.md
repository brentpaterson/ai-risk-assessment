# AI Risk Assessment - Chrome Extension

Manifest V3 Chrome Extension module for the AI Risk Assessment project.

---

## 📁 Extension Structure

```text
extension/
├── manifest.json              # Extension metadata, permissions, & configuration
├── icons/                     # Extension icons (16x16, 48x48, 128x128)
│   ├── icon-16.png
│   ├── icon-48.png
│   └── icon-128.png
├── popup/                     # The UI popup when clicking the toolbar icon
│   ├── popup.html             # Popup layout (strictly no inline scripts)
│   ├── popup.css              # Popup styling (light & dark mode support)
│   └── popup.js               # Popup interactivity & message dispatching
├── background/                # Background service worker (ephemeral)
│   └── service-worker.js      # Lifecycle events & background listeners
├── content/                   # Content scripts injected into web pages
│   ├── content.js             # DOM manipulation & page interaction
│   └── content.css            # Styles applied to injected page elements
└── README.md                  # Extension documentation
```

---

## 🚀 How to Load in Google Chrome

1. Open Google Chrome.
2. In the address bar, navigate to: `chrome://extensions`
3. In the top-right corner, toggle **Developer mode** to **ON**.
4. Click the **Load unpacked** button in the top-left corner.
5. Select the **`extension`** subfolder (e.g. `ai-risk-assessment\extension`).
6. Pin the AI Risk Assessment extension to your toolbar.
