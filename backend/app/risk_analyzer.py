"""Pluggable AI Risk Analyzer stub (ready for local LLM integration)."""


def enqueue_turns_for_analysis(turn_ids: list[int], db_path=None) -> None:
    """
    Hook invoked after new or newly-paired conversation turns are persisted.

    Currently leaves rows in `analysis_status = 'pending'` until the local LLM
    risk evaluation worker is enabled.
    """
    _ = (turn_ids, db_path)

