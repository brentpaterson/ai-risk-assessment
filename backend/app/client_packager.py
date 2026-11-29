"""Builds self-contained client deployment bundles (ZIP + PowerShell bootstrap) served from the LLM host."""

import io
import json
import socket
import zipfile
from pathlib import Path

from .config import BACKEND_ROOT, PORT
from .crypto import get_public_key_bundle

REPO_ROOT = BACKEND_ROOT.parent
EXTENSION_DIR = REPO_ROOT / "extension"
CLIENT_AGENT_DIR = REPO_ROOT / "client-agent"

CLIENT_AGENT_FILES = (
    "NativeLogWriter.cs",
    "ScheduledLogUploader.cs",
    "install-dev.ps1",
    "uninstall-dev.ps1",
)


def detect_lan_ipv4_addresses() -> list[str]:
    """Best-effort detection of non-loopback local network IPv4 addresses for this host."""
    found: list[str] = []

    # Primary outbound interface probe (no packets are actually sent for UDP connect)
    try:
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            sock.connect(("10.255.255.255", 1))
            primary_ip = sock.getsockname()[0]
            if primary_ip and not primary_ip.startswith(("127.", "169.254.")):
                found.append(primary_ip)
        finally:
            sock.close()
    except OSError:
        pass

    try:
        hostname = socket.gethostname()
        for info in socket.getaddrinfo(hostname, None, socket.AF_INET):
            ip = info[4][0]
            if ip and not ip.startswith(("127.", "169.254.")) and ip not in found:
                found.append(ip)
    except OSError:
        pass

    return found


def resolve_server_base_url(request_base_url: str) -> str:
    """
    Normalizes the server base URL. If accessed from localhost/127.0.0.1 on the host machine,
    returns the detected LAN IP URL so the copy-paste command works on other computers.
    """
    cleaned = request_base_url.rstrip("/")
    if "://localhost" in cleaned.lower() or "://127.0.0.1" in cleaned:
        lan_ips = detect_lan_ipv4_addresses()
        if lan_ips:
            scheme = cleaned.split("://", 1)[0]
            port_part = f":{PORT}"
            if ":" in cleaned.split("://", 1)[1]:
                port_part = ":" + cleaned.split("://", 1)[1].split(":", 1)[1].split("/", 1)[0]
            return f"{scheme}://{lan_ips[0]}{port_part}"
    return cleaned


def build_offline_client_installer_ps1(server_base_url: str) -> str:
    """Script bundled inside package.zip so a client PC can install directly from the extracted ZIP."""
    batch_url = f"{server_base_url}/api/logs/batch"
    return f"""param(
    [string]$InstallDir = (Join-Path $env:LOCALAPPDATA "AIRiskAssessment"),
    [string]$BackendUrl = "{batch_url}"
)

$ErrorActionPreference = "Stop"
$bundleDir = Split-Path -Parent $MyInvocation.MyCommand.Path

if (-not (Test-Path $InstallDir)) {{
    New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null
}}

# Copy extension & client-agent into %LocalAppData%\\AIRiskAssessment
foreach ($folder in @("extension", "client-agent")) {{
    $src = Join-Path $bundleDir $folder
    $dst = Join-Path $InstallDir $folder
    if (Test-Path $src) {{
        if (Test-Path $dst) {{
            Remove-Item -Path $dst -Recurse -Force
        }}
        Copy-Item -Path $src -Destination $dst -Recurse -Force
    }}
}}

$bundledKey = Join-Path $bundleDir "public_key.json"
$targetKey = Join-Path $InstallDir "public_key.json"
if (Test-Path $bundledKey) {{
    Copy-Item -Path $bundledKey -Destination $targetKey -Force
}}

$agentInstaller = Join-Path $InstallDir "client-agent\\install-dev.ps1"
& powershell -ExecutionPolicy Bypass -File $agentInstaller `
    -InstallDir $InstallDir `
    -BackendUrl $BackendUrl `
    -PublicKeyFile $targetKey

$extPath = Join-Path $InstallDir "extension"
try {{ Set-Clipboard -Value $extPath }} catch {{}}

Write-Host ""
Write-Host "=== Final Step: Load the Chrome Extension ===" -ForegroundColor Cyan
Write-Host "1. Open Google Chrome and go to:  chrome://extensions"
Write-Host "2. Turn ON 'Developer mode' (top-right toggle)"
Write-Host "3. Click 'Load unpacked' and select (copied to clipboard):"
Write-Host "   $extPath" -ForegroundColor Yellow
"""


