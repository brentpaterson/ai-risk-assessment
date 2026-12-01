"""Automatic prompt-response pairing, envelope decryption, and transactional batch ingestion."""

import sqlite3
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Literal, Optional

from .config import CROSS_BATCH_PAIR_WINDOW_SECONDS, REQUIRE_ENCRYPTION
from .crypto import decrypt_log_envelope
from .database import get_connection
from .risk_analyzer import enqueue_turns_for_analysis
from .schemas import AttachedFileIn, BatchUploadIn, EncryptedLogEntryIn, LogEntryIn


def parse_iso_timestamp(ts: Optional[str]) -> Optional[float]:
    if not ts:
        return None
    normalized = ts.strip()
    if normalized.endswith("Z"):
        normalized = normalized[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(normalized)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.timestamp()
    except ValueError:
        return None


def resolve_model(primary: Optional[str], secondary: Optional[str]) -> str:
    for candidate in (primary, secondary):
        if candidate and candidate.strip() and candidate.strip().lower() != "auto":
            return candidate.strip()
    return "auto"


def sort_entries_chronologically(entries: list[LogEntryIn]) -> list[LogEntryIn]:
    parsed = [(idx, parse_iso_timestamp(entry.timestamp), entry) for idx, entry in enumerate(entries)]
    if any(ts is None for _, ts, _ in parsed):
        return list(entries)
    parsed.sort(key=lambda item: (item[1], item[0]))
    return [entry for _, _, entry in parsed]


def is_within_pair_window(prompt_ts: Optional[str], response_ts: Optional[str]) -> bool:
    p_epoch = parse_iso_timestamp(prompt_ts)
    r_epoch = parse_iso_timestamp(response_ts)
    if p_epoch is None or r_epoch is None:
        return True
    delta = r_epoch - p_epoch
    return -5.0 <= delta <= float(CROSS_BATCH_PAIR_WINDOW_SECONDS)


def _insert_turn_files(
    conn: sqlite3.Connection,
    turn_id: int,
    files: list[AttachedFileIn],
    direction: Literal["prompt", "response"],
    created_at: str,
) -> int:
    default_name = "unnamed_upload" if direction == "prompt" else "generated_file"
    inserted = 0
    for f in files:
        conn.execute(
            """
            INSERT INTO turn_files (
                turn_id, direction, filename, mime_type, size_bytes,
                encoding, truncated, content, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                turn_id,
                direction,
                f.filename or default_name,
                f.mimeType or "application/octet-stream",
                int(f.sizeBytes or 0),
                f.encoding or "utf-8",
                1 if f.truncated else 0,
                f.content or "",
                created_at,
            ),
        )
        inserted += 1
    return inserted


def _resolve_batch_entries(
    entries: list,
    *,
    keys_dir: Optional[Path] = None,
    require_encryption: Optional[bool] = None,
) -> tuple[list[LogEntryIn], int]:
    """Decrypts any RSA-OAEP+AES-GCM encrypted entries into validated LogEntryIn objects."""
    enforce_enc = REQUIRE_ENCRYPTION if require_encryption is None else require_encryption
    resolved: list[LogEntryIn] = []
    decrypted_count = 0

    for entry in entries:
        if isinstance(entry, EncryptedLogEntryIn):
            decrypted_dict = decrypt_log_envelope(entry.model_dump(), keys_dir=keys_dir)
            resolved.append(LogEntryIn.model_validate(decrypted_dict))
            decrypted_count += 1
        else:
            if enforce_enc:
                raise ValueError(
                    "Unencrypted log entry rejected because AIRISK_REQUIRE_ENCRYPTION is enabled"
                )
            resolved.append(entry)

    return resolved, decrypted_count


def ingest_batch(
    payload: BatchUploadIn,
    db_path: Optional[Path] = None,
    *,
    keys_dir: Optional[Path] = None,
    require_encryption: Optional[bool] = None,
) -> dict:
    """
    Decrypts (when encrypted) and persists a 6am/6pm client batch in a single transaction,
    automatically pairing each outbound prompt (and prompt files) with its corresponding
    inbound response (and generated response files), including turns across 6am/6pm boundaries.
    """
    t_start = time.perf_counter()
    now_iso = datetime.now(timezone.utc).isoformat()
    plaintext_entries, decrypted_count = _resolve_batch_entries(
        payload.entries,
        keys_dir=keys_dir,
        require_encryption=require_encryption,
    )
    ordered_entries = sort_entries_chronologically(plaintext_entries)

    # Track newly built turns in this batch and the latest unanswered turn per platform
    new_turns: list[dict] = []
    open_turn_by_platform: dict[str, dict] = {}
    affected_turn_ids: list[int] = []
    turns_updated = 0
    prompt_files_saved = 0
    response_files_saved = 0

    with get_connection(db_path) as conn:
        cursor = conn.execute(
            """
            INSERT INTO sync_batches (
                hostname, username, user_domain, sent_at, received_at, entry_count
            ) VALUES (?, ?, ?, ?, ?, ?)
            """,
            (
                payload.hostname.strip(),
                payload.username.strip(),
                payload.userDomain.strip(),
                payload.sentAt,
                now_iso,
                len(ordered_entries),
            ),
        )
        batch_id = int(cursor.lastrowid)

        for entry in ordered_entries:
            platform_name = (entry.platform or "ChatGPT").strip() or "ChatGPT"
            platform_key = platform_name.lower()

            if entry.type == "prompt":
                turn = {
                    "platform": platform_name,
                    "model": resolve_model(entry.model, None),
                    "prompt_text": entry.text,
                    "prompt_timestamp": entry.timestamp,
                    "prompt_source": entry.source or "network",
                    "response_text": None,
                    "response_timestamp": None,
                    "response_source": None,
                    "prompt_files": list(entry.files),
                    "response_files": [],
                }
                new_turns.append(turn)
                open_turn_by_platform[platform_key] = turn

            elif entry.type == "response":
                open_turn = open_turn_by_platform.get(platform_key)

                if open_turn is not None and is_within_pair_window(
                    open_turn["prompt_timestamp"], entry.timestamp
                ):
                    open_turn["response_text"] = entry.text
                    open_turn["response_timestamp"] = entry.timestamp
                    open_turn["response_source"] = entry.source or "network"
                    open_turn["model"] = resolve_model(entry.model, open_turn["model"])
                    open_turn["response_files"] = list(entry.files)
                    open_turn_by_platform.pop(platform_key, None)
                    continue

                # Check if the previous 6am/6pm batch ended with an unanswered prompt
                prev_open_row = conn.execute(
                    """
                    SELECT id, model, prompt_timestamp
                    FROM chat_turns
                    WHERE LOWER(hostname) = LOWER(?)
                      AND LOWER(username) = LOWER(?)
                      AND LOWER(platform) = LOWER(?)
                      AND prompt_text IS NOT NULL
                      AND response_text IS NULL
                    ORDER BY id DESC
                    LIMIT 1
                    """,
                    (payload.hostname.strip(), payload.username.strip(), platform_name),
                ).fetchone()

                if prev_open_row is not None and is_within_pair_window(
                    prev_open_row["prompt_timestamp"], entry.timestamp
                ):
                    prev_turn_id = int(prev_open_row["id"])
                    merged_model = resolve_model(entry.model, prev_open_row["model"])
                    conn.execute(
                        """
                        UPDATE chat_turns
                        SET response_text = ?,
                            response_timestamp = ?,
                            response_source = ?,
                            model = ?,
                            updated_at = ?,
                            analysis_status = 'pending'
                        WHERE id = ?
                        """,
                        (
                            entry.text,
                            entry.timestamp,
                            entry.source or "network",
                            merged_model,
                            now_iso,
                            prev_turn_id,
                        ),
                    )
                    if entry.files:
                        response_files_saved += _insert_turn_files(
                            conn,
                            prev_turn_id,
                            list(entry.files),
                            "response",
                            entry.timestamp or now_iso,
                        )
                    turns_updated += 1
                    affected_turn_ids.append(prev_turn_id)
                else:
                    # Standalone response (e.g., user clicked Regenerate without typing a new prompt)
                    new_turns.append(
                        {
                            "platform": platform_name,
                            "model": resolve_model(entry.model, None),
                            "prompt_text": None,
                            "prompt_timestamp": None,
                            "prompt_source": None,
                            "response_text": entry.text,
                            "response_timestamp": entry.timestamp,
                            "response_source": entry.source or "network",
                            "prompt_files": [],
                            "response_files": list(entry.files),
                        }
                    )

        for turn in new_turns:
            turn_cursor = conn.execute(
                """
                INSERT INTO chat_turns (
                    batch_id, hostname, username, user_domain,
                    platform, model,
                    prompt_text, prompt_timestamp, prompt_source,
                    response_text, response_timestamp, response_source,
                    created_at, updated_at, analysis_status
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')
                """,
                (
                    batch_id,
                    payload.hostname.strip(),
                    payload.username.strip(),
                    payload.userDomain.strip(),
                    turn["platform"],
                    turn["model"],
                    turn["prompt_text"],
                    turn["prompt_timestamp"],
                    turn["prompt_source"],
                    turn["response_text"],
                    turn["response_timestamp"],
                    turn["response_source"],
                    now_iso,
                    now_iso,
                ),
            )
            turn_id = int(turn_cursor.lastrowid)
            affected_turn_ids.append(turn_id)

            if turn.get("prompt_files"):
                prompt_files_saved += _insert_turn_files(
                    conn,
                    turn_id,
                    turn["prompt_files"],
                    "prompt",
                    turn["prompt_timestamp"] or now_iso,
                )

            if turn.get("response_files"):
                response_files_saved += _insert_turn_files(
                    conn,
                    turn_id,
                    turn["response_files"],
                    "response",
                    turn["response_timestamp"] or now_iso,
                )

        ingest_duration_ms = round((time.perf_counter() - t_start) * 1000.0, 2)
        conn.execute(
            """
            UPDATE sync_batches
            SET decrypted_entries = ?,
                turns_created = ?,
                turns_updated = ?,
                ingest_duration_ms = ?
            WHERE id = ?
            """,
            (decrypted_count, len(new_turns), turns_updated, ingest_duration_ms, batch_id),
        )
        conn.commit()

    if affected_turn_ids:
        enqueue_turns_for_analysis(affected_turn_ids, db_path=db_path)

    return {
        "ok": True,
        "batchId": batch_id,
        "receivedEntries": len(ordered_entries),
        "decryptedEntries": decrypted_count,
        "turnsCreated": len(new_turns),
        "turnsPairedFromPreviousBatch": turns_updated,
        "filesSaved": prompt_files_saved + response_files_saved,
        "promptFilesSaved": prompt_files_saved,
        "responseFilesSaved": response_files_saved,
        "ingestDurationMs": ingest_duration_ms,
    }
