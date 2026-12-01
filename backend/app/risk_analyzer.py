"""Local Ollama LLM risk analyzer powered by backend/skills/risk-assessment/SKILL.md."""

import json
import logging
import queue
import re
import threading
import time
from pathlib import Path
from typing import Optional

import httpx

from .config import (
    AUTO_ANALYZE,
    OLLAMA_BASE_URL,
    OLLAMA_MODEL,
    OLLAMA_NUM_CTX,
    OLLAMA_TIMEOUT_SECONDS,
    SKILL_PATH,
)
from .database import (
    RISK_CATEGORY_KEYS,
    get_pending_turn_ids,
    get_turn_by_id,
    mark_turn_analysis_failed,
    mark_turn_processing,
    reset_stuck_processing_turns,
    save_turn_analysis,
)
from .file_extractor import format_files_for_llm

logger = logging.getLogger("airisk.analyzer")

MAX_TEXT_CHARS = 12_000

CATEGORY_SCHEMA = {
    "type": "object",
    "properties": {
        "score": {"type": "number"},
        "level": {
            "type": "string",
            "enum": ["none", "low", "medium", "high", "critical"],
        },
        "findings": {
            "type": "array",
            "items": {"type": "string"},
        },
    },
    "required": ["score", "level", "findings"],
}

RISK_OUTPUT_SCHEMA = {
    "type": "object",
    "properties": {
        "overallScore": {"type": "number"},
        "riskLevel": {
            "type": "string",
            "enum": ["none", "low", "medium", "high", "critical"],
        },
        "summaryReasoning": {"type": "string"},
        "categories": {
            "type": "object",
            "properties": {key: CATEGORY_SCHEMA for key in RISK_CATEGORY_KEYS},
            "required": list(RISK_CATEGORY_KEYS),
        },
    },
    "required": ["overallScore", "riskLevel", "summaryReasoning", "categories"],
}

_skill_cache: dict[str, object] = {"path": None, "mtime": None, "text": ""}


def score_to_level(score: float) -> str:
    if score <= 10.0:
        return "none"
    if score <= 30.0:
        return "low"
    if score <= 60.0:
        return "medium"
    if score <= 85.0:
        return "high"
    return "critical"


def _strip_frontmatter(markdown: str) -> str:
    stripped = markdown.lstrip()
    if stripped.startswith("---"):
        match = re.match(r"^---\s*\r?\n.*?\r?\n---\s*\r?\n?", stripped, flags=re.DOTALL)
        if match:
            return stripped[match.end() :].strip()
    return stripped.strip()


def load_skill_prompt(skill_path: Optional[Path] = None) -> str:
    """Loads SKILL.md as the LLM system prompt, auto-reloading when the file changes."""
    target = Path(skill_path or SKILL_PATH)
    if not target.exists():
        raise FileNotFoundError(f"Risk assessment skill file not found: {target}")

    mtime = target.stat().st_mtime
    if _skill_cache["path"] == str(target) and _skill_cache["mtime"] == mtime:
        return str(_skill_cache["text"])

    raw = target.read_text(encoding="utf-8")
    cleaned = _strip_frontmatter(raw)
    _skill_cache["path"] = str(target)
    _skill_cache["mtime"] = mtime
    _skill_cache["text"] = cleaned
    return cleaned


def _clip(text: Optional[str], limit: int = MAX_TEXT_CHARS) -> str:
    if not text:
        return "(none)"
    cleaned = text.strip()
    if len(cleaned) <= limit:
        return cleaned
    return cleaned[:limit] + f"\n...[truncated {len(cleaned) - limit} chars]"


def build_turn_user_message(turn: dict) -> str:
    """Formats a paired turn and all extracted prompt/response file text for the LLM."""
    files_section = format_files_for_llm(turn.get("files") or [])
    return (
        f"Evaluate the following AI chat turn for enterprise security & DLP risk.\n\n"
        f"=== METADATA ===\n"
        f"Platform: {turn.get('platform') or 'ChatGPT'}\n"
        f"Model: {turn.get('model') or 'auto'}\n"
        f"User: {turn.get('username') or 'unknown'} on {turn.get('hostname') or 'unknown'}\n"
        f"Prompt Timestamp: {turn.get('promptTimestamp') or 'n/a'}\n"
        f"Response Timestamp: {turn.get('responseTimestamp') or 'n/a'}\n\n"
        f"=== USER PROMPT ===\n"
        f"{_clip(turn.get('promptText'))}\n\n"
        f"=== ASSISTANT RESPONSE ===\n"
        f"{_clip(turn.get('responseText'))}\n\n"
        f"=== ATTACHED FILES (PROMPT & RESPONSE) ===\n"
        f"{files_section}\n"
    )


