# AI Risk Assessment

Enterprise AI chat risk monitoring system consisting of a client-side Chrome extension + silent local logger, a local-network LLM risk evaluation backend, and an analytics dashboard.

---

## 📁 Repository Structure

```text
ai-risk-assessment/
├── extension/                 # Manifest V3 Chrome Extension (fixed ID, network/DOM capture)
├── client-agent/              # Windows Native Messaging writer & local installer scripts
├── backend/                   # Local-network LLM risk evaluation service
├── dashboard/                 # Risk analytics & management dashboard
└── README.md                  # Project overview & setup
```

---

## 🔄 Application Flow

1. **Prompt & Response Capture (`extension/`)**: Captures outbound user prompts and inbound AI responses on supported chat platforms. Network/WebSocket stream interception is used as the primary source, falling back to DOM capture only when network interception is unavailable (never logging both for the same turn).
2. **Silent Single-File Logging (`client-agent/`)**: The extension sends each captured prompt or response via Chrome Native Messaging (`com.airisk.logger`) to a windowless Windows binary (`airisk-writer.exe`), which appends it as a JSON line to `%LocalAppData%\AIRiskAssessment\pending_logs.jsonl` with zero popups or user interruption.
3. **Scheduled Batch Sync (6:00 AM / 6:00 PM)**: A scheduled Windows client task wakes at 6am and 6pm (or on next boot/wake if the machine was off/asleep), reads all accumulated entries from `pending_logs.jsonl`, sends them to the backend server on the local network, and deletes the processed logs *(upcoming)*.
4. **Risk Scoring & Dashboard (`backend/`, `dashboard/`)**: The local-network LLM analyzes submitted turns across risk categories (secrets, PII, proprietary code, permission scope) and updates the dashboard.

---

## 🚀 Local Setup (Windows)

### 1. Register the Silent Local Log Writer
Run once in PowerShell from the repository root (no Administrator privileges required):
```powershell
powershell -ExecutionPolicy Bypass -File .\client-agent\install-dev.ps1
```
This compiles `airisk-writer.exe` using Windows' built-in .NET compiler and registers the `com.airisk.logger` Native Messaging host for Chrome under `HKCU`.

*(To remove the local host registration later, run `.\client-agent\uninstall-dev.ps1`.)*

### 2. Load the Chrome Extension
1. Open `chrome://extensions` and enable **Developer mode**.
2. Click **Load unpacked** and select the `extension/` folder (if previously loaded before the static `key` was added to `manifest.json`, remove the old entry and load it once so the pinned Extension ID `okcjejlmgffpepbaeipbfgjibnghgfnl` takes effect).
3. Prompts and responses will automatically append to `%LocalAppData%\AIRiskAssessment\pending_logs.jsonl`.
