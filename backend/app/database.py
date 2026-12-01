"""SQLite persistence layer for batches, paired conversation turns, turn files, and risk scores."""

import json
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Iterator, Optional

from .config import DB_PATH

RISK_CATEGORY_KEYS = (
    "secrets_and_credentials",
    "pii_and_compliance",
    "intellectual_property",
    "permission_scope",
)


SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS sync_batches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    hostname TEXT NOT NULL,
    username TEXT NOT NULL,
    user_domain TEXT NOT NULL DEFAULT '',
    sent_at TEXT NOT NULL,
    received_at TEXT NOT NULL,
    entry_count INTEGER NOT NULL,
    decrypted_entries INTEGER NOT NULL DEFAULT 0,
    turns_created INTEGER NOT NULL DEFAULT 0,
    turns_updated INTEGER NOT NULL DEFAULT 0,
    ingest_duration_ms REAL
);

CREATE TABLE IF NOT EXISTS chat_turns (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    batch_id INTEGER NOT NULL REFERENCES sync_batches(id),
    hostname TEXT NOT NULL,
    username TEXT NOT NULL,
    user_domain TEXT NOT NULL DEFAULT '',
    platform TEXT NOT NULL DEFAULT 'ChatGPT',
    model TEXT NOT NULL DEFAULT 'auto',
    prompt_text TEXT,
    prompt_timestamp TEXT,
    prompt_source TEXT,
    response_text TEXT,
    response_timestamp TEXT,
    response_source TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    analysis_status TEXT NOT NULL DEFAULT 'pending',
    risk_score REAL,
    risk_level TEXT,
    risk_categories TEXT,
    category_scores TEXT,
    risk_reasoning TEXT,
    analysis_model TEXT,
    analysis_error TEXT,
    analysis_duration_ms REAL,
    prompt_tokens INTEGER,
    eval_tokens INTEGER,
    tokens_per_sec REAL,
    input_chars INTEGER,
    analyzed_at TEXT
);

