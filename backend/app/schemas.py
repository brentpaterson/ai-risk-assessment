"""Pydantic request and response models for the AI Risk Assessment API."""

from typing import Literal, Optional
from pydantic import BaseModel, Field


class LogEntryIn(BaseModel):
    """Single JSONL entry captured by the Chrome extension."""

    timestamp: str
    type: Literal["prompt", "response"]
    platform: str = "ChatGPT"
    model: str = "auto"
    source: str = "network"
    text: str = ""


class BatchUploadIn(BaseModel):
    """6am/6pm batch payload sent by client-agent ScheduledLogUploader."""

    hostname: str = Field(..., min_length=1)
    username: str = Field(..., min_length=1)
    userDomain: str = ""
    sentAt: str
    entryCount: int = Field(..., ge=0)
    entries: list[LogEntryIn] = Field(default_factory=list)


class BatchUploadOut(BaseModel):
    ok: bool = True
    batchId: int
    receivedEntries: int
    turnsCreated: int
    turnsPairedFromPreviousBatch: int


class ChatTurnOut(BaseModel):
    id: int
    batchId: int
    hostname: str
    username: str
    userDomain: str
    platform: str
    model: str
    promptText: Optional[str] = None
    promptTimestamp: Optional[str] = None
    promptSource: Optional[str] = None
    responseText: Optional[str] = None
    responseTimestamp: Optional[str] = None
    responseSource: Optional[str] = None
    createdAt: str
    updatedAt: str
    analysisStatus: str
    riskScore: Optional[float] = None
    riskLevel: Optional[str] = None
    riskCategories: list[str] = Field(default_factory=list)
    riskReasoning: Optional[str] = None
    analyzedAt: Optional[str] = None


class TurnListOut(BaseModel):
    total: int
    limit: int
    offset: int
    items: list[ChatTurnOut]


class SyncBatchOut(BaseModel):
    id: int
    hostname: str
    username: str
    userDomain: str
    sentAt: str
    receivedAt: str
    entryCount: int
    turnsCreated: int
    turnsUpdated: int

