"""FastAPI application entry point for the AI Risk Assessment backend & dashboard."""

import base64
import csv
import io
import re
from contextlib import asynccontextmanager
from typing import Optional

import uvicorn
from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, PlainTextResponse, Response
from fastapi.staticfiles import StaticFiles

from .client_packager import (
    build_client_package_zip,
    build_remote_bootstrap_ps1,
    get_deploy_info,
    resolve_server_base_url,
)
from .config import BACKEND_ROOT, HOST, PORT
from .crypto import ensure_keypair, get_public_key_bundle
from .database import (
    export_metrics_rows,
    get_pending_turn_ids,
    get_stats,
    get_turn_by_id,
    get_turn_file_by_id,
    init_db,
    list_batches,
    list_turns,
    list_user_risk_summaries,
    requeue_turns_for_analysis,
)
from .pairing import ingest_batch
from .risk_analyzer import (
    analyze_turn_now,
    check_ollama_status,
    enqueue_turns_for_analysis,
    start_analysis_worker,
    stop_analysis_worker,
)
from .schemas import (
    AnalyzeTriggerOut,
    BatchUploadIn,
    BatchUploadOut,
    ChatTurnOut,
    LlmStatusOut,
    PublicKeyOut,
    SyncBatchOut,
    TurnListOut,
    UserRiskSummaryOut,
)

DASHBOARD_DIR = BACKEND_ROOT.parent / "dashboard"


@asynccontextmanager
async def lifespan(_app: FastAPI):
    init_db()
    ensure_keypair()
    start_analysis_worker()
    try:
        yield
    finally:
        stop_analysis_worker()


