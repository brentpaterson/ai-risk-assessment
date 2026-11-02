"""Backend configuration settings (environment-overridable)."""

import os
from pathlib import Path

BACKEND_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_DB_PATH = BACKEND_ROOT / "data" / "airisk.db"

DB_PATH = Path(os.environ.get("AIRISK_DB_PATH", str(DEFAULT_DB_PATH)))
HOST = os.environ.get("AIRISK_HOST", "0.0.0.0")
PORT = int(os.environ.get("AIRISK_PORT", "8000"))

# Maximum time gap (seconds) to pair a trailing prompt from a previous 6am/6pm batch
# with a leading response in the next batch for the same user/machine/platform.
CROSS_BATCH_PAIR_WINDOW_SECONDS = int(os.environ.get("AIRISK_PAIR_WINDOW_SECONDS", "3600"))

