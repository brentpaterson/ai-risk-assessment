# AI Risk Assessment - Chrome Extension

Manifest V3 Chrome Extension module for the AI Risk Assessment project. Intercepts outbound user prompts and inbound AI model responses on approved LLM web platforms in real time.

---

## 📁 Extension Architecture & File Structure

```text
extension/
├── manifest.json                    # Extension metadata, permissions, & multi-script configuration
│
├── icons/                           # Toolbar & extension icons (active & inactive variants)
│   ├── icon-16-on.png
│   ├── icon-16-off.png
│   ├── icon-48-on.png
│   ├── icon-48-off.png
│   ├── icon-128-on.png
│   └── icon-128-off.png
│
├── shared/                          # Cross-context utilities (used by Background, Content, & Injected scripts)
│   ├── constants.js                 # Shared event action constants (AI_RISK_EVENTS)
│   ├── logging-config.js            # Logging configuration manager (controls on/off preferences)
│   ├── logger.js                    # Styled console badge logger with automatic secret & token redaction
│   ├── allowed-domains.js           # Domain normalization and whitelist matching rules
│   └── platform-adapters.js         # Selectors & DOM extraction configurations for ChatGPT, Claude, Gemini
│
├── injected/                        # Main World scripts (injected at document_start to hook page APIs)
│   ├── extractors/
│   │   ├── prompt-extractor.js      # Parses outbound prompts & attachment metadata from LLM request schemas
│   │   ├── response-extractor.js    # Extracts text from SSE chunks, JSON-patches, and delta streams
│   │   └── response-file-resolver.js # Detects & downloads generated response file attachments (CSV, PDF, XLSX, etc.)
│   ├── file-interceptor.js          # Captures user-uploaded files (picker, drop, paste) as UTF-8 or Base64
│   ├── stream-monitor.js            # Consumes ReadableStream responses, handles multi-part SSE & stream handoffs
│   ├── fetch-interceptor.js         # Hooks window.fetch to capture AI API endpoints & clone response streams
│   ├── websocket-interceptor.js     # Hooks window.WebSocket to decode conduit & Base64 live streaming frames
│   └── interceptor-main.js          # Entry point that registers fetch and WebSocket hooks in the Main World
│
├── content/                         # Isolated World scripts (DOM layer injected at document_idle)
│   ├── dom-prompt-listener.js       # Outbound: captures typing input, Enter key presses, & Send button clicks
│   ├── dom-response-monitor.js      # Inbound: tracks assistant turn counts, stop button, & text stability
│   ├── network-bridge.js            # Bridges window.postMessage events from Main World to Content Script
│   ├── content-main.js              # Entry point: checks domain whitelist & coordinates prompt/response handlers
│   └── content.css                  # Optional styles applied to injected page elements
│
├── background/                      # Background Service Worker (ephemeral event worker)
│   ├── service-worker.js            # Lifecycle listeners, active tab tracking, & dynamic icon badge updates
│   ├── crypto-helper.js             # Hybrid RSA-OAEP-256 + AES-256-GCM encryption via Web Crypto API
│   ├── log-saver.js                 # Deduplicates (Network over DOM), encrypts, & sends via Native Messaging
│   └── backend-dispatcher.js        # Optional real-time forwarding stub
│
└── popup/                           # Browser Action UI (toolbar popup)
    ├── popup.html                   # Popup layout (CSP compliant, no inline scripts)
    ├── popup.css                    # Popup styling with responsive layout
    └── popup.js                     # Popup interactivity, status badges, & settings display
```

---

## 🚀 How to Load in Google Chrome

1. Open Google Chrome.
2. In the address bar, navigate to: `chrome://extensions`
3. In the top-right corner, toggle **Developer mode** to **ON**.
4. Click the **Load unpacked** button in the top-left corner.
5. Select the **`extension`** subfolder (e.g. `ai-risk-assessment\extension`).
6. Pin the AI Risk Assessment extension to your toolbar.
