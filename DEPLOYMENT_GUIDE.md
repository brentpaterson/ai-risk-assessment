# Deployment & Setup Guide

This guide walks through setting up the **AI Risk Assessment** system across your local network in two steps:
1. **Install the Server** on the computer hosting the local LLM (Ollama), Backend API, RSA encryption keys, and Dashboard.
2. **Install the Client** on any other Windows computer on the same network—served directly from your LLM server with **no Git, Python, or manual IP/key editing needed**.

---

## 📋 What You Need (Prerequisites)

### 1. Server Computer (Hosts the Local LLM, Backend, & Dashboard)
- **OS**: Windows 10 or Windows 11 (64-bit)
- **Hardware**: Recommended **16 GB+ RAM** and a dedicated GPU with **8–12 GB+ VRAM** (for running `gemma2:9b` 4-bit GGUF smoothly; CPU-only works too, just slower)
- **Disk Space**: ~8 GB free (for Ollama + `gemma2:9b` + Python environment)
- **Internet Access (during initial install only)**: Needed once to install `uv`, `Ollama`, Python packages, and download `gemma2:9b`. After setup, everything runs 100% locally on your LAN.
- **Permissions**: Run PowerShell **as Administrator** once during server setup so Windows Firewall port `8000` is opened automatically for other LAN computers. *(You can still install without Admin rights and open the firewall port afterward.)*

