"""Pydantic request and response models for the AI Risk Assessment API."""

from typing import Literal, Optional
from pydantic import BaseModel, Field


class AttachedFileIn(BaseModel):
    """Single file attached to a user prompt or generated in an AI response."""

    filename: str = "unnamed_file"
    mimeType: str = "application/octet-stream"
    sizeBytes: int = Field(default=0, ge=0)
    encoding: str = "utf-8"
    truncated: bool = False
    content: str = ""


# Alias preserved for backwards compatibility
UploadedFileIn = AttachedFileIn


class LogEntryIn(BaseModel):
    """Single JSONL entry captured by the Chrome extension."""

    timestamp: str
    type: Literal["prompt", "response"]
    platform: str = "ChatGPT"
    model: str = "auto"
    source: str = "network"
    text: str = ""
    files: list[AttachedFileIn] = Field(default_factory=list)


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
    filesSaved: int = 0
    promptFilesSaved: int = 0
    responseFilesSaved: int = 0


class TurnFileOut(BaseModel):
    id: int
    turnId: int
    direction: Literal["prompt", "response"] = "prompt"
    filename: str
    mimeType: str
    sizeBytes: int
    encoding: str
    truncated: bool
    content: Optional[str] = None
    createdAt: str


class CategoryRiskOut(BaseModel):
    score: float = Field(..., ge=0.0, le=100.0)
    level: Literal["none", "low", "medium", "high", "critical"]
    findings: list[str] = Field(default_factory=list)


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
    files: list[TurnFileOut] = Field(default_factory=list)
    createdAt: str
    updatedAt: str
    analysisStatus: str
    riskScore: Optional[float] = None
    riskLevel: Optional[str] = None
    riskCategories: list[str] = Field(default_factory=list)
    categoryScores: dict[str, CategoryRiskOut] = Field(default_factory=dict)
    riskReasoning: Optional[str] = None
    analysisModel: Optional[str] = None
    analysisError: Optional[str] = None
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


class LlmStatusOut(BaseModel):
    reachable: bool
    ollamaUrl: str
    configuredModel: str
    modelAvailable: bool
    availableModels: list[str] = Field(default_factory=list)
    skillPath: str
    skillLoaded: bool
    autoAnalyze: bool
    workerRunning: bool
    error: Optional[str] = None


class AnalyzeTriggerOut(BaseModel):
    ok: bool = True
    queuedCount: int
    turnIds: list[int] = Field(default_factory=list)