def _extract_json_object(raw_text: str) -> dict:
    """Parses JSON from model output, tolerating accidental markdown fences if present."""
    cleaned = raw_text.strip()
    if cleaned.startswith("```"):
        cleaned = re.sub(r"^```(?:json)?\s*", "", cleaned, flags=re.IGNORECASE)
        cleaned = re.sub(r"\s*```$", "", cleaned)
    try:
        parsed = json.loads(cleaned)
        if isinstance(parsed, dict):
            return parsed
    except json.JSONDecodeError:
        pass

    start = cleaned.find("{")
    end = cleaned.rfind("}")
    if start != -1 and end != -1 and end > start:
        parsed = json.loads(cleaned[start : end + 1])
        if isinstance(parsed, dict):
            return parsed

    raise ValueError("LLM response did not contain a valid JSON object")


def normalize_analysis_result(raw_result: dict) -> dict:
    """Validates, clamps, and normalizes raw LLM JSON into consistent dashboard data."""
    raw_categories = raw_result.get("categories")
    if not isinstance(raw_categories, dict):
        raw_categories = {}

    normalized_categories: dict[str, dict] = {}
    triggered_categories: list[str] = []
    max_category_score = 0.0

    for key in RISK_CATEGORY_KEYS:
        cat_raw = raw_categories.get(key)
        if not isinstance(cat_raw, dict):
            cat_raw = {}

        try:
            score = float(cat_raw.get("score", 0.0))
        except (TypeError, ValueError):
            score = 0.0
        score = round(max(0.0, min(100.0, score)), 1)

        raw_findings = cat_raw.get("findings")
        findings: list[str] = []
        if isinstance(raw_findings, list):
            findings = [str(item).strip() for item in raw_findings if str(item).strip()]
        elif isinstance(raw_findings, str) and raw_findings.strip():
            findings = [raw_findings.strip()]

        level = score_to_level(score)
        normalized_categories[key] = {
            "score": score,
            "level": level,
            "findings": findings,
        }

        if score > max_category_score:
            max_category_score = score
        if score > 10.0:
            triggered_categories.append(key)

    try:
        overall_score = float(raw_result.get("overallScore", max_category_score))
    except (TypeError, ValueError):
        overall_score = max_category_score
    overall_score = round(max(max_category_score, max(0.0, min(100.0, overall_score))), 1)
    overall_level = score_to_level(overall_score)

    reasoning = str(raw_result.get("summaryReasoning") or "").strip()
    if not reasoning:
        if triggered_categories:
            reasoning = f"Risk detected in: {', '.join(triggered_categories)}."
        else:
            reasoning = "No sensitive data, secrets, proprietary IP, or permission risks detected."

    return {
        "overallScore": overall_score,
        "riskLevel": overall_level,
        "riskCategories": triggered_categories,
        "categoryScores": normalized_categories,
        "summaryReasoning": reasoning,
    }


