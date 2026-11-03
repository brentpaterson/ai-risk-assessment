"""FastAPI application entry point for the AI Risk Assessment backend."""

from contextlib import asynccontextmanager
from typing import Optional

import uvicorn
from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware

from .config import HOST, PORT
from .database import get_stats, get_turn_by_id, init_db, list_batches, list_turns
from .pairing import ingest_batch
from .schemas import BatchUploadIn, BatchUploadOut, ChatTurnOut, SyncBatchOut, TurnListOut


@asynccontextmanager
async def lifespan(_app: FastAPI):
    init_db()
    yield


app = FastAPI(
    title="AI Risk Assessment Backend",
    version="0.1.0",
    description="Local-network batch ingestion, automatic prompt/response pairing, and risk dashboard API.",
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
    return {"status": "ok"}


@app.post("/api/logs/batch", response_model=BatchUploadOut)
def upload_log_batch(payload: BatchUploadIn) -> dict:
    return ingest_batch(payload)


@app.get("/api/turns", response_model=TurnListOut)
def get_turns(
    username: Optional[str] = Query(default=None),
    hostname: Optional[str] = Query(default=None),
    platform: Optional[str] = Query(default=None),
    analysis_status: Optional[str] = Query(default=None),
    risk_level: Optional[str] = Query(default=None),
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


@app.get("/api/batches", response_model=list[SyncBatchOut])
def get_sync_batches(
    limit: int = Query(default=50, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
) -> list[dict]:
    return list_batches(limit=limit, offset=offset)


@app.get("/api/stats")
def get_summary_stats() -> dict:
    return get_stats()


if __name__ == "__main__":
    uvicorn.run("app.main:app", host=HOST, port=PORT, reload=False)