app = FastAPI(
    title="AI Risk Assessment Backend",
    version="0.4.0",
    description="Local-network batch ingestion (RSA+AES encrypted), automatic prompt/response pairing, local Ollama LLM risk scoring, and risk analytics dashboard.",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/api/health")
def health_check() -> dict:
    pub = get_public_key_bundle()
    return {"status": "ok", "encryptionKeyId": pub["keyId"]}


@app.get("/api/crypto/public-key", response_model=PublicKeyOut)
def get_encryption_public_key() -> dict:
    return get_public_key_bundle()


@app.get("/api/client/deploy-info")
def client_deploy_info(request: Request) -> dict:
    return get_deploy_info(str(request.base_url))


@app.get("/api/client/install.ps1", response_class=PlainTextResponse)
def download_client_install_script(request: Request) -> PlainTextResponse:
    base_url = resolve_server_base_url(str(request.base_url))
    script = build_remote_bootstrap_ps1(base_url)
    return PlainTextResponse(content=script, media_type="text/plain; charset=utf-8")


@app.get("/api/client/package.zip")
def download_client_package(request: Request) -> Response:
    base_url = resolve_server_base_url(str(request.base_url))
    zip_bytes = build_client_package_zip(base_url)
    return Response(
        content=zip_bytes,
        media_type="application/zip",
        headers={"Content-Disposition": 'attachment; filename="airisk-client-package.zip"'},
    )


@app.get("/api/llm/status", response_model=LlmStatusOut)
def get_llm_status() -> dict:
    return check_ollama_status()


@app.post("/api/logs/batch", response_model=BatchUploadOut)
def upload_log_batch(payload: BatchUploadIn) -> dict:
    try:
        return ingest_batch(payload)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.get("/api/turns", response_model=TurnListOut)
def get_turns(
    username: Optional[str] = Query(default=None),
    hostname: Optional[str] = Query(default=None),
    platform: Optional[str] = Query(default=None),
    analysis_status: Optional[str] = Query(default=None),
    risk_level: Optional[str] = Query(default=None),
    category: Optional[str] = Query(default=None),
    search: Optional[str] = Query(default=None),
    paired_only: bool = Query(default=False),
    include_file_content: bool = Query(default=True),
    limit: int = Query(default=50, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
) -> dict:
    total, items = list_turns(
        username=username,
        hostname=hostname,
        platform=platform,
        analysis_status=analysis_status,
        risk_level=risk_level,
        category=category,
        search=search,
        paired_only=paired_only,
        include_file_content=include_file_content,
        limit=limit,
        offset=offset,
    )
    return {
        "total": total,
        "limit": limit,
        "offset": offset,
        "items": items,
    }


@app.get("/api/turns/{turn_id}", response_model=ChatTurnOut)
def get_single_turn(
    turn_id: int,
    include_file_content: bool = Query(default=True),
) -> dict:
    turn = get_turn_by_id(turn_id, include_file_content=include_file_content)
    if turn is None:
        raise HTTPException(status_code=404, detail="Turn not found")
    return turn


@app.get("/api/turns/{turn_id}/files/{file_id}/download")
def download_turn_file(turn_id: int, file_id: int) -> Response:
    file_rec = get_turn_file_by_id(turn_id, file_id)
    if file_rec is None:
        raise HTTPException(status_code=404, detail="File not found")

    encoding = (file_rec.get("encoding") or "utf-8").lower()
    raw_content = file_rec.get("content") or ""
    if encoding in ("omitted_too_large", "unavailable", "read_error"):
        raise HTTPException(status_code=404, detail=f"File content not stored ({encoding})")

    if encoding == "base64":
        try:
            body = base64.b64decode(raw_content)
        except Exception as exc:
            raise HTTPException(status_code=500, detail="Stored Base64 content is invalid") from exc
    else:
        body = raw_content.encode("utf-8")

    safe_name = re.sub(r'["\\\r\n;]', "_", file_rec.get("filename") or f"file_{file_id}")
    media_type = file_rec.get("mimeType") or "application/octet-stream"
    return Response(
        content=body,
        media_type=media_type,
        headers={"Content-Disposition": f'attachment; filename="{safe_name}"'},
    )


@app.post("/api/turns/{turn_id}/analyze", response_model=ChatTurnOut)
def analyze_single_turn(
    turn_id: int,
    sync: bool = Query(default=True),
) -> dict:
    existing = get_turn_by_id(turn_id, include_file_content=False)
    if existing is None:
        raise HTTPException(status_code=404, detail="Turn not found")

    if sync:
        updated = analyze_turn_now(turn_id)
        if updated is None:
            raise HTTPException(status_code=404, detail="Turn not found")
        return updated

    requeue_turns_for_analysis([turn_id])
    enqueue_turns_for_analysis([turn_id], force_start=True)
    updated = get_turn_by_id(turn_id, include_file_content=True)
    return updated or existing


@app.post("/api/analyze/pending", response_model=AnalyzeTriggerOut)
def analyze_pending_turns(
    include_failed: bool = Query(default=True),
    limit: int = Query(default=200, ge=1, le=1000),
) -> dict:
    turn_ids = get_pending_turn_ids(include_failed=include_failed, limit=limit)
    if turn_ids:
        requeue_turns_for_analysis(turn_ids)
        enqueue_turns_for_analysis(turn_ids, force_start=True)
    return {
        "ok": True,
        "queuedCount": len(turn_ids),
        "turnIds": turn_ids,
    }


@app.get("/api/batches", response_model=list[SyncBatchOut])
def get_sync_batches(
    limit: int = Query(default=50, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
) -> list[dict]:
    return list_batches(limit=limit, offset=offset)


@app.get("/api/users", response_model=list[UserRiskSummaryOut])
def get_user_risk_breakdown() -> list[dict]:
    return list_user_risk_summaries()


@app.get("/api/stats")
def get_summary_stats(
    username: Optional[str] = Query(default=None),
    hostname: Optional[str] = Query(default=None),
) -> dict:
    return get_stats(username=username, hostname=hostname)


@app.get("/api/metrics/export.csv")
def export_metrics_csv() -> Response:
    rows = export_metrics_rows()
    fieldnames = [
        "turn_id",
        "batch_id",
        "username",
        "hostname",
        "platform",
        "model",
        "prompt_source",
        "response_source",
        "prompt_chars",
        "response_chars",
        "file_count",
        "prompt_files",
        "response_files",
        "analysis_status",
        "analysis_model",
        "risk_score",
        "risk_level",
        "secrets_score",
        "pii_score",
        "ip_score",
        "permission_score",
        "input_chars",
        "prompt_tokens",
        "eval_tokens",
        "tokens_per_sec",
        "analysis_duration_ms",
        "analysis_duration_sec",
        "batch_ingest_ms",
        "prompt_timestamp",
        "analyzed_at",
    ]
    buf = io.StringIO()
    writer = csv.DictWriter(buf, fieldnames=fieldnames)
    writer.writeheader()
    for row in rows:
        writer.writerow(row)
    return Response(
        content=buf.getvalue().encode("utf-8"),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": 'attachment; filename="airisk_metrics.csv"'},
    )


if DASHBOARD_DIR.exists():
    app.mount("/dashboard", StaticFiles(directory=str(DASHBOARD_DIR)), name="dashboard")

    @app.get("/", include_in_schema=False)
    def serve_dashboard_index() -> FileResponse:
        return FileResponse(str(DASHBOARD_DIR / "index.html"))


if __name__ == "__main__":
    uvicorn.run("app.main:app", host=HOST, port=PORT, reload=False)