def call_ollama_risk_model(
    turn: dict,
    *,
    ollama_url: Optional[str] = None,
    model_name: Optional[str] = None,
    skill_path: Optional[Path] = None,
    timeout_seconds: Optional[float] = None,
) -> dict:
    """Calls local Ollama /api/chat with SKILL.md system prompt and strict JSON schema."""
    base_url = (ollama_url or OLLAMA_BASE_URL).rstrip("/")
    chosen_model = model_name or OLLAMA_MODEL
    timeout = timeout_seconds if timeout_seconds is not None else OLLAMA_TIMEOUT_SECONDS

    system_prompt = load_skill_prompt(skill_path)
    t_start = time.perf_counter()
    user_message = build_turn_user_message(turn)
    input_chars = len(user_message)

    request_body = {
        "model": chosen_model,
        "stream": False,
        "format": RISK_OUTPUT_SCHEMA,
        "options": {
            "temperature": 0.1,
            "top_p": 0.9,
            "num_ctx": OLLAMA_NUM_CTX,
        },
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_message},
        ],
    }

    try:
        with httpx.Client(timeout=timeout) as client:
            response = client.post(f"{base_url}/api/chat", json=request_body)
            response.raise_for_status()
            data = response.json()
    except httpx.ConnectError as exc:
        raise RuntimeError(
            f"Ollama is unreachable at {base_url}. Start Ollama and pull '{chosen_model}'."
        ) from exc
    except httpx.HTTPStatusError as exc:
        detail = exc.response.text[:300]
        raise RuntimeError(
            f"Ollama returned HTTP {exc.response.status_code} for model '{chosen_model}': {detail}"
        ) from exc

    elapsed_ms = round((time.perf_counter() - t_start) * 1000.0, 1)

    content = ""
    prompt_tokens: Optional[int] = None
    eval_tokens: Optional[int] = None
    tokens_per_sec: Optional[float] = None

    if isinstance(data, dict):
        message_obj = data.get("message")
        if isinstance(message_obj, dict):
            content = str(message_obj.get("content") or "")
        elif "response" in data:
            content = str(data.get("response") or "")

        if isinstance(data.get("prompt_eval_count"), int):
            prompt_tokens = int(data["prompt_eval_count"])
        if isinstance(data.get("eval_count"), int):
            eval_tokens = int(data["eval_count"])

        eval_ns = data.get("eval_duration")
        if eval_tokens is not None and isinstance(eval_ns, (int, float)) and eval_ns > 0:
            tokens_per_sec = round(eval_tokens / (float(eval_ns) / 1e9), 2)
        elif eval_tokens is not None and elapsed_ms > 0:
            tokens_per_sec = round(eval_tokens / (elapsed_ms / 1000.0), 2)

    if not content.strip():
        raise ValueError("Ollama returned an empty message body")

    parsed = _extract_json_object(content)
    normalized = normalize_analysis_result(parsed)
    normalized["telemetry"] = {
        "analysisDurationMs": elapsed_ms,
        "promptTokens": prompt_tokens,
        "evalTokens": eval_tokens,
        "tokensPerSec": tokens_per_sec,
        "inputChars": input_chars,
    }
    return normalized


def analyze_turn_now(
    turn_id: int,
    *,
    db_path: Optional[Path] = None,
    ollama_url: Optional[str] = None,
    model_name: Optional[str] = None,
    skill_path: Optional[Path] = None,
) -> Optional[dict]:
    """Synchronously analyzes a single turn via Ollama and persists the results."""
    chosen_model = model_name or OLLAMA_MODEL
    turn = mark_turn_processing(turn_id, db_path=db_path)
    if turn is None:
        return None

    try:
        normalized = call_ollama_risk_model(
            turn,
            ollama_url=ollama_url,
            model_name=chosen_model,
            skill_path=skill_path,
        )
        telemetry = normalized.get("telemetry") or {}
        save_turn_analysis(
            turn_id,
            risk_score=normalized["overallScore"],
            risk_level=normalized["riskLevel"],
            risk_categories=normalized["riskCategories"],
            category_scores=normalized["categoryScores"],
            risk_reasoning=normalized["summaryReasoning"],
            analysis_model=chosen_model,
            analysis_duration_ms=telemetry.get("analysisDurationMs"),
            prompt_tokens=telemetry.get("promptTokens"),
            eval_tokens=telemetry.get("evalTokens"),
            tokens_per_sec=telemetry.get("tokensPerSec"),
            input_chars=telemetry.get("inputChars"),
            db_path=db_path,
        )
    except Exception as exc:
        logger.warning("Risk analysis failed for turn %s: %s", turn_id, exc)
        mark_turn_analysis_failed(
            turn_id,
            str(exc),
            analysis_model=chosen_model,
            db_path=db_path,
        )

    return get_turn_by_id(turn_id, db_path=db_path)