CREATE TABLE IF NOT EXISTS turn_files (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    turn_id INTEGER NOT NULL REFERENCES chat_turns(id) ON DELETE CASCADE,
    direction TEXT NOT NULL DEFAULT 'prompt',
    filename TEXT NOT NULL,
    mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',
    size_bytes INTEGER NOT NULL DEFAULT 0,
    encoding TEXT NOT NULL DEFAULT 'utf-8',
    truncated INTEGER NOT NULL DEFAULT 0,
    content TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_chat_turns_analysis_status
    ON chat_turns(analysis_status);

CREATE INDEX IF NOT EXISTS idx_chat_turns_user_host
    ON chat_turns(username, hostname);

CREATE INDEX IF NOT EXISTS idx_chat_turns_open_prompt
    ON chat_turns(hostname, username, platform)
    WHERE prompt_text IS NOT NULL AND response_text IS NULL;

CREATE INDEX IF NOT EXISTS idx_turn_files_turn_id
    ON turn_files(turn_id);
"""


@contextmanager
def get_connection(db_path: Optional[Path] = None) -> Iterator[sqlite3.Connection]:
    target_path = Path(db_path or DB_PATH)
    target_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(target_path), timeout=30.0)
    conn.row_factory = sqlite3.Row
    try:
        conn.execute("PRAGMA journal_mode=WAL;")
        conn.execute("PRAGMA foreign_keys=ON;")
        yield conn
    finally:
        conn.close()


def init_db(db_path: Optional[Path] = None) -> None:
    with get_connection(db_path) as conn:
        conn.executescript(SCHEMA_SQL)

        # Auto-migrate existing databases seamlessly
        batch_cols = [
            row["name"]
            for row in conn.execute("PRAGMA table_info(sync_batches)").fetchall()
        ]
        if "decrypted_entries" not in batch_cols:
            conn.execute(
                "ALTER TABLE sync_batches ADD COLUMN decrypted_entries INTEGER NOT NULL DEFAULT 0"
            )
        if "ingest_duration_ms" not in batch_cols:
            conn.execute("ALTER TABLE sync_batches ADD COLUMN ingest_duration_ms REAL")

        turn_cols = [
            row["name"]
            for row in conn.execute("PRAGMA table_info(chat_turns)").fetchall()
        ]
        if "category_scores" not in turn_cols:
            conn.execute("ALTER TABLE chat_turns ADD COLUMN category_scores TEXT")
        if "analysis_model" not in turn_cols:
            conn.execute("ALTER TABLE chat_turns ADD COLUMN analysis_model TEXT")
        if "analysis_error" not in turn_cols:
            conn.execute("ALTER TABLE chat_turns ADD COLUMN analysis_error TEXT")
        if "analysis_duration_ms" not in turn_cols:
            conn.execute("ALTER TABLE chat_turns ADD COLUMN analysis_duration_ms REAL")
        if "prompt_tokens" not in turn_cols:
            conn.execute("ALTER TABLE chat_turns ADD COLUMN prompt_tokens INTEGER")
        if "eval_tokens" not in turn_cols:
            conn.execute("ALTER TABLE chat_turns ADD COLUMN eval_tokens INTEGER")
        if "tokens_per_sec" not in turn_cols:
            conn.execute("ALTER TABLE chat_turns ADD COLUMN tokens_per_sec REAL")
        if "input_chars" not in turn_cols:
            conn.execute("ALTER TABLE chat_turns ADD COLUMN input_chars INTEGER")

        file_cols = [
            row["name"]
            for row in conn.execute("PRAGMA table_info(turn_files)").fetchall()
        ]
        if "direction" not in file_cols:
            conn.execute(
                "ALTER TABLE turn_files ADD COLUMN direction TEXT NOT NULL DEFAULT 'prompt'"
            )

        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_turn_files_turn_direction ON turn_files(turn_id, direction)"
        )
        conn.commit()


def row_to_turn_file_dict(row: sqlite3.Row, *, include_content: bool = True) -> dict:
    raw_dir = row["direction"]
    direction = raw_dir if raw_dir in ("prompt", "response") else "prompt"
    return {
        "id": row["id"],
        "turnId": row["turn_id"],
        "direction": direction,
        "filename": row["filename"],
        "mimeType": row["mime_type"],
        "sizeBytes": int(row["size_bytes"] or 0),
        "encoding": row["encoding"],
        "truncated": bool(row["truncated"]),
        "content": row["content"] if include_content else None,
        "createdAt": row["created_at"],
    }


def _parse_category_scores(raw_json: Optional[str]) -> dict:
    if not raw_json:
        return {}
    try:
        parsed = json.loads(raw_json)
        if isinstance(parsed, dict):
            return parsed
    except ValueError:
        pass
    return {}


def row_to_turn_dict(row: sqlite3.Row) -> dict:
    raw_categories = row["risk_categories"]
    categories: list[str] = []
    if raw_categories:
        try:
            parsed = json.loads(raw_categories)
            if isinstance(parsed, list):
                categories = [str(item) for item in parsed]
        except ValueError:
            categories = []

    row_keys = set(row.keys())
    category_scores = (
        _parse_category_scores(row["category_scores"])
        if "category_scores" in row_keys
        else {}
    )
    analysis_model = row["analysis_model"] if "analysis_model" in row_keys else None
    analysis_error = row["analysis_error"] if "analysis_error" in row_keys else None

    return {
        "id": row["id"],
        "batchId": row["batch_id"],
        "hostname": row["hostname"],
        "username": row["username"],
        "userDomain": row["user_domain"],
        "platform": row["platform"],
        "model": row["model"],
        "promptText": row["prompt_text"],
        "promptTimestamp": row["prompt_timestamp"],
        "promptSource": row["prompt_source"],
        "responseText": row["response_text"],
        "responseTimestamp": row["response_timestamp"],
        "responseSource": row["response_source"],
        "files": [],
        "createdAt": row["created_at"],
        "updatedAt": row["updated_at"],
        "analysisStatus": row["analysis_status"],
        "riskScore": row["risk_score"],
        "riskLevel": row["risk_level"],
        "riskCategories": categories,
        "categoryScores": category_scores,
        "riskReasoning": row["risk_reasoning"],
        "analysisModel": analysis_model,
        "analysisError": analysis_error,
        "analysisDurationMs": row["analysis_duration_ms"] if "analysis_duration_ms" in row_keys else None,
        "promptTokens": row["prompt_tokens"] if "prompt_tokens" in row_keys else None,
        "evalTokens": row["eval_tokens"] if "eval_tokens" in row_keys else None,
        "tokensPerSec": row["tokens_per_sec"] if "tokens_per_sec" in row_keys else None,
        "inputChars": row["input_chars"] if "input_chars" in row_keys else None,
        "analyzedAt": row["analyzed_at"],
    }


def _attach_files_to_turns(
    conn: sqlite3.Connection,
    turns: list[dict],
    *,
    include_file_content: bool = True,
) -> None:
    if not turns:
        return

    turn_ids = [int(t["id"]) for t in turns]
    placeholders = ",".join("?" for _ in turn_ids)
    columns = (
        "id, turn_id, direction, filename, mime_type, size_bytes, encoding, truncated, content, created_at"
        if include_file_content
        else "id, turn_id, direction, filename, mime_type, size_bytes, encoding, truncated, created_at"
    )

    file_rows = conn.execute(
        f"""
        SELECT {columns}
        FROM turn_files
        WHERE turn_id IN ({placeholders})
        ORDER BY id ASC
        """,
        turn_ids,
    ).fetchall()

    files_by_turn: dict[int, list[dict]] = {}
    for row in file_rows:
        tid = int(row["turn_id"])
        files_by_turn.setdefault(tid, []).append(
            row_to_turn_file_dict(row, include_content=include_file_content)
        )

    for turn in turns:
        turn["files"] = files_by_turn.get(int(turn["id"]), [])


def row_to_batch_dict(row: sqlite3.Row) -> dict:
    row_keys = set(row.keys())
    return {
        "id": row["id"],
        "hostname": row["hostname"],
        "username": row["username"],
        "userDomain": row["user_domain"],
        "sentAt": row["sent_at"],
        "receivedAt": row["received_at"],
        "entryCount": row["entry_count"],
        "decryptedEntries": int(row["decrypted_entries"] or 0) if "decrypted_entries" in row_keys else 0,
        "turnsCreated": row["turns_created"],
        "turnsUpdated": row["turns_updated"],
        "ingestDurationMs": row["ingest_duration_ms"] if "ingest_duration_ms" in row_keys else None,
    }


def list_turns(
    *,
    username: Optional[str] = None,
    hostname: Optional[str] = None,
    platform: Optional[str] = None,
    analysis_status: Optional[str] = None,
    risk_level: Optional[str] = None,
    category: Optional[str] = None,
    search: Optional[str] = None,
    paired_only: bool = False,
    include_file_content: bool = True,
    limit: int = 50,
    offset: int = 0,
    db_path: Optional[Path] = None,
) -> tuple[int, list[dict]]:
    clauses: list[str] = []
    params: list[object] = []

    if username:
        clauses.append("LOWER(username) = LOWER(?)")
        params.append(username)
    if hostname:
        clauses.append("LOWER(hostname) = LOWER(?)")
        params.append(hostname)
    if platform:
        clauses.append("LOWER(platform) = LOWER(?)")
        params.append(platform)
    if analysis_status:
        clauses.append("LOWER(analysis_status) = LOWER(?)")
        params.append(analysis_status)
    if risk_level:
        if risk_level.strip().lower() == "unscored":
            clauses.append("risk_level IS NULL")
        else:
            clauses.append("LOWER(risk_level) = LOWER(?)")
            params.append(risk_level)
    if category:
        clauses.append("risk_categories LIKE ?")
        params.append(f'%"{category.strip()}"%')
    if search:
        like_term = f"%{search.strip()}%"
        clauses.append(
            "(username LIKE ? OR hostname LIKE ? OR COALESCE(prompt_text, '') LIKE ? OR COALESCE(response_text, '') LIKE ? OR COALESCE(risk_reasoning, '') LIKE ?)"
        )
        params.extend([like_term, like_term, like_term, like_term, like_term])
    if paired_only:
        clauses.append("prompt_text IS NOT NULL AND response_text IS NOT NULL")

    where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""

    with get_connection(db_path) as conn:
        total = conn.execute(
            f"SELECT COUNT(*) FROM chat_turns {where_sql}", params
        ).fetchone()[0]

        rows = conn.execute(
            f"""
            SELECT * FROM chat_turns
            {where_sql}
            ORDER BY id DESC
            LIMIT ? OFFSET ?
            """,
            [*params, limit, offset],
        ).fetchall()

        turns = [row_to_turn_dict(r) for r in rows]
        _attach_files_to_turns(conn, turns, include_file_content=include_file_content)

    return int(total), turns


def get_turn_by_id(
    turn_id: int,
    *,
    include_file_content: bool = True,
    db_path: Optional[Path] = None,
) -> Optional[dict]:
    with get_connection(db_path) as conn:
        row = conn.execute(
            "SELECT * FROM chat_turns WHERE id = ?", (turn_id,)
        ).fetchone()
        if not row:
            return None
        turn = row_to_turn_dict(row)
        _attach_files_to_turns(conn, [turn], include_file_content=include_file_content)
    return turn


def get_turn_file_by_id(
    turn_id: int,
    file_id: int,
    db_path: Optional[Path] = None,
) -> Optional[dict]:
    with get_connection(db_path) as conn:
        row = conn.execute(
            """
            SELECT id, turn_id, direction, filename, mime_type, size_bytes, encoding, truncated, content, created_at
            FROM turn_files
            WHERE turn_id = ? AND id = ?
            """,
            (turn_id, file_id),
        ).fetchone()
    return row_to_turn_file_dict(row, include_content=True) if row else None


def reset_stuck_processing_turns(db_path: Optional[Path] = None) -> int:
    """Resets turns left in 'processing' state (e.g. after server restart) back to 'pending'."""
    now_iso = datetime.now(timezone.utc).isoformat()
    with get_connection(db_path) as conn:
        cursor = conn.execute(
            """
            UPDATE chat_turns
            SET analysis_status = 'pending', updated_at = ?
            WHERE analysis_status = 'processing'
            """,
            (now_iso,),
        )
        conn.commit()
        return int(cursor.rowcount or 0)


def get_pending_turn_ids(
    *,
    include_failed: bool = False,
    limit: int = 200,
    db_path: Optional[Path] = None,
) -> list[int]:
    statuses = ("pending", "failed") if include_failed else ("pending",)
    placeholders = ",".join("?" for _ in statuses)
    with get_connection(db_path) as conn:
        rows = conn.execute(
            f"""
            SELECT id FROM chat_turns
            WHERE analysis_status IN ({placeholders})
            ORDER BY id ASC
            LIMIT ?
            """,
            [*statuses, limit],
        ).fetchall()
    return [int(r["id"]) for r in rows]


def mark_turn_processing(turn_id: int, db_path: Optional[Path] = None) -> Optional[dict]:
    """Marks a turn as 'processing' and returns the full turn dict with attached files."""
    now_iso = datetime.now(timezone.utc).isoformat()
    with get_connection(db_path) as conn:
        row = conn.execute(
            "SELECT * FROM chat_turns WHERE id = ?", (turn_id,)
        ).fetchone()
        if not row:
            return None

        conn.execute(
            """
            UPDATE chat_turns
            SET analysis_status = 'processing',
                analysis_error = NULL,
                updated_at = ?
            WHERE id = ?
            """,
            (now_iso, turn_id),
        )
        conn.commit()

        turn = row_to_turn_dict(row)
        turn["analysisStatus"] = "processing"
        turn["analysisError"] = None
        _attach_files_to_turns(conn, [turn], include_file_content=True)
        return turn


def save_turn_analysis(
    turn_id: int,
    *,
    risk_score: float,
    risk_level: str,
    risk_categories: list[str],
    category_scores: dict,
    risk_reasoning: str,
    analysis_model: str,
    analysis_duration_ms: Optional[float] = None,
    prompt_tokens: Optional[int] = None,
    eval_tokens: Optional[int] = None,
    tokens_per_sec: Optional[float] = None,
    input_chars: Optional[int] = None,
    db_path: Optional[Path] = None,
) -> None:
    now_iso = datetime.now(timezone.utc).isoformat()
    with get_connection(db_path) as conn:
        conn.execute(
            """
            UPDATE chat_turns
            SET analysis_status = 'completed',
                risk_score = ?,
                risk_level = ?,
                risk_categories = ?,
                category_scores = ?,
                risk_reasoning = ?,
                analysis_model = ?,
                analysis_error = NULL,
                analysis_duration_ms = ?,
                prompt_tokens = ?,
                eval_tokens = ?,
                tokens_per_sec = ?,
                input_chars = ?,
                analyzed_at = ?,
                updated_at = ?
            WHERE id = ?
            """,
            (
                float(risk_score),
                risk_level,
                json.dumps(risk_categories),
                json.dumps(category_scores),
                risk_reasoning,
                analysis_model,
                round(float(analysis_duration_ms), 1) if analysis_duration_ms is not None else None,
                int(prompt_tokens) if prompt_tokens is not None else None,
                int(eval_tokens) if eval_tokens is not None else None,
                round(float(tokens_per_sec), 2) if tokens_per_sec is not None else None,
                int(input_chars) if input_chars is not None else None,
                now_iso,
                now_iso,
                turn_id,
            ),
        )
        conn.commit()


def mark_turn_analysis_failed(
    turn_id: int,
    error_message: str,
    *,
    analysis_model: Optional[str] = None,
    db_path: Optional[Path] = None,
) -> None:
    now_iso = datetime.now(timezone.utc).isoformat()
    with get_connection(db_path) as conn:
        conn.execute(
            """
            UPDATE chat_turns
            SET analysis_status = 'failed',
                analysis_error = ?,
                analysis_model = COALESCE(?, analysis_model),
                updated_at = ?
            WHERE id = ?
            """,
            (error_message[:1000], analysis_model, now_iso, turn_id),
        )
        conn.commit()


def requeue_turns_for_analysis(
    turn_ids: list[int],
    db_path: Optional[Path] = None,
) -> int:
    if not turn_ids:
        return 0
    now_iso = datetime.now(timezone.utc).isoformat()
    placeholders = ",".join("?" for _ in turn_ids)
    with get_connection(db_path) as conn:
        cursor = conn.execute(
            f"""
            UPDATE chat_turns
            SET analysis_status = 'pending',
                analysis_error = NULL,
                updated_at = ?
            WHERE id IN ({placeholders})
            """,
            [now_iso, *turn_ids],
        )
        conn.commit()
        return int(cursor.rowcount or 0)


def list_batches(
    *,
    limit: int = 50,
    offset: int = 0,
    db_path: Optional[Path] = None,
) -> list[dict]:
    with get_connection(db_path) as conn:
        rows = conn.execute(
            """
            SELECT * FROM sync_batches
            ORDER BY id DESC
            LIMIT ? OFFSET ?
            """,
            (limit, offset),
        ).fetchall()
    return [row_to_batch_dict(r) for r in rows]


def _score_to_risk_level(score: Optional[float]) -> str:
    if score is None:
        return "unscored"
    val = float(score)
    if val <= 10.0:
        return "none"
    if val <= 30.0:
        return "low"
    if val <= 60.0:
        return "medium"
    if val <= 85.0:
        return "high"
    return "critical"


def list_user_risk_summaries(db_path: Optional[Path] = None) -> list[dict]:
    """Aggregates risk metrics per employee, sorted highest-risk first."""
    with get_connection(db_path) as conn:
        turn_rows = conn.execute(
            """
            SELECT
                id,
                username,
                user_domain,
                hostname,
                analysis_status,
                risk_score,
                risk_level,
                risk_categories,
                COALESCE(prompt_timestamp, created_at) AS activity_at
            FROM chat_turns
            ORDER BY id DESC
            """
        ).fetchall()

        file_counts_rows = conn.execute(
            """
            SELECT LOWER(ct.username) AS uname_key, COUNT(tf.id) AS file_cnt
            FROM turn_files tf
            JOIN chat_turns ct ON ct.id = tf.turn_id
            GROUP BY LOWER(ct.username)
            """
        ).fetchall()

    file_counts = {r["uname_key"]: int(r["file_cnt"] or 0) for r in file_counts_rows}
    users: dict[str, dict] = {}

    for row in turn_rows:
        uname = str(row["username"] or "unknown").strip() or "unknown"
        key = uname.lower()
        entry = users.get(key)
        if entry is None:
            entry = {
                "username": uname,
                "userDomain": str(row["user_domain"] or ""),
                "hostnames_set": [],
                "totalTurns": 0,
                "evaluatedTurns": 0,
                "scoreSum": 0.0,
                "maxRiskScore": None,
                "criticalCount": 0,
                "highCount": 0,
                "mediumCount": 0,
                "lowCount": 0,
                "noneCount": 0,
                "unscoredCount": 0,
                "categoryCounts": {},
                "lastActiveAt": row["activity_at"],
            }
            users[key] = entry

        entry["totalTurns"] += 1
        host = str(row["hostname"] or "").strip()
        if host and host not in entry["hostnames_set"]:
            entry["hostnames_set"].append(host)
        if not entry["userDomain"] and row["user_domain"]:
            entry["userDomain"] = str(row["user_domain"])

        if row["activity_at"] and (
            not entry["lastActiveAt"] or str(row["activity_at"]) > str(entry["lastActiveAt"])
        ):
            entry["lastActiveAt"] = row["activity_at"]

        if row["analysis_status"] == "completed" and row["risk_score"] is not None:
            score = float(row["risk_score"])
            entry["evaluatedTurns"] += 1
            entry["scoreSum"] += score
            if entry["maxRiskScore"] is None or score > entry["maxRiskScore"]:
                entry["maxRiskScore"] = score

            lvl = str(row["risk_level"] or _score_to_risk_level(score)).lower()
            if lvl == "critical":
                entry["criticalCount"] += 1
            elif lvl == "high":
                entry["highCount"] += 1
            elif lvl == "medium":
                entry["mediumCount"] += 1
            elif lvl == "low":
                entry["lowCount"] += 1
            else:
                entry["noneCount"] += 1
        else:
            entry["unscoredCount"] += 1

        raw_cats = row["risk_categories"]
        if raw_cats:
            try:
                parsed_cats = json.loads(raw_cats)
                if isinstance(parsed_cats, list):
                    for c in parsed_cats:
                        cs = str(c)
                        entry["categoryCounts"][cs] = entry["categoryCounts"].get(cs, 0) + 1
            except ValueError:
                pass

    results: list[dict] = []
    for key, u in users.items():
        avg_score = (
            round(u["scoreSum"] / u["evaluatedTurns"], 1)
            if u["evaluatedTurns"] > 0
            else None
        )
        max_score = round(u["maxRiskScore"], 1) if u["maxRiskScore"] is not None else None
        top_cats = [
            cat
            for cat, _ in sorted(
                u["categoryCounts"].items(), key=lambda item: (-item[1], item[0])
            )
        ]

        results.append(
            {
                "username": u["username"],
                "userDomain": u["userDomain"],
                "hostnames": u["hostnames_set"],
                "totalTurns": u["totalTurns"],
                "evaluatedTurns": u["evaluatedTurns"],
                "averageRiskScore": avg_score,
                "maxRiskScore": max_score,
                "riskLevel": _score_to_risk_level(max_score),
                "criticalCount": u["criticalCount"],
                "highCount": u["highCount"],
                "mediumCount": u["mediumCount"],
                "lowCount": u["lowCount"],
                "noneCount": u["noneCount"],
                "unscoredCount": u["unscoredCount"],
                "fileCount": file_counts.get(key, 0),
                "topCategories": top_cats,
                "lastActiveAt": u["lastActiveAt"],
            }
        )

    results.sort(
        key=lambda item: (
            -item["criticalCount"],
            -item["highCount"],
            -(item["maxRiskScore"] if item["maxRiskScore"] is not None else -1.0),
            -(item["averageRiskScore"] if item["averageRiskScore"] is not None else -1.0),
            -item["totalTurns"],
            item["username"].lower(),
        )
    )
    return results


def get_stats(
    *,
    username: Optional[str] = None,
    hostname: Optional[str] = None,
    db_path: Optional[Path] = None,
) -> dict:
    clauses: list[str] = []
    ct_clauses: list[str] = []
    params: list[object] = []
    if username:
        clauses.append("LOWER(username) = LOWER(?)")
        ct_clauses.append("LOWER(ct.username) = LOWER(?)")
        params.append(username.strip())
    if hostname:
        clauses.append("LOWER(hostname) = LOWER(?)")
        ct_clauses.append("LOWER(ct.hostname) = LOWER(?)")
        params.append(hostname.strip())

    where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    and_where_sql = f"AND {' AND '.join(clauses)}" if clauses else ""

    with get_connection(db_path) as conn:
        totals = conn.execute(
            f"""
            SELECT
                COUNT(*) AS total_turns,
                SUM(CASE WHEN prompt_text IS NOT NULL AND response_text IS NOT NULL THEN 1 ELSE 0 END) AS paired_turns,
                SUM(CASE WHEN prompt_text IS NOT NULL AND response_text IS NULL THEN 1 ELSE 0 END) AS unanswered_prompts,
                SUM(CASE WHEN prompt_text IS NULL AND response_text IS NOT NULL THEN 1 ELSE 0 END) AS orphan_responses,
                COUNT(DISTINCT LOWER(username)) AS unique_users,
                COUNT(DISTINCT LOWER(hostname)) AS unique_machines,
                AVG(CASE WHEN analysis_status = 'completed' AND risk_score IS NOT NULL THEN risk_score END) AS avg_risk_score,
                MAX(CASE WHEN analysis_status = 'completed' AND risk_score IS NOT NULL THEN risk_score END) AS max_risk_score,
                AVG(CASE WHEN analysis_status = 'completed' AND analysis_duration_ms IS NOT NULL THEN analysis_duration_ms END) AS avg_analysis_ms,
                MIN(CASE WHEN analysis_status = 'completed' AND analysis_duration_ms IS NOT NULL THEN analysis_duration_ms END) AS min_analysis_ms,
                MAX(CASE WHEN analysis_status = 'completed' AND analysis_duration_ms IS NOT NULL THEN analysis_duration_ms END) AS max_analysis_ms,
                AVG(CASE WHEN analysis_status = 'completed' AND prompt_tokens IS NOT NULL THEN prompt_tokens END) AS avg_prompt_tokens,
                AVG(CASE WHEN analysis_status = 'completed' AND eval_tokens IS NOT NULL THEN eval_tokens END) AS avg_eval_tokens,
                AVG(CASE WHEN analysis_status = 'completed' AND tokens_per_sec IS NOT NULL THEN tokens_per_sec END) AS avg_tokens_per_sec
            FROM chat_turns
            {where_sql}
            """,
            params,
        ).fetchone()

        batch_meta = conn.execute(
            f"""
            SELECT
                COUNT(*) AS total_batches,
                MAX(received_at) AS last_sync_at,
                AVG(ingest_duration_ms) AS avg_ingest_ms
            FROM sync_batches
            {where_sql}
            """,
            params,
        ).fetchone()

        if clauses:
            file_meta = conn.execute(
                f"""
                SELECT
                    COUNT(*) AS total_files,
                    SUM(CASE WHEN tf.direction = 'prompt' THEN 1 ELSE 0 END) AS prompt_files,
                    SUM(CASE WHEN tf.direction = 'response' THEN 1 ELSE 0 END) AS response_files
                FROM turn_files tf
                JOIN chat_turns ct ON ct.id = tf.turn_id
                WHERE {' AND '.join(ct_clauses)}
                """,
                params,
            ).fetchone()
        else:
            file_meta = conn.execute(
                """
                SELECT
                    COUNT(*) AS total_files,
                    SUM(CASE WHEN direction = 'prompt' THEN 1 ELSE 0 END) AS prompt_files,
                    SUM(CASE WHEN direction = 'response' THEN 1 ELSE 0 END) AS response_files
                FROM turn_files
                """
            ).fetchone()

        status_rows = conn.execute(
            f"SELECT analysis_status, COUNT(*) AS cnt FROM chat_turns {where_sql} GROUP BY analysis_status",
            params,
        ).fetchall()

        risk_rows = conn.execute(
            f"SELECT COALESCE(risk_level, 'unscored') AS lvl, COUNT(*) AS cnt FROM chat_turns {where_sql} GROUP BY lvl",
            params,
        ).fetchall()

        platform_rows = conn.execute(
            f"SELECT platform, COUNT(*) AS cnt FROM chat_turns {where_sql} GROUP BY platform",
            params,
        ).fetchall()

        source_rows = conn.execute(
            f"""
            SELECT COALESCE(prompt_source, response_source, 'unknown') AS src, COUNT(*) AS cnt
            FROM chat_turns
            {where_sql}
            GROUP BY src
            """,
            params,
        ).fetchall()

        scored_category_rows = conn.execute(
            f"""
            SELECT category_scores
            FROM chat_turns
            WHERE analysis_status = 'completed' AND category_scores IS NOT NULL
            {and_where_sql}
            """,
            params,
        ).fetchall()

    # Aggregate per-category dashboard metrics across all completed turns
    category_agg: dict[str, dict] = {
        key: {"averageScore": 0.0, "maxScore": 0.0, "triggeredTurns": 0}
        for key in RISK_CATEGORY_KEYS
    }
    scored_counts: dict[str, int] = {key: 0 for key in RISK_CATEGORY_KEYS}
    score_sums: dict[str, float] = {key: 0.0 for key in RISK_CATEGORY_KEYS}

    for row in scored_category_rows:
        parsed_cats = _parse_category_scores(row["category_scores"])
        for key in RISK_CATEGORY_KEYS:
            cat_info = parsed_cats.get(key)
            if not isinstance(cat_info, dict):
                continue
            try:
                score_val = float(cat_info.get("score", 0.0))
            except (TypeError, ValueError):
                score_val = 0.0
            scored_counts[key] += 1
            score_sums[key] += score_val
            if score_val > category_agg[key]["maxScore"]:
                category_agg[key]["maxScore"] = round(score_val, 1)
            if score_val > 10.0:
                category_agg[key]["triggeredTurns"] += 1

    for key in RISK_CATEGORY_KEYS:
        if scored_counts[key] > 0:
            category_agg[key]["averageScore"] = round(
                score_sums[key] / scored_counts[key], 1
            )

    prompt_files = int(file_meta["prompt_files"] or 0)
    response_files = int(file_meta["response_files"] or 0)
    avg_score = totals["avg_risk_score"]
    max_score = totals["max_risk_score"]

    return {
        "totalTurns": int(totals["total_turns"] or 0),
        "pairedTurns": int(totals["paired_turns"] or 0),
        "unansweredPrompts": int(totals["unanswered_prompts"] or 0),
        "orphanResponses": int(totals["orphan_responses"] or 0),
        "totalBatches": int(batch_meta["total_batches"] or 0),
        "totalFiles": int(file_meta["total_files"] or 0),
        "promptFiles": prompt_files,
        "responseFiles": response_files,
        "totalFilesUploaded": prompt_files,
        "averageRiskScore": round(float(avg_score), 1) if avg_score is not None else None,
        "maxRiskScore": round(float(max_score), 1) if max_score is not None else None,
        "lastSyncAt": batch_meta["last_sync_at"],
        "uniqueUsers": int(totals["unique_users"] or 0),
        "uniqueMachines": int(totals["unique_machines"] or 0),
        "byAnalysisStatus": {r["analysis_status"]: int(r["cnt"]) for r in status_rows},
        "byRiskLevel": {r["lvl"]: int(r["cnt"]) for r in risk_rows},
        "byCategory": category_agg,
        "byPlatform": {r["platform"]: int(r["cnt"]) for r in platform_rows},
        "performance": {
            "avgAnalysisMs": round(float(totals["avg_analysis_ms"]), 1) if totals["avg_analysis_ms"] is not None else None,
            "minAnalysisMs": round(float(totals["min_analysis_ms"]), 1) if totals["min_analysis_ms"] is not None else None,
            "maxAnalysisMs": round(float(totals["max_analysis_ms"]), 1) if totals["max_analysis_ms"] is not None else None,
            "avgPromptTokens": round(float(totals["avg_prompt_tokens"]), 1) if totals["avg_prompt_tokens"] is not None else None,
            "avgEvalTokens": round(float(totals["avg_eval_tokens"]), 1) if totals["avg_eval_tokens"] is not None else None,
            "avgTokensPerSec": round(float(totals["avg_tokens_per_sec"]), 2) if totals["avg_tokens_per_sec"] is not None else None,
            "avgIngestMs": round(float(batch_meta["avg_ingest_ms"]), 1) if batch_meta["avg_ingest_ms"] is not None else None,
            "captureSources": {r["src"]: int(r["cnt"]) for r in source_rows},
        },
    }


def export_metrics_rows(db_path: Optional[Path] = None) -> list[dict]:
    """Returns flat per-turn analytics rows suitable for CSV export and capstone charts."""
    with get_connection(db_path) as conn:
        rows = conn.execute(
            """
            SELECT
                ct.id AS turn_id,
                ct.batch_id,
                ct.username,
                ct.hostname,
                ct.platform,
                ct.model,
                ct.prompt_source,
                ct.response_source,
                LENGTH(COALESCE(ct.prompt_text, '')) AS prompt_chars,
                LENGTH(COALESCE(ct.response_text, '')) AS response_chars,
                ct.analysis_status,
                ct.analysis_model,
                ct.risk_score,
                ct.risk_level,
                ct.category_scores,
                ct.input_chars,
                ct.prompt_tokens,
                ct.eval_tokens,
                ct.tokens_per_sec,
                ct.analysis_duration_ms,
                ct.prompt_timestamp,
                ct.analyzed_at,
                sb.ingest_duration_ms AS batch_ingest_ms,
                COUNT(tf.id) AS file_count,
                SUM(CASE WHEN tf.direction = 'prompt' THEN 1 ELSE 0 END) AS prompt_files,
                SUM(CASE WHEN tf.direction = 'response' THEN 1 ELSE 0 END) AS response_files
            FROM chat_turns ct
            LEFT JOIN sync_batches sb ON sb.id = ct.batch_id
            LEFT JOIN turn_files tf ON tf.turn_id = ct.id
            GROUP BY ct.id
            ORDER BY ct.id ASC
            """
        ).fetchall()

    out: list[dict] = []
    for r in rows:
        cats = _parse_category_scores(r["category_scores"])
        dur_ms = r["analysis_duration_ms"]
        out.append(
            {
                "turn_id": r["turn_id"],
                "batch_id": r["batch_id"],
                "username": r["username"],
                "hostname": r["hostname"],
                "platform": r["platform"],
                "model": r["model"],
                "prompt_source": r["prompt_source"] or "",
                "response_source": r["response_source"] or "",
                "prompt_chars": int(r["prompt_chars"] or 0),
                "response_chars": int(r["response_chars"] or 0),
                "file_count": int(r["file_count"] or 0),
                "prompt_files": int(r["prompt_files"] or 0),
                "response_files": int(r["response_files"] or 0),
                "analysis_status": r["analysis_status"],
                "analysis_model": r["analysis_model"] or "",
                "risk_score": r["risk_score"] if r["risk_score"] is not None else "",
                "risk_level": r["risk_level"] or "",
                "secrets_score": cats.get("secrets_and_credentials", {}).get("score", ""),
                "pii_score": cats.get("pii_and_compliance", {}).get("score", ""),
                "ip_score": cats.get("intellectual_property", {}).get("score", ""),
                "permission_score": cats.get("permission_scope", {}).get("score", ""),
                "input_chars": r["input_chars"] if r["input_chars"] is not None else "",
                "prompt_tokens": r["prompt_tokens"] if r["prompt_tokens"] is not None else "",
                "eval_tokens": r["eval_tokens"] if r["eval_tokens"] is not None else "",
                "tokens_per_sec": r["tokens_per_sec"] if r["tokens_per_sec"] is not None else "",
                "analysis_duration_ms": dur_ms if dur_ms is not None else "",
                "analysis_duration_sec": round(float(dur_ms) / 1000.0, 3) if dur_ms is not None else "",
                "batch_ingest_ms": r["batch_ingest_ms"] if r["batch_ingest_ms"] is not None else "",
                "prompt_timestamp": r["prompt_timestamp"] or "",
                "analyzed_at": r["analyzed_at"] or "",
            }
        )
    return out