### 2. Client Computers (Monitored Employee / Test PCs)
- **OS**: Windows 10 or Windows 11 (64-bit) with **Google Chrome**
- **Network**: Connected to the same local network (Wi-Fi or Ethernet) as the Server Computer
- **No extra software required**: No Git, no Python, no Ollama, and **no Administrator privileges** required. (Uses Windows' built-in `.NET` compiler to build the local writer/uploader.)

---

## 🖥️ Part 1: Set Up the LLM & Dashboard Server Computer

1. **Get the repository onto the Server Computer** (either `git clone` or copy the project folder, e.g., `C:\ai-risk-assessment`).

2. **Open PowerShell as Administrator** in the repository folder and run:
   ```powershell
   powershell -ExecutionPolicy Bypass -File .\install-server.ps1
   ```
   **What `install-server.ps1` does automatically:**
   - Installs **`uv`** (Python environment manager) if missing
   - Installs **`Ollama`** if missing, starts it, and pulls **`gemma2:9b`**
   - Creates `backend/.venv` and installs all Python dependencies (`fastapi`, `uvicorn`, `cryptography`, `pypdf`, `openpyxl`, `httpx`)
   - Initializes the SQLite database (`backend/data/airisk.db`) and generates a unique **RSA-2048 encryption keypair** (`backend/data/keys/private_key.pem` & `public_key.pem`)
   - Opens Windows Firewall **TCP port 8000** for Private & Domain networks
   - Registers a background Windows Scheduled Task (`AIRiskAssessmentBackend`) that starts the backend + dashboard silently now and automatically on every future login

   *(Optional flags: `-Model "gemma3:12b"` to pick a different Ollama model, `-Port 8000` to change port, `-RequireEncryption` to reject any unencrypted client logs, `-SkipModelPull` if already pulled.)*

3. **Verify the Server is Ready:**
   - Open the Dashboard in your browser on the Server Computer:
     `http://localhost:8000`
   - Confirm the top-right pill turns green: **`Ollama Ready · gemma2:9b`**.
   - Note the **LAN Dashboard URL** and **Client Install Command** printed at the end of `install-server.ps1` (for example, `http://192.168.1.50:8000`). You can also view/copy them anytime by clicking **Deploy Client** in the Dashboard header.

> **Tip:** Make sure the Server Computer's Windows network profile is set to **Private** (Windows Settings → Network & internet → Properties → **Private network**) so Windows Firewall allows incoming LAN connections on port `8000`.

---

## 💻 Part 2: Install on Other Computers on the Network

You do **not** need to copy the repository or install Git/Python on client computers. Your LLM server packages and serves everything automatically (including its RSA-2048 public key and LAN server address).

### Option A — One-Line PowerShell Install (Fastest)
On any Windows computer on the same network, open a normal PowerShell window (no Admin needed) and run the command shown in your Dashboard's **Deploy Client** modal:

```powershell
irm http://<SERVER-IP>:8000/api/client/install.ps1 | iex
```
*(Replace `<SERVER-IP>` with your Server Computer's LAN IP, e.g., `192.168.1.50`.)*

### Option B — Offline / Browser Download (No `irm` Command)
1. Open `http://<SERVER-IP>:8000` in Chrome on the client PC (or download on a USB stick from the server) and click **Deploy Client → Download airisk-client-package.zip**.
2. Extract the ZIP anywhere and run:
   ```powershell
   powershell -ExecutionPolicy Bypass -File .\install-client.ps1
   ```

**What the client installer sets up in `%LocalAppData%\AIRiskAssessment\`:**
- `extension/` — Ready-to-load Manifest V3 Chrome extension
- `bin\airisk-writer.exe` — Silent Chrome Native Messaging log writer
- `bin\airisk-uploader.exe` — Windowless 6:00 AM / 6:00 PM scheduled batch uploader
- `public_key.json` — Your server's RSA-2048 public key (encrypts every log entry before writing to disk)
- `config.json` — Pre-configured with `http://<SERVER-IP>:8000/api/logs/batch`
- Registry key `HKCU:\Software\Google\Chrome\NativeMessagingHosts\com.airisk.logger`
- Windows Scheduled Task `AIRiskAssessmentLogSync` (runs daily at 6:00 AM & 6:00 PM, plus on next wake/boot if missed)

### Final Step on Each Client PC: Load the Extension in Chrome (10 Seconds)
The installer automatically copies the extension folder path to the clipboard:
1. Open **Google Chrome** and navigate to `chrome://extensions`.
2. Toggle **Developer mode** ON (top-right corner).
3. Click **Load unpacked** (top-left), paste (`Ctrl+V`) `%LocalAppData%\AIRiskAssessment\extension`, and click **Select Folder**.
4. If ChatGPT was already open in a tab, refresh (`F5`) that tab once.

*(Enterprise note: On domain-joined corporate PCs, IT can deploy the extension silently without Developer mode by hosting a signed `.crx` on the server and pushing Chrome's `ExtensionInstallForcelist` Group Policy.)*

---

## ✅ Part 3: Verify the Full End-to-End Flow

1. **Generate a Test Turn on a Client PC:**
   - Open `https://chatgpt.com`, send a test prompt (optionally attach a small `.txt`/`.csv` file), and wait for ChatGPT to finish responding.
2. **Confirm Local Logs Are Encrypted on Disk (Client PC):**
   ```powershell
   Get-Content "$env:LOCALAPPDATA\AIRiskAssessment\pending_logs.jsonl"
   ```
   You should see JSON lines with `"encrypted":true,"alg":"RSA-OAEP-256+AES-256-GCM",...` and **zero readable prompt/response text**.
3. **Trigger Immediate Sync (instead of waiting for 6:00 AM / 6:00 PM):**
   ```powershell
   Start-ScheduledTask -TaskName "AIRiskAssessmentLogSync"
   Start-Sleep -Seconds 2
   Get-Content "$env:LOCALAPPDATA\AIRiskAssessment\last_sync_status.json"
   ```
   Confirm `"status": "ok"` and `"httpStatus": 200`.
4. **Inspect the Scored Turn on the Dashboard:**
   - Open `http://<SERVER-IP>:8000` (or `http://localhost:8000` on the server).
   - The new turn appears automatically, gets decrypted and paired by the backend, and is scored by Ollama across all 4 categories (**Secrets & Credentials**, **PII / HIPAA / GDPR**, **Intellectual Property**, **Permission Scope Risk**).
   - Click the row to inspect the full prompt, response, attached files, and findings.

---

## ⚙️ Part 4: Day-to-Day Operations & Troubleshooting

### Customizing the Risk Policy (`SKILL.md`)
- Edit `backend/skills/risk-assessment/SKILL.md` on the Server Computer to adjust scoring thresholds, add company-specific keywords/rules, or refine instructions.
- Changes reload automatically on the next scored turn—no server restart required.

### Useful Server Commands (Run on Server Computer)
```powershell
# Check backend log output
Get-Content .\backend\data\server.log -Tail 50

# Restart the background backend task
Stop-ScheduledTask -TaskName "AIRiskAssessmentBackend"
Start-ScheduledTask -TaskName "AIRiskAssessmentBackend"

# Uninstall server background task (keeps DB & keys unless -DeleteData is passed)
powershell -ExecutionPolicy Bypass -File .\uninstall-server.ps1
```

### Useful Client Commands (Run on Client Computer)
```powershell
# Check last 6am/6pm sync result
Get-Content "$env:LOCALAPPDATA\AIRiskAssessment\last_sync_status.json"

# Force an immediate upload right now
Start-ScheduledTask -TaskName "AIRiskAssessmentLogSync"

# Uninstall client agent & scheduled task
powershell -ExecutionPolicy Bypass -File "$env:LOCALAPPDATA\AIRiskAssessment\client-agent\uninstall-dev.ps1"
```

### Common Troubleshooting
- **Client PC can't reach `http://<SERVER-IP>:8000`:**
  1. Confirm the Server Computer's network profile is set to **Private** (not Public).
  2. Run in an **Administrator** PowerShell window on the Server Computer:
     ```powershell
     New-NetFirewallRule -DisplayName "AI Risk Assessment Backend (TCP 8000)" -Direction Inbound -Action Allow -Protocol TCP -LocalPort 8000 -Profile Private,Domain
     ```
  3. Test from the client PC: `Invoke-RestMethod "http://<SERVER-IP>:8000/api/health"`.
- **Windows blocks `airisk-writer.exe` ("Windows couldn't verify the publisher" / Smart App Control):**
  - Because `airisk-writer.exe` and `airisk-uploader.exe` are compiled locally with `csc.exe`, they are unsigned. On Windows 11 with **Smart App Control** enabled, unsigned local `.exe` files are blocked unless signed by a commercial CA or Smart App Control is turned off under **Windows Security → App & browser control → Smart App Control settings**.
- **Dashboard shows "Ollama Offline" or turns show "Failed":**
  - Start Ollama on the Server Computer and verify `ollama list` shows `gemma2:9b` (or pull it with `ollama pull gemma2:9b`), then click **Analyze Pending** in the Dashboard topbar to re-score failed turns.
- **If the Server Computer's IP address changes:**
  - Either assign a static LAN IP / DHCP reservation on your router for the Server Computer, or re-run the 1-line client installer with the new IP to update `config.json`.