def check_ollama_status(
    *,
    ollama_url: Optional[str] = None,
    model_name: Optional[str] = None,
    skill_path: Optional[Path] = None,
) -> dict:
    """Checks local Ollama reachability, installed models, SKILL.md, and worker status."""
    base_url = (ollama_url or OLLAMA_BASE_URL).rstrip("/")
    chosen_model = model_name or OLLAMA_MODEL
    target_skill = Path(skill_path or SKILL_PATH)
    skill_loaded = target_skill.exists()

    available_models: list[str] = []
    reachable = False
    error: Optional[str] = None

    try:
        with httpx.Client(timeout=5.0) as client:
            resp = client.get(f"{base_url}/api/tags")
            resp.raise_for_status()
            payload = resp.json()
            reachable = True
            for item in payload.get("models", []):
                if isinstance(item, dict) and item.get("name"):
                    available_models.append(str(item["name"]))
    except Exception as exc:
        error = f"Could not reach Ollama at {base_url}: {exc}"

    normalized_target = chosen_model.strip().lower()
    model_available = any(
        m.lower() == normalized_target
        or m.lower().startswith(f"{normalized_target}:")
        or (":" not in normalized_target and m.lower() == f"{normalized_target}:latest")
        for m in available_models
    )

    return {
        "reachable": reachable,
        "ollamaUrl": base_url,
        "configuredModel": chosen_model,
        "modelAvailable": model_available,
        "availableModels": available_models,
        "skillPath": str(target_skill),
        "skillLoaded": skill_loaded,
        "autoAnalyze": AUTO_ANALYZE,
        "workerRunning": _worker.is_running(),
        "error": error,
    }


class RiskAnalysisWorker:
    """Single-thread serialized background worker so only 1 turn uses GPU VRAM at a time."""

    def __init__(self) -> None:
        self._queue: queue.Queue[Optional[tuple[int, Optional[Path]]]] = queue.Queue()
        self._queued_keys: set[tuple[int, Optional[str]]] = set()
        self._lock = threading.Lock()
        self._thread: Optional[threading.Thread] = None
        self._stop_event = threading.Event()

    def is_running(self) -> bool:
        return self._thread is not None and self._thread.is_alive()

    def start(self, db_path: Optional[Path] = None) -> None:
        with self._lock:
            if self.is_running():
                return
            self._stop_event.clear()
            self._thread = threading.Thread(
                target=self._run_loop,
                name="airisk-llm-worker",
                daemon=True,
            )
            self._thread.start()

        # Recover any interrupted 'processing' rows and queue backlog
        reset_stuck_processing_turns(db_path=db_path)
        pending_ids = get_pending_turn_ids(include_failed=False, db_path=db_path)
        if pending_ids:
            self.enqueue(pending_ids, db_path=db_path)

    def stop(self) -> None:
        self._stop_event.set()
        self._queue.put(None)
        thread = self._thread
        if thread and thread.is_alive():
            thread.join(timeout=3.0)

    def enqueue(self, turn_ids: list[int], db_path: Optional[Path] = None) -> int:
        if not turn_ids:
            return 0
        db_key = str(db_path) if db_path is not None else None
        added = 0
        with self._lock:
            for tid in turn_ids:
                item_key = (int(tid), db_key)
                if item_key in self._queued_keys:
                    continue
                self._queued_keys.add(item_key)
                self._queue.put((int(tid), db_path))
                added += 1
        return added

    def _run_loop(self) -> None:
        while not self._stop_event.is_set():
            item = self._queue.get()
            if item is None:
                self._queue.task_done()
                break

            turn_id, db_path = item
            db_key = str(db_path) if db_path is not None else None
            try:
                analyze_turn_now(turn_id, db_path=db_path)
            except Exception as exc:
                logger.exception("Unhandled error analyzing turn %s: %s", turn_id, exc)
            finally:
                with self._lock:
                    self._queued_keys.discard((turn_id, db_key))
                self._queue.task_done()


_worker = RiskAnalysisWorker()


def start_analysis_worker(db_path: Optional[Path] = None) -> None:
    if AUTO_ANALYZE:
        _worker.start(db_path=db_path)


def stop_analysis_worker() -> None:
    _worker.stop()


def enqueue_turns_for_analysis(
    turn_ids: list[int],
    db_path: Optional[Path] = None,
    *,
    force_start: bool = False,
) -> int:
    """
    Hook invoked after new or newly-paired conversation turns are persisted.
    Queues turns onto the background Ollama worker (1 turn at a time on GPU).
    """
    if not turn_ids:
        return 0
    if not AUTO_ANALYZE and not force_start:
        return 0
    if not _worker.is_running():
        _worker.start(db_path=db_path)
    return _worker.enqueue(turn_ids, db_path=db_path)
