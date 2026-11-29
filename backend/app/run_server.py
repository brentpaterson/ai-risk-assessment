"""Windowless-safe Uvicorn launcher for background execution on Windows (pythonw.exe)."""

import os
import sys
from pathlib import Path

BACKEND_ROOT = Path(__file__).resolve().parent.parent
LOG_DIR = BACKEND_ROOT / "data"
LOG_FILE = LOG_DIR / "server.log"


def main() -> None:
    LOG_DIR.mkdir(parents=True, exist_ok=True)

    # Under pythonw.exe on Windows, sys.stdout and sys.stderr are None.
    # Redirect them to backend/data/server.log before importing/running uvicorn.
    log_handle = None
    if sys.stdout is None or sys.stderr is None:
        log_handle = open(LOG_FILE, "a", encoding="utf-8", buffering=1)
        if sys.stdout is None:
            sys.stdout = log_handle
        if sys.stderr is None:
            sys.stderr = log_handle

    if str(BACKEND_ROOT) not in sys.path:
        sys.path.insert(0, str(BACKEND_ROOT))

    import uvicorn
    from app.config import HOST, PORT

    try:
        uvicorn.run(
            "app.main:app",
            host=HOST,
            port=PORT,
            reload=False,
            use_colors=False,
        )
    finally:
        if log_handle is not None:
            log_handle.close()


if __name__ == "__main__":
    main()
