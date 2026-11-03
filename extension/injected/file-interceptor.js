/**
 * AI Risk Assessment - File Upload & Encoding Helper (Main World)
 * Captures user-uploaded files via file pickers (including detached inputs & showOpenFilePicker),
 * drag-and-drop, and clipboard paste, and provides shared UTF-8 / Base64 byte encoding for both
 * prompt uploads and response file downloads.
 */

const AIRiskFileInterceptor = {
  MAX_FILE_BYTES: 5 * 1024 * 1024, // 5 MB per file cap
  MAX_TURN_TOTAL_BYTES: 20 * 1024 * 1024, // 20 MB total per turn cap
  STALE_MS: 30 * 60 * 1000, // 30 minutes

  stagedItems: [],
  seenFiles: typeof WeakSet !== "undefined" ? new WeakSet() : null,

  BINARY_EXTENSIONS: new Set([
    "pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "odt", "ods", "odp",
    "png", "jpg", "jpeg", "gif", "webp", "bmp", "ico", "tiff", "avif", "heic",
    "zip", "gz", "tgz", "tar", "7z", "rar", "bz2", "xz",
    "exe", "dll", "so", "dylib", "bin", "wasm", "class", "pyc", "pdb",
    "mp3", "wav", "ogg", "flac", "m4a", "mp4", "mkv", "mov", "avi", "webm",
    "sqlite", "sqlite3", "db", "parquet", "feather", "npy", "npz", "pkl", "pt"
  ]),

  MIME_BY_EXTENSION: {
    csv: "text/csv",
    tsv: "text/tab-separated-values",
    txt: "text/plain",
    md: "text/markdown",
    json: "application/json",
    jsonl: "application/x-ndjson",
    xml: "application/xml",
    yaml: "application/yaml",
    yml: "application/yaml",
    html: "text/html",
    css: "text/css",
    js: "text/javascript",
    ts: "text/typescript",
    py: "text/x-python",
    sql: "application/sql",
    sh: "text/x-shellscript",
    ps1: "text/plain",
    pdf: "application/pdf",
    doc: "application/msword",
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    xls: "application/vnd.ms-excel",
    xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ppt: "application/vnd.ms-powerpoint",
    pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    zip: "application/zip",
    gz: "application/gzip",
    tar: "application/x-tar",
    "7z": "application/x-7z-compressed",
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    gif: "image/gif",
    webp: "image/webp",
    svg: "image/svg+xml"
  },

  /**
   * Resolves a clean MIME type using response/file metadata or filename extension fallback.
   */
  inferMimeType(filename, rawMimeType) {
    const cleaned = String(rawMimeType || "")
      .split(";")[0]
      .trim()
      .toLowerCase();

    if (
      cleaned &&
      cleaned !== "application/octet-stream" &&
      cleaned !== "binary/octet-stream"
    ) {
      return cleaned;
    }

    const extMatch = String(filename || "").toLowerCase().match(/\.([a-z0-9]+)$/);
    if (extMatch && this.MIME_BY_EXTENSION[extMatch[1]]) {
      return this.MIME_BY_EXTENSION[extMatch[1]];
    }

    return cleaned || "application/octet-stream";
  },

  /**
   * Checks whether a filename or MIME type is a known binary format (e.g. Office Zip, PDF, Image).
   */
  isKnownBinaryType(filename, mimeType) {
    const mime = (mimeType || "").toLowerCase();
    if (
      mime.startsWith("image/") ||
      mime.startsWith("audio/") ||
      mime.startsWith("video/") ||
      mime === "application/pdf" ||
      mime === "application/zip" ||
      mime === "application/x-zip-compressed" ||
      mime === "application/gzip" ||
      mime.includes("officedocument") ||
      mime.includes("msword") ||
      mime.includes("ms-excel") ||
      mime.includes("ms-powerpoint")
    ) {
      if (!mime.includes("svg")) {
        return true;
      }
    }

    const extMatch = String(filename || "").toLowerCase().match(/\.([a-z0-9]+)$/);
    if (extMatch && this.BINARY_EXTENSIONS.has(extMatch[1])) {
      return true;
    }

    return false;
  },

  /**
   * Converts a Uint8Array into a Base64 string in 32 KB chunks without stack overflow.
   */
  bytesToBase64(bytes) {
    const chunkSize = 0x8000;
    const chunks = [];
    for (let i = 0; i < bytes.length; i += chunkSize) {
      chunks.push(String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize)));
    }
    return btoa(chunks.join(""));
  },

  /**
   * Encodes a Uint8Array into { filename, mimeType, sizeBytes, encoding, truncated, content }.
   * Shared by both user prompt uploads and assistant response file downloads.
   */
  encodeBytes(bytes, rawFilename, rawMimeType) {
    const filename = rawFilename || "unnamed_file";
    const mimeType = this.inferMimeType(filename, rawMimeType);
    const byteArray = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || 0);

    if (byteArray.length > this.MAX_FILE_BYTES) {
      return {
        filename,
        mimeType,
        sizeBytes: byteArray.length,
        encoding: "omitted_too_large",
        truncated: true,
        content: ""
      };
    }

    if (byteArray.length === 0) {
      return {
        filename,
        mimeType,
        sizeBytes: 0,
        encoding: "utf-8",
        truncated: false,
        content: ""
      };
    }

    if (this.isKnownBinaryType(filename, mimeType)) {
      return {
        filename,
        mimeType,
        sizeBytes: byteArray.length,
        encoding: "base64",
        truncated: false,
        content: this.bytesToBase64(byteArray)
      };
    }

    // Handle UTF-16 LE / BE BOM text files cleanly
    if (byteArray.length >= 2 && byteArray[0] === 0xff && byteArray[1] === 0xfe) {
      try {
        const text16Le = new TextDecoder("utf-16le", { fatal: true }).decode(byteArray.subarray(2));
        return {
          filename,
          mimeType,
          sizeBytes: byteArray.length,
          encoding: "utf-8",
          truncated: false,
          content: text16Le
        };
      } catch {}
    }

    if (byteArray.length >= 2 && byteArray[0] === 0xfe && byteArray[1] === 0xff) {
      try {
        const text16Be = new TextDecoder("utf-16be", { fatal: true }).decode(byteArray.subarray(2));
        return {
          filename,
          mimeType,
          sizeBytes: byteArray.length,
          encoding: "utf-8",
          truncated: false,
          content: text16Be
        };
      } catch {}
    }

    // Check first 8 KB for binary NUL bytes before attempting strict UTF-8 decode
    const sampleLen = Math.min(byteArray.length, 8192);
    let hasNullByte = false;
    for (let i = 0; i < sampleLen; i++) {
      if (byteArray[i] === 0x00) {
        hasNullByte = true;
        break;
      }
    }

    if (!hasNullByte) {
      try {
        const decodedText = new TextDecoder("utf-8", { fatal: true }).decode(byteArray);
        return {
          filename,
          mimeType,
          sizeBytes: byteArray.length,
          encoding: "utf-8",
          truncated: false,
          content: decodedText
        };
      } catch {
        // Invalid UTF-8 sequence -> treat as binary Base64 below
      }
    }

    return {
      filename,
      mimeType,
      sizeBytes: byteArray.length,
      encoding: "base64",
      truncated: false,
      content: this.bytesToBase64(byteArray)
    };
  },

  /**
   * Reads a browser File object into { filename, mimeType, sizeBytes, encoding, truncated, content }.
   */
  async readFileObject(file) {
    const filename = file?.name || "unnamed_upload";
    const mimeType = this.inferMimeType(filename, file?.type);
    const sizeBytes = typeof file?.size === "number" ? file.size : 0;

    if (sizeBytes > this.MAX_FILE_BYTES) {
      return {
        filename,
        mimeType,
        sizeBytes,
        encoding: "omitted_too_large",
        truncated: true,
        content: ""
      };
    }

    try {
      const arrayBuffer = await file.arrayBuffer();
      return this.encodeBytes(new Uint8Array(arrayBuffer), filename, mimeType);
    } catch {
      return {
        filename,
        mimeType,
        sizeBytes,
        encoding: "read_error",
        truncated: false,
        content: ""
      };
    }
  },

  /**
   * Prunes expired staged files older than STALE_MS.
   */
  pruneStale() {
    const cutoff = Date.now() - this.STALE_MS;
    this.stagedItems = this.stagedItems.filter((item) => item.capturedAt >= cutoff);
  },

  /**
   * Stages a list/array of File objects captured from picker, drop, or paste.
   */
  stageFiles(fileList, state) {
    if (!fileList || !fileList.length) return;
    this.pruneStale();

    const newlyAdded = [];
    for (let i = 0; i < fileList.length; i++) {
      const file = fileList[i];
      if (!file || typeof file.arrayBuffer !== "function") continue;

      if (this.seenFiles && this.seenFiles.has(file)) {
        continue;
      }
      if (this.seenFiles) {
        this.seenFiles.add(file);
      }

      const item = {
        filename: file.name || "unnamed_upload",
        mimeType: this.inferMimeType(file.name, file.type),
        sizeBytes: typeof file.size === "number" ? file.size : 0,
        capturedAt: Date.now(),
        resolved: null,
        promise: null
      };

      item.promise = (async () => {
        const result = await this.readFileObject(file);
        item.resolved = result;
        this.broadcastStagedSnapshot();
        return result;
      })();

      this.stagedItems.push(item);
      newlyAdded.push(item.filename);
    }

    if (newlyAdded.length > 0) {
      state?.logComplex?.("Files", "📎 Staged uploaded file(s):", newlyAdded);
    }
  },

  /**
   * Syncs resolved staged files to Isolated World so DOM fallback also has access if needed.
   */
  broadcastStagedSnapshot() {
    this.pruneStale();
    const readyFiles = this.stagedItems
      .map((item) => item.resolved)
      .filter(Boolean);

    window.postMessage(
      {
        type: "AI_RISK_STAGED_FILES_SYNC",
        files: readyFiles
      },
      "*"
    );
  },

  /**
   * Enforces the total per-turn payload size budget across multiple files.
   */
  enforceTurnSizeBudget(files) {
    let runningBytes = 0;
    return files.map((f) => {
      const contentLen = typeof f.content === "string" ? f.content.length : 0;
      if (contentLen > 0 && runningBytes + contentLen > this.MAX_TURN_TOTAL_BYTES) {
        return {
          filename: f.filename,
          mimeType: f.mimeType,
          sizeBytes: f.sizeBytes,
          encoding: "omitted_too_large",
          truncated: true,
          content: ""
        };
      }
      runningBytes += contentLen;
      return f;
    });
  },

  /**
   * Resolves and consumes the files attached to an outbound prompt request.
   */
  async consumeForRequest(attachmentInfo) {
    this.pruneStale();

    const resolvedPool = [];
    for (const item of this.stagedItems) {
      const fileData = item.resolved || (await item.promise);
      if (fileData) {
        resolvedPool.push(fileData);
      }
    }

    const isStructured = Boolean(attachmentInfo?.isStructuredChatRequest);
    const hasPayloadAttachments = Boolean(attachmentInfo?.hasAttachmentsInPayload);
    const hints = Array.isArray(attachmentInfo?.hints) ? attachmentInfo.hints : [];

    // Structured request (e.g. ChatGPT) with 0 attachments -> user removed any staged files or sent plain text
    if (isStructured && !hasPayloadAttachments) {
      this.stagedItems = [];
      this.broadcastStagedSnapshot();
      return [];
    }

    // Match hints against staged pool
    if (hasPayloadAttachments && hints.length > 0) {
      const usedIndices = new Set();
      const matchedFiles = [];

      for (const hint of hints) {
        let matchIdx = -1;

        // 1. Exact name + size match
        if (hint.name && hint.sizeBytes > 0) {
          matchIdx = resolvedPool.findIndex(
            (f, idx) => !usedIndices.has(idx) && f.filename === hint.name && f.sizeBytes === hint.sizeBytes
          );
        }

        // 2. Exact name match
        if (matchIdx === -1 && hint.name) {
          matchIdx = resolvedPool.findIndex(
            (f, idx) => !usedIndices.has(idx) && f.filename === hint.name
          );
        }

        // 3. Exact byte size match (e.g. pasted image_asset_pointer without filename in parts)
        if (matchIdx === -1 && hint.sizeBytes > 0) {
          matchIdx = resolvedPool.findIndex(
            (f, idx) => !usedIndices.has(idx) && f.sizeBytes === hint.sizeBytes
          );
        }

        // 4. Fallback to first unused staged file if counts align
        if (matchIdx === -1 && resolvedPool.length > usedIndices.size && !hint.name) {
          matchIdx = resolvedPool.findIndex((_, idx) => !usedIndices.has(idx));
        }

        if (matchIdx !== -1) {
          usedIndices.add(matchIdx);
          const matched = { ...resolvedPool[matchIdx] };
          if (hint.name && matched.filename === "unnamed_upload") {
            matched.filename = hint.name;
          }
          matchedFiles.push(matched);
        } else if (hint.inlineContent) {
          matchedFiles.push({
            filename: hint.name || "attachment.txt",
            mimeType: this.inferMimeType(hint.name, hint.mimeType || "text/plain"),
            sizeBytes: hint.sizeBytes || hint.inlineContent.length,
            encoding: "utf-8",
            truncated: false,
            content: hint.inlineContent
          });
        } else if (hint.name) {
          matchedFiles.push({
            filename: hint.name,
            mimeType: this.inferMimeType(hint.name, hint.mimeType),
            sizeBytes: hint.sizeBytes || 0,
            encoding: "unavailable",
            truncated: false,
            content: ""
          });
        }
      }

      // Clear staged pool after prompt submission
      this.stagedItems = [];
      this.broadcastStagedSnapshot();
      return this.enforceTurnSizeBudget(matchedFiles);
    }

    // Unstructured / generic endpoint: attach any staged files from this composer turn
    this.stagedItems = [];
    this.broadcastStagedSnapshot();
    return this.enforceTurnSizeBudget(resolvedPool);
  },

  /**
   * Installs DOM & API hooks in the Main World to capture user-selected files.
   */
  install(state) {
    // 1. Hook HTMLInputElement.prototype.click to catch detached <input type="file"> pickers
    if (typeof HTMLInputElement !== "undefined" && HTMLInputElement.prototype?.click) {
      const originalClick = HTMLInputElement.prototype.click;
      HTMLInputElement.prototype.click = function (...args) {
        try {
          if (this.type === "file" && !this.__aiRiskFileInputHooked) {
            this.__aiRiskFileInputHooked = true;
            this.addEventListener(
              "change",
              () => {
                if (this.files?.length) {
                  AIRiskFileInterceptor.stageFiles(this.files, state);
                }
              },
              true
            );
          }
        } catch {}
        return originalClick.apply(this, args);
      };
    }

    // 2. Capture standard <input type="file"> change events in the document
    document.addEventListener(
      "change",
      (event) => {
        const target = event.target;
        if (target && target.tagName === "INPUT" && target.type === "file" && target.files?.length) {
          this.stageFiles(target.files, state);
        }
      },
      true
    );

    // 3. Capture drag-and-drop file uploads
    document.addEventListener(
      "drop",
      (event) => {
        if (event.dataTransfer?.files?.length) {
          this.stageFiles(event.dataTransfer.files, state);
        }
      },
      true
    );

    // 4. Capture clipboard-pasted files / screenshots
    document.addEventListener(
      "paste",
      (event) => {
        if (event.clipboardData?.files?.length) {
          this.stageFiles(event.clipboardData.files, state);
        }
      },
      true
    );

    // 5. Hook File System Access API picker if used by the web app
    if (typeof window.showOpenFilePicker === "function") {
      const originalPicker = window.showOpenFilePicker;
      window.showOpenFilePicker = async function (...args) {
        const handles = await originalPicker.apply(this, args);
        try {
          if (Array.isArray(handles) && handles.length > 0) {
            const files = await Promise.all(handles.map((h) => h.getFile()));
            AIRiskFileInterceptor.stageFiles(files, state);
          }
        } catch {}
        return handles;
      };
    }
  }
};

if (typeof module !== "undefined" && module.exports) {
  module.exports = { AIRiskFileInterceptor };
}
