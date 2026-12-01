# AI Risk Assessment - Backend

FastAPI + SQLite service that receives 6am/6pm log batches from employee machines, automatically pairs each outbound prompt (and any prompt/response files) with its inbound AI response into conversation turns, scores each turn locally using **Ollama + `SKILL.md`**, and exposes query/summary endpoints for the dashboard.

---

## 📁 Structure

```text
backend/
├── app/
│   ├── config.py          # Host, port, SQLite/keys paths, & Ollama / SKILL.md settings
│   ├── crypto.py          # RSA-2048 keypair management & RSA-OAEP-256 + AES-256-GCM decryption
│   ├── database.py        # SQLite WAL schema (sync_batches, chat_turns, turn_files) & queries
│   ├── schemas.py         # Request/response Pydantic models (including per-category scores)
│   ├── pairing.py         # Automatic prompt/response pairing (in-batch & cross-batch) + file storage
│   ├── file_extractor.py  # Extracts readable text from UTF-8, PDF, DOCX, XLSX, & PPTX files
│   ├── risk_analyzer.py   # Ollama /api/chat client, SKILL.md loader, & serialized background worker
│   └── main.py            # FastAPI routes
├── skills/
│   └── risk-assessment/
│       ├── SKILL.md       # Editable risk-scoring rubric (4 proposal categories + 0-100 scale)
│       └── Modelfile      # Optional Ollama Modelfile alias for Gemma 2 9B
└── pyproject.toml         # Python dependencies (managed via uv)
```

---

## 🚀 Running Locally (With Ollama)

1. **Install & pull the local model in Ollama** *(defaults to `gemma2:9b` 4-bit GGUF per the capstone proposal)*:
   ```powershell
   ollama pull gemma2:9b
   ```
   *(You can switch models anytime via `$env:AIRISK_OLLAMA_MODEL="gemma3:12b"` or edit `backend/skills/risk-assessment/SKILL.md` live—changes reload automatically.)*

2. **Start the FastAPI backend** from the repository root:
   ```powershell
   uv sync --directory backend
   uv run --directory backend uvicorn app.main:app --host 0.0.0.0 --port 8000
   ```

Interactive API documentation is available at `http://localhost:8000/docs`.

---

## ⚙️ Environment Variables

- `AIRISK_REQUIRE_ENCRYPTION` — Reject unencrypted plaintext batch entries when `true` (default: `false`).
- `AIRISK_KEYS_DIR` — Directory for `private_key.pem` and `public_key.pem` (default: `backend/data/keys`).
- `AIRISK_OLLAMA_URL` — Ollama server URL (default: `http://localhost:11434`).
- `AIRISK_OLLAMA_MODEL` — Ollama model name (default: `gemma2:9b`).
- `AIRISK_OLLAMA_NUM_CTX` — Context window size (default: `8192`).
- `AIRISK_SKILL_PATH` — Path to the rubric file (default: `backend/skills/risk-assessment/SKILL.md`).
- `AIRISK_AUTO_ANALYZE` — Auto-score incoming batches in the background (`true` by default; set `false` to score only on demand).

---

## 🔌 API Endpoints

- `GET /api/health` — Server health check (includes active `encryptionKeyId`).
- `GET /api/crypto/public-key` — Serves the backend's RSA-2048 public key (`keyId`, `alg`, `publicKeyPem`, `publicKeySpkiBase64`) for client installers.
- `GET /api/llm/status` — Checks Ollama reachability, installed models, `SKILL.md` status, and worker state.
- `POST /api/logs/batch` — Ingests 6am/6pm client batches, pairs prompts with responses, saves prompt/response files in `turn_files`, and queues turns for background LLM scoring.
- `GET /api/turns` — Lists stored turns with `files`, `riskScore`, `riskLevel`, `riskCategories`, `categoryScores`, and `riskReasoning` (filters: `username`, `hostname`, `platform`, `analysis_status`, `risk_level`, `paired_only`, `include_file_content`, `limit`, `offset`).
- `GET /api/turns/{turn_id}` — Fetches a single conversation turn.
- `POST /api/turns/{turn_id}/analyze` — Manually analyze or re-analyze a turn (`?sync=true` waits and returns the scored turn).
- `POST /api/analyze/pending` — Queues all `pending` (and optionally `failed`) turns for background scoring.
- `GET /api/users` — Per-user risk leaderboard (peak/average risk scores, Critical/High/Medium counts, machines, top triggered categories, and file counts, sorted highest-risk first).
- `GET /api/batches` — Lists received 6am/6pm upload batches.
- `GET /api/stats` — Dashboard metrics (supports optional `?username=` and `?hostname=` filters, plus `performance` averages for LLM latency, tokens/sec, and batch ingest time).
- `GET /api/metrics/export.csv` — Downloads per-turn risk scores, category scores, file counts, token counts, and LLM/ingest latency as `airisk_metrics.csv`.
