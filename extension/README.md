# AI Risk Assessment - Chrome Extension

Manifest V3 Chrome Extension module for the AI Risk Assessment project.

---

## 📁 Extension Structure

```text
extension/
├── manifest.json              # Extension metadata, permissions, & configuration
├── icons/                     # Extension icons (active & inactive variants)
│   ├── icon-16-on.png
│   ├── icon-16-off.png
│   ├── icon-48-on.png
│   ├── icon-48-off.png
│   ├── icon-128-on.png
│   └── icon-128-off.png
├── injected/                  # Main World scripts injected at document_start
│   └── network-interceptor.js # Hooks window.fetch to capture raw API JSON/SSE payloads
├── shared/                    # Shared utilities between background, content, and popup
│   ├── allowed-domains.js     # Domain normalization and allowlist matching logic
│   └── platform-adapters.js   # Selectors & text extraction for multi-LLM platforms
├── popup/                     # The UI popup when clicking the toolbar icon
│   ├── popup.html             # Popup layout (strictly no inline scripts)
│   ├── popup.css              # Popup styling (light & dark mode support)
│   └── popup.js               # Popup interactivity & status display
├── background/                # Background service worker (ephemeral)
│   └── service-worker.js      # Lifecycle events, tab tracking, & dynamic icons
├── content/                   # Content scripts injected into web pages
│   ├── content.js             # DOM prompt listeners, network event bridge, & response monitor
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
