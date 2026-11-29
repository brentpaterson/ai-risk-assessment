"""Backend configuration settings (environment-overridable)."""

import os
from pathlib import Path

BACKEND_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_DB_PATH = BACKEND_ROOT / "data" / "airisk.db"
DEFAULT_KEYS_DIR = BACKEND_ROOT / "data" / "keys"
DEFAULT_SKILL_PATH = BACKEND_ROOT / "skills" / "risk-assessment" / "SKILL.md"

DB_PATH = Path(os.environ.get("AIRISK_DB_PATH", str(DEFAULT_DB_PATH)))
KEYS_DIR = Path(os.environ.get("AIRISK_KEYS_DIR", str(DEFAULT_KEYS_DIR)))
HOST = os.environ.get("AIRISK_HOST", "0.0.0.0")
PORT = int(os.environ.get("AIRISK_PORT", "8000"))

# When true, POST /api/logs/batch rejects unencrypted plaintext entries
REQUIRE_ENCRYPTION = os.environ.get("AIRISK_REQUIRE_ENCRYPTION", "false").strip().lower() in (
    "1",
    "true",
    "yes",
    "on",
)

# Maximum time gap (seconds) to pair a trailing prompt from a previous 6am/6pm batch
# with a leading response in the next batch for the same user/machine/platform.
CROSS_BATCH_PAIR_WINDOW_SECONDS = int(os.environ.get("AIRISK_PAIR_WINDOW_SECONDS", "3600"))

# Local Ollama LLM risk assessment settings (defaults match Capstone Proposal: Gemma 2 9B GGUF 4-bit)
OLLAMA_BASE_URL = os.environ.get("AIRISK_OLLAMA_URL", "http://localhost:11434").rstrip("/")
OLLAMA_MODEL = os.environ.get("AIRISK_OLLAMA_MODEL", "gemma2:9b")
OLLAMA_TIMEOUT_SECONDS = float(os.environ.get("AIRISK_OLLAMA_TIMEOUT", "180"))
OLLAMA_NUM_CTX = int(os.environ.get("AIRISK_OLLAMA_NUM_CTX", "8192"))
SKILL_PATH = Path(os.environ.get("AIRISK_SKILL_PATH", str(DEFAULT_SKILL_PATH)))
AUTO_ANALYZE = os.environ.get("AIRISK_AUTO_ANALYZE", "true").strip().lower() not in (
    "0",
    "false",
    "no",
    "off",
)
