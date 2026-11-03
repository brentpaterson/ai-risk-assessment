# AI Risk Assessment - Backend

FastAPI + SQLite service that receives 6am/6pm log batches from employee machines, automatically pairs each outbound prompt (and any prompt/response files) with its inbound AI response into conversation turns, and exposes query/summary endpoints for the dashboard and upcoming AI risk scorer.

---

## 📁 Structure

```text
backend/
├── app/
│   ├── config.py          # Host, port, & SQLite database path settings
│   ├── database.py        # SQLite WAL schema (sync_batches, chat_turns, turn_files) & queries
│   ├── schemas.py         # Request/response Pydantic models
│   ├── pairing.py         # Automatic prompt/response pairing (in-batch & cross-batch) + file storage
│   ├── risk_analyzer.py   # Pluggable stub for upcoming local LLM risk scoring
│   └── main.py            # FastAPI routes
└── pyproject.toml         # Python dependencies (managed via uv)
```

---

## 🚀 Running Locally

From the repository root:

```powershell
# Install/sync dependencies (automatically provisions Python & .venv if needed)
uv sync --directory backend

# Start the backend server on http://0.0.0.0:8000
uv run --directory backend uvicorn app.main:app --host 0.0.0.0 --port 8000
```

Interactive API documentation is automatically available at `http://localhost:8000/docs`.

---

## 🔌 API Endpoints

- `GET /api/health` — Server health check.
- `POST /api/logs/batch` — Ingests 6am/6pm client batches (`hostname`, `username`, `userDomain`, `sentAt`, `entryCount`, `entries`) and pairs prompts with responses, saving attached files into `turn_files` (`direction`: `"prompt"` or `"response"`).
- `GET /api/turns` — Lists stored conversation turns and their `files` (filters: `username`, `hostname`, `platform`, `analysis_status`, `risk_level`, `paired_only`, `include_file_content`, `limit`, `offset`).
- `GET /api/turns/{turn_id}` — Fetches a single conversation turn and its `files` (`include_file_content` defaults to `true`).
- `GET /api/batches` — Lists received 6am/6pm upload batches.
- `GET /api/stats` — Aggregated counts for the dashboard (`totalTurns`, `pairedTurns`, `unansweredPrompts`, `totalFiles`, `promptFiles`, `responseFiles`, `byAnalysisStatus`, `byRiskLevel`, `byPlatform`).
