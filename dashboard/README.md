# AI Risk Assessment — Dashboard

Zero-build web console served directly by the FastAPI backend (`http://localhost:8000/`) so security administrators can monitor AI chat risk across employee machines without running a separate frontend build server.

## Features
- **Overall Risk Gauge**: Color-coded semi-circular dial (`0–100`) driven by the local Ollama LLM's risk scores, plus peak score and evaluation coverage.
- **4 Proposal Category Cards**: Live average/peak scores and flagged counts for **Secrets & Credentials**, **PII, HIPAA, & GDPR**, **Intellectual Property**, and **Permission Scope Risk** (click any card to filter turns).
- **Risk Tier Distribution & Filters**: Interactive breakdown across `Critical`, `High`, `Medium`, `Low`, `None`, and `Unscored`, plus full-text search and status filters.
- **Per-User Risk Leaderboard & Drill-Down**: **Highest-Risk Users** spotlight cards, a full **Users & Risk** tab ranked by Critical/High alerts and peak score, and a topbar user scope selector to switch the Overall Gauge, 4 Category Cards, KPIs, and Turns table to any individual employee.
- **Turn Inspector Drawer**: View paired prompts and responses, per-category LLM findings, uploaded/generated files (with inline UTF-8 preview and file download), and trigger one-click **Re-analyze Now**.
- **Sync Batch History**: Audit log of every 6:00 AM / 6:00 PM batch uploaded by client machines.

## How to Open
Start the backend from the repository root:
```powershell
uv run --directory backend uvicorn app.main:app --host 0.0.0.0 --port 8000
```
Then open **`http://localhost:8000`** in your browser.