def build_remote_bootstrap_ps1(server_base_url: str) -> str:
    """One-line remote bootstrap script served at GET /api/client/install.ps1."""
    zip_url = f"{server_base_url}/api/client/package.zip"
    batch_url = f"{server_base_url}/api/logs/batch"
    return f"""$ErrorActionPreference = "Stop"

$ServerBaseUrl = "{server_base_url}"
$ZipUrl = "{zip_url}"
$BackendUrl = "{batch_url}"
$InstallDir = Join-Path $env:LOCALAPPDATA "AIRiskAssessment"
$TempRoot = Join-Path $env:TEMP ("airisk_client_" + [Guid]::NewGuid().ToString("N"))
$TempZip = Join-Path $TempRoot "package.zip"
$ExtractDir = Join-Path $TempRoot "extracted"

Write-Host "Downloading AI Risk Assessment client bundle from $ServerBaseUrl ..." -ForegroundColor Cyan
New-Item -ItemType Directory -Path $TempRoot -Force | Out-Null

try {{
    Invoke-WebRequest -Uri $ZipUrl -OutFile $TempZip -UseBasicParsing
    Expand-Archive -Path $TempZip -DestinationPath $ExtractDir -Force

    $offlineInstaller = Join-Path $ExtractDir "install-client.ps1"
    & powershell -ExecutionPolicy Bypass -File $offlineInstaller `
        -InstallDir $InstallDir `
        -BackendUrl $BackendUrl
}} finally {{
    Remove-Item -Path $TempRoot -Recurse -Force -ErrorAction SilentlyContinue
}}
"""


def build_client_package_zip(server_base_url: str) -> bytes:
    """
    Dynamically creates a ready-to-install client ZIP containing:
      - extension/
      - client-agent/ (C# sources + install/uninstall scripts)
      - public_key.json (backend's RSA-2048 public key)
      - config.json (pre-pointed at this server's /api/logs/batch)
      - install-client.ps1 (one-command offline installer)
    """
    pub_bundle = get_public_key_bundle()
    config_obj = {
        "backendUrl": f"{server_base_url}/api/logs/batch",
        "timeoutSeconds": 30,
    }

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        # 1. Chrome Extension files
        if EXTENSION_DIR.exists():
            for file_path in sorted(EXTENSION_DIR.rglob("*")):
                if not file_path.is_file():
                    continue
                if any(part.startswith(".") for part in file_path.relative_to(EXTENSION_DIR).parts):
                    continue
                arcname = "extension/" + file_path.relative_to(EXTENSION_DIR).as_posix()
                zf.write(file_path, arcname=arcname)

        # 2. Client agent source & scripts
        for filename in CLIENT_AGENT_FILES:
            src = CLIENT_AGENT_DIR / filename
            if src.exists():
                zf.write(src, arcname=f"client-agent/{filename}")

        # 3. Pre-provisioned backend public key + server config + standalone installer
        zf.writestr("public_key.json", json.dumps(pub_bundle, indent=2))
        zf.writestr("config.json", json.dumps(config_obj, indent=2))
        zf.writestr("install-client.ps1", build_offline_client_installer_ps1(server_base_url))

    return buf.getvalue()


def get_deploy_info(request_base_url: str) -> dict:
    server_base = resolve_server_base_url(request_base_url)
    pub = get_public_key_bundle()
    lan_ips = detect_lan_ipv4_addresses()
    scheme = server_base.split("://", 1)[0]
    port_part = f":{PORT}"
    host_port = server_base.split("://", 1)[1].split("/", 1)[0]
    if ":" in host_port:
        port_part = ":" + host_port.split(":", 1)[1]

    return {
        "serverBaseUrl": server_base,
        "lanUrls": [f"{scheme}://{ip}{port_part}" for ip in lan_ips],
        "installCommand": f"irm {server_base}/api/client/install.ps1 | iex",
        "installScriptUrl": f"{server_base}/api/client/install.ps1",
        "packageZipUrl": f"{server_base}/api/client/package.zip",
        "encryptionKeyId": pub["keyId"],
    }
