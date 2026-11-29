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

1. **Prompt, File, & Response Capture (`extension/`)**: Captures outbound user prompts, user-uploaded prompt files, inbound AI responses, and downloadable AI-generated response files (filenames + UTF-8 text or Base64 contents up to 5 MB/file). Network/WebSocket stream interception is used as the primary source, falling back to DOM capture only when network interception is unavailable (never logging both for the same turn).
2. **Encrypted Silent Local Logging (`client-agent/`)**: The extension fetches the backend's RSA-2048 public key (provisioned by the installer to `%LocalAppData%\AIRiskAssessment\public_key.json`) via Chrome Native Messaging (`com.airisk.logger`), encrypts every entry with hybrid **RSA-OAEP-256 + AES-256-GCM** using Web Crypto, and pipes the ciphertext to `airisk-writer.exe` to append to `%LocalAppData%\AIRiskAssessment\pending_logs.jsonl` so local logs cannot be read without the backend's private key.
3. **Scheduled Batch Sync (6:00 AM / 6:00 PM)**: A windowless scheduled Windows task (`AIRiskAssessmentLogSync` running `airisk-uploader.exe`) wakes at 6am and 6pm (or on next boot/wake if the machine was off/asleep), atomically claims `pending_logs.jsonl`, posts the batch with machine/user attribution to the configured backend URL, and deletes the batch once confirmed (`200 OK`)—keeping logs queued if offline.
4. **Turn Pairing, Local LLM Risk Scoring, & Dashboard (`backend/`, `dashboard/`)**: The FastAPI + SQLite backend ingests batches, pairs each prompt with its response (`chat_turns`) and prompt/response files (`turn_files`), scores each turn locally via **Ollama** (`gemma2:9b`) guided by `backend/skills/risk-assessment/SKILL.md` across all 4 risk categories, and serves the interactive risk dashboard at `http://localhost:8000/`.

---

## 🚀 Setup & Network Deployment

For full step-by-step instructions on installing the LLM + Dashboard server on one computer and deploying the encrypted client + Chrome extension to other computers on your network, see **[DEPLOYMENT_GUIDE.md](DEPLOYMENT_GUIDE.md)**.

### Quick Start (Server Computer)
```powershell
powershell -ExecutionPolicy Bypass -File .\install-server.ps1
```
Then open the **Risk Dashboard** at `http://localhost:8000` and click **Deploy Client** to copy the one-line installer for other computers on your LAN (`irm http://<server-ip>:8000/api/client/install.ps1 | iex`).

### Manual / Single-PC Dev Setup

### 1. Install the Client Agent (Logger + 6am/6pm Uploader)
Run once in PowerShell from the repository root (no Administrator privileges required):
```powershell
powershell -ExecutionPolicy Bypass -File .\client-agent\install-dev.ps1
```
*(Optional: pass `-BackendUrl "http://<server-ip>:8000/api/logs/batch"` or edit `%LocalAppData%\AIRiskAssessment\config.json`.)*

This compiles `airisk-writer.exe` and `airisk-uploader.exe` using Windows' built-in .NET compiler, registers the `com.airisk.logger` Chrome Native Messaging host under `HKCU`, and registers the `AIRiskAssessmentLogSync` scheduled task for 6:00 AM and 6:00 PM.

### 2. Load the Chrome Extension
1. Open `chrome://extensions` and enable **Developer mode**.
2. Click **Load unpacked** and select the `extension/` folder (if previously loaded before the static `key` was added to `manifest.json`, remove the old entry and load it once so the pinned Extension ID `okcjejlmgffpepbaeipbfgjibnghgfnl` takes effect).
3. Prompts and responses will automatically append to `%LocalAppData%\AIRiskAssessment\pending_logs.jsonl`.

### 3. Run the Local LLM (Ollama), Backend, & Dashboard
```powershell
ollama pull gemma2:9b
uv sync --directory backend
uv run --directory backend uvicorn app.main:app --host 0.0.0.0 --port 8000
```
Open the **Risk Dashboard** at `http://localhost:8000` (API docs at `http://localhost:8000/docs`, Ollama health at `http://localhost:8000/api/llm/status`).

---

## 🛠️ Useful PowerShell Commands

```powershell
# View locally queued prompt/response logs
Get-Content "$env:LOCALAPPDATA\AIRiskAssessment\pending_logs.jsonl"

# Check the 6am/6pm scheduled task status & next run time
Get-ScheduledTask -TaskName "AIRiskAssessmentLogSync" | Get-ScheduledTaskInfo

# Trigger a batch sync immediately on demand
Start-ScheduledTask -TaskName "AIRiskAssessmentLogSync"

# Check the outcome of the last sync attempt
Get-Content "$env:LOCALAPPDATA\AIRiskAssessment\last_sync_status.json"

# Uninstall the local Native Messaging host & scheduled task
powershell -ExecutionPolicy Bypass -File .\client-agent\uninstall-dev.ps1
```
