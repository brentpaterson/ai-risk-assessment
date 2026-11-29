"""Extracts readable text from attached prompt/response files for LLM risk analysis."""

import base64
import io
import zipfile
from pathlib import Path
from xml.etree import ElementTree as ET

from openpyxl import load_workbook
from pypdf import PdfReader

MAX_CHARS_PER_FILE = 12_000
MAX_TOTAL_FILE_CHARS = 24_000
MAX_XLSX_ROWS_PER_SHEET = 250


def _truncate_text(text: str, limit: int) -> tuple[str, bool]:
    cleaned = text.strip()
    if len(cleaned) <= limit:
        return cleaned, False
    return cleaned[:limit] + f"\n...[truncated {len(cleaned) - limit} chars]", True


def _extract_pdf_text(raw_bytes: bytes) -> str:
    reader = PdfReader(io.BytesIO(raw_bytes))
    pages: list[str] = []
    for idx, page in enumerate(reader.pages, start=1):
        try:
            page_text = (page.extract_text() or "").strip()
        except Exception:
            page_text = ""
        if page_text:
            pages.append(f"[Page {idx}]\n{page_text}")
    return "\n\n".join(pages)


def _extract_docx_text(raw_bytes: bytes) -> str:
    """Extracts paragraphs, table cells, headers, and footers from a .docx ZIP archive."""
    parts: list[str] = []
    with zipfile.ZipFile(io.BytesIO(raw_bytes)) as zf:
        xml_names = [
            name
            for name in zf.namelist()
            if name == "word/document.xml"
            or (name.startswith("word/header") and name.endswith(".xml"))
            or (name.startswith("word/footer") and name.endswith(".xml"))
        ]
        for xml_name in sorted(xml_names):
            try:
                root = ET.fromstring(zf.read(xml_name))
            except Exception:
                continue

            for paragraph in root.iter():
                if paragraph.tag.endswith("}p") or paragraph.tag == "p":
                    runs = [
                        node.text
                        for node in paragraph.iter()
                        if (node.tag.endswith("}t") or node.tag == "t") and node.text
                    ]
                    line = "".join(runs).strip()
                    if line:
                        parts.append(line)
    return "\n".join(parts)


def _extract_pptx_text(raw_bytes: bytes) -> str:
    """Extracts slide text from a .pptx ZIP archive."""
    slides: list[str] = []
    with zipfile.ZipFile(io.BytesIO(raw_bytes)) as zf:
        slide_names = sorted(
            name
            for name in zf.namelist()
            if name.startswith("ppt/slides/slide") and name.endswith(".xml")
        )
        for slide_name in slide_names:
            try:
                root = ET.fromstring(zf.read(slide_name))
            except Exception:
                continue
            texts = [
                node.text.strip()
                for node in root.iter()
                if (node.tag.endswith("}t") or node.tag == "t")
                and node.text
                and node.text.strip()
            ]
            if texts:
                slides.append(" ".join(texts))
    return "\n\n".join(slides)


def _extract_xlsx_text(raw_bytes: bytes) -> str:
    wb = load_workbook(io.BytesIO(raw_bytes), read_only=True, data_only=True)
    sections: list[str] = []
    try:
        for sheet_name in wb.sheetnames:
            ws = wb[sheet_name]
            rows_out: list[str] = []
            for row_idx, row in enumerate(ws.iter_rows(values_only=True)):
                if row_idx >= MAX_XLSX_ROWS_PER_SHEET:
                    rows_out.append("...[additional rows truncated]")
                    break
                cells = [str(cell).strip() if cell is not None else "" for cell in row]
                if any(cells):
                    rows_out.append("\t".join(cells))
            if rows_out:
                sections.append(f"[Sheet: {sheet_name}]\n" + "\n".join(rows_out))
    finally:
        wb.close()
    return "\n\n".join(sections)


def extract_file_for_llm(file_record: dict, char_budget: int = MAX_CHARS_PER_FILE) -> str:
    """
    Converts a single `turn_files` dict into a safe, bounded text block for the LLM prompt.
    Extracts readable text from UTF-8 text/code/CSV and Base64 PDF/DOCX/XLSX/PPTX files;
    skips raw image/binary bytes while preserving filename and size metadata.
    """
    filename = str(file_record.get("filename") or "unnamed_file")
    direction = str(file_record.get("direction") or "prompt")
    mime_type = str(file_record.get("mimeType") or "application/octet-stream").lower()
    size_bytes = int(file_record.get("sizeBytes") or 0)
    encoding = str(file_record.get("encoding") or "utf-8").lower()
    content = file_record.get("content") or ""
    ext = Path(filename).suffix.lower()

    header = (
        f"--- File ({direction}): {filename} "
        f"[mime={mime_type}, size={size_bytes} bytes, encoding={encoding}] ---"
    )

    if encoding == "omitted_too_large":
        return f"{header}\n[Content omitted because file exceeded the 5 MB capture limit.]"

    if encoding in ("unavailable", "read_error"):
        return f"{header}\n[Content could not be captured; assess filename/context only.]"

    if encoding == "utf-8":
        if not content:
            return f"{header}\n[Empty file]"
        snippet, _ = _truncate_text(str(content), char_budget)
        return f"{header}\n{snippet}"

    if encoding == "base64":
        # Skip raw image/audio/video bytes — keep metadata only
        if mime_type.startswith(("image/", "audio/", "video/")):
            return f"{header}\n[Binary media file skipped for text analysis.]"

        if not content:
            return f"{header}\n[Empty binary file.]"

        try:
            raw_bytes = base64.b64decode(content)
        except Exception:
            return f"{header}\n[Could not decode Base64 file bytes.]"

        extracted = ""
        try:
            if ext == ".pdf" or mime_type == "application/pdf":
                extracted = _extract_pdf_text(raw_bytes)
            elif ext == ".docx" or "wordprocessingml" in mime_type:
                extracted = _extract_docx_text(raw_bytes)
            elif ext in (".xlsx", ".xlsm") or "spreadsheetml" in mime_type:
                extracted = _extract_xlsx_text(raw_bytes)
            elif ext == ".pptx" or "presentationml" in mime_type:
                extracted = _extract_pptx_text(raw_bytes)
            else:
                return f"{header}\n[Unsupported binary file format skipped for text analysis.]"
        except Exception as exc:
            return f"{header}\n[Failed to extract text from {ext or mime_type}: {exc}]"

        if not extracted.strip():
            return f"{header}\n[No readable text extracted from document (possibly scanned/image-only).]"

        snippet, _ = _truncate_text(extracted, char_budget)
        return f"{header}\n{snippet}"

    return f"{header}\n[Unrecognized encoding; content skipped.]"


def format_files_for_llm(files: list[dict]) -> str:
    """Formats all files attached to a turn within the total file character budget."""
    if not files:
        return "(none)"

    blocks: list[str] = []
    remaining = MAX_TOTAL_FILE_CHARS

    for file_record in files:
        if remaining <= 200:
            filename = file_record.get("filename") or "unnamed_file"
            direction = file_record.get("direction") or "prompt"
            blocks.append(
                f"--- File ({direction}): {filename} ---\n[Omitted: turn file character budget reached.]"
            )
            continue

        budget = min(MAX_CHARS_PER_FILE, remaining)
        block = extract_file_for_llm(file_record, char_budget=budget)
        blocks.append(block)
        remaining -= len(block)

    return "\n\n".join(blocks)
