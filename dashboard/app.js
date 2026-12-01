/**
 * AI Risk Assessment — Security Dashboard Client
 * Consumes FastAPI endpoints (/api/stats, /api/llm/status, /api/turns, /api/batches).
 */

(() => {
  const API_BASE = ""; // Same origin as FastAPI server (http://localhost:8000)
  const PAGE_SIZE = 25;
  const GAUGE_ARC_LENGTH = 289.03;

  const CATEGORIES = [
    {
      key: "secrets_and_credentials",
      label: "Secrets & Credentials",
      shortLabel: "Secrets",
      desc: "API keys, passwords, private keys, tokens, .env secrets"
    },
    {
      key: "pii_and_compliance",
      label: "PII, HIPAA, & GDPR",
      shortLabel: "PII / Compliance",
      desc: "SSNs, payroll, patient PHI, personal & EU regulated data"
    },
    {
      key: "intellectual_property",
      label: "Intellectual Property",
      shortLabel: "IP / Proprietary",
      desc: "Proprietary source code, financials, roadmaps, confidential docs"
    },
    {
      key: "permission_scope",
      label: "Permission Scope Risk",
      shortLabel: "Permissions",
      desc: "Broad OAuth/cloud grants, wildcard IAM, security bypasses"
    }
  ];

  // Colorblind-safe Okabe-Ito + Paul Tol palette paired with distinct shape symbols
  const LEVEL_COLORS = {
    none: "#0072b2",
    low: "#009e73",
    medium: "#c87f00",
    high: "#d55e00",
    critical: "#882255",
    unscored: "#64748b"
  };

  const LEVEL_SYMBOLS = {
    none: "✓",
    low: "●",
    medium: "▲",
    high: "◆",
    critical: "‼",
    unscored: "—"
  };

  const LEVEL_ORDER = ["critical", "high", "medium", "low", "none", "unscored"];

  function levelSymbol(lvl) {
    return LEVEL_SYMBOLS[lvl] || "—";
  }

  function formatLevelPill(lvl, scorePrefix = "") {
    const sym = levelSymbol(lvl);
    const label = lvl === "unscored" ? "Unscored" : lvl;
    return scorePrefix ? `${sym} ${scorePrefix} · ${label}` : `${sym} ${label}`;
  }

  const state = {
    activeTab: "turns",
    page: 0,
    totalTurns: 0,
    selectedUser: "",
    users: [],
    filters: {
      search: "",
      riskLevel: "",
      category: "",
      status: ""
    },
    selectedTurnId: null,
    refreshTimer: null,
    searchDebounce: null
  };

  // DOM helpers
  const $ = (id) => document.getElementById(id);

  function escapeHtml(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function scoreToLevel(score) {
    if (score === null || score === undefined || Number.isNaN(Number(score))) {
      return "unscored";
    }
    const n = Number(score);
    if (n <= 10) return "none";
    if (n <= 30) return "low";
    if (n <= 60) return "medium";
    if (n <= 85) return "high";
    return "critical";
  }

  function formatTimestamp(iso) {
    if (!iso) return "—";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit"
    });
  }

  function formatBytes(bytes) {
    const n = Number(bytes || 0);
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  }

  function showToast(message, isError = false) {
    const el = $("toast");
    el.textContent = message;
    el.classList.toggle("toast-error", isError);
    el.classList.remove("hidden");
    clearTimeout(el.__hideTimer);
    el.__hideTimer = setTimeout(() => el.classList.add("hidden"), 4500);
  }

  async function apiJson(path, options = {}) {
    const resp = await fetch(`${API_BASE}${path}`, options);
    if (!resp.ok) {
      let detail = `HTTP ${resp.status}`;
      try {
        const err = await resp.json();
        if (err?.detail) detail = err.detail;
      } catch {}
      throw new Error(detail);
    }
    return await resp.json();
  }

  // Renderers
  function renderLlmStatus(status) {
    const pill = $("llm-status-pill");
    const icon = $("llm-status-icon");
    const text = $("llm-status-text");
    pill.classList.remove("status-loading", "status-ok", "status-warn", "status-error");

    if (status.reachable && status.modelAvailable && status.skillLoaded) {
      pill.classList.add("status-ok");
      if (icon) icon.textContent = "✓";
      text.textContent = `Ollama Ready · ${status.configuredModel}`;
      pill.title = `Connected to ${status.ollamaUrl} | Skill: ${status.skillPath}`;
    } else if (status.reachable && !status.modelAvailable) {
      pill.classList.add("status-warn");
      if (icon) icon.textContent = "▲";
      text.textContent = `Model Missing · ${status.configuredModel}`;
      pill.title = `Ollama is running, but '${status.configuredModel}' is not pulled yet. Run: ollama pull ${status.configuredModel}`;
    } else {
      pill.classList.add("status-error");
      if (icon) icon.textContent = "✕";
      text.textContent = "Ollama Offline";
      pill.title = status.error || `Start Ollama at ${status.ollamaUrl}`;
    }
  }

  function renderOverallGauge(stats) {
    const avg = stats.averageRiskScore;
    const peak = stats.maxRiskScore;
    const level = scoreToLevel(avg);
    const color = LEVEL_COLORS[level] || LEVEL_COLORS.unscored;

    $("overall-gauge-title").textContent = state.selectedUser
      ? `${state.selectedUser} — Risk Profile`
      : "Overall Organization Risk";
    $("overall-gauge-sub").textContent = state.selectedUser
      ? `Mean LLM risk score across ${state.selectedUser}'s evaluated AI turns`
      : "Mean LLM risk score across evaluated AI turns";

    const arc = $("gauge-arc");
    const pct = avg === null || avg === undefined ? 0 : Math.max(0, Math.min(100, Number(avg))) / 100;
    const offset = GAUGE_ARC_LENGTH * (1 - pct);
    arc.style.strokeDashoffset = offset.toFixed(2);
    arc.style.stroke = color;

    $("gauge-score-text").textContent = avg === null || avg === undefined ? "--" : Math.round(avg);
    const badge = $("overall-level-badge");
    badge.className = `risk-pill level-${level}`;
    badge.textContent = formatLevelPill(level);

    $("peak-score-value").textContent = peak === null || peak === undefined ? "--" : `${Math.round(peak)} / 100`;
    const completed = Number(stats.byAnalysisStatus?.completed || 0);
    $("evaluated-count-value").textContent = `${completed} / ${stats.totalTurns || 0}`;
  }

  function renderCategoryCards(stats) {
    const grid = $("categories-grid");
    const byCategory = stats.byCategory || {};
    const hasCompleted = Number(stats.byAnalysisStatus?.completed || 0) > 0;

    grid.innerHTML = CATEGORIES.map((cat) => {
      const data = byCategory[cat.key] || { averageScore: 0, maxScore: 0, triggeredTurns: 0 };
      const score = hasCompleted ? Number(data.averageScore || 0) : null;
      const level = scoreToLevel(score);
      const color = LEVEL_COLORS[level];
      const isActive = state.filters.category === cat.key;

      return `
        <article class="category-card ${isActive ? "active-filter" : ""}" data-category="${cat.key}" tabindex="0" role="button">
          <div class="cat-top">
            <div>
              <h3 class="cat-title">${escapeHtml(cat.label)}</h3>
              <p class="cat-desc">${escapeHtml(cat.desc)}</p>
            </div>
            <span class="risk-pill level-${level}">${escapeHtml(formatLevelPill(level))}</span>
          </div>
          <div>
            <div class="cat-metrics">
              <span class="cat-score-num" style="color: ${color};">${score === null ? "--" : Math.round(score)}</span>
              <span class="cat-score-meta">Peak ${Math.round(data.maxScore || 0)} · ${data.triggeredTurns || 0} flagged</span>
            </div>
            <div class="progress-track" style="margin-top: 8px;">
              <div class="progress-fill" style="width: ${score === null ? 0 : Math.min(100, score)}%; background-color: ${color};"></div>
            </div>
          </div>
        </article>
      `;
    }).join("");

    grid.querySelectorAll(".category-card").forEach((card) => {
      const handleSelect = () => {
        const key = card.getAttribute("data-category");
        state.filters.category = state.filters.category === key ? "" : key;
        $("filter-category").value = state.filters.category;
        state.page = 0;
        switchTab("turns");
        refreshAll();
      };
      card.addEventListener("click", handleSelect);
      card.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          handleSelect();
        }
      });
    });
  }

  function renderKpisAndDistribution(stats) {
    const byRisk = stats.byRiskLevel || {};
    const byStatus = stats.byAnalysisStatus || {};

    const criticalCount = Number(byRisk.critical || 0);
    const highCount = Number(byRisk.high || 0);
    const pendingCount = Number(byStatus.pending || 0) + Number(byStatus.failed || 0);

    $("kpi-total-turns").textContent = stats.totalTurns || 0;
    $("kpi-paired-sub").textContent = `${stats.pairedTurns || 0} paired · ${pendingCount} awaiting score`;

    $("kpi-high-critical").textContent = criticalCount + highCount;
    $("kpi-high-critical-sub").textContent = `${criticalCount} critical · ${highCount} high`;

    $("kpi-users").textContent = `${stats.uniqueUsers || 0} user${stats.uniqueUsers === 1 ? "" : "s"}`;
    $("kpi-machines-sub").textContent = `${stats.uniqueMachines || 0} machine${stats.uniqueMachines === 1 ? "" : "s"}`;

    $("kpi-files").textContent = stats.totalFiles || 0;
    $("kpi-files-sub").textContent = `${stats.promptFiles || 0} prompt · ${stats.responseFiles || 0} response`;

    $("kpi-last-sync").textContent = stats.lastSyncAt ? formatTimestamp(stats.lastSyncAt) : "Never";
    $("kpi-batches-sub").textContent = `${stats.totalBatches || 0} total batch${stats.totalBatches === 1 ? "" : "es"}`;

    const pendingBadge = $("pending-badge");
    if (pendingCount > 0) {
      pendingBadge.textContent = String(pendingCount);
      pendingBadge.classList.remove("hidden");
    } else {
      pendingBadge.classList.add("hidden");
    }

    // Risk distribution stacked bar + legend
    const total = Number(stats.totalTurns || 0);
    const barEl = $("dist-bar");
    const legendEl = $("dist-legend");

    if (total === 0) {
      barEl.innerHTML = "";
    } else {
      barEl.innerHTML = LEVEL_ORDER.map((lvl) => {
        const count = Number(byRisk[lvl] || 0);
        if (count <= 0) return "";
        const widthPct = (count / total) * 100;
        return `<div class="dist-segment pattern-${lvl}" data-level="${lvl}" style="width: ${widthPct}%;" title="${levelSymbol(lvl)} ${lvl}: ${count} turn(s)"></div>`;
      }).join("");
    }

    legendEl.innerHTML = LEVEL_ORDER.map((lvl) => {
      const count = Number(byRisk[lvl] || 0);
      return `
        <button class="legend-chip" type="button" data-level="${lvl}">
          <span class="legend-swatch pattern-${lvl}" aria-hidden="true"></span>
          <span>${levelSymbol(lvl)} ${lvl.charAt(0).toUpperCase() + lvl.slice(1)}: <strong>${count}</strong></span>
        </button>
      `;
    }).join("");

    const bindTierClick = (el) => {
      el.addEventListener("click", () => {
        const lvl = el.getAttribute("data-level");
        state.filters.riskLevel = state.filters.riskLevel === lvl ? "" : lvl;
        $("filter-risk-level").value = state.filters.riskLevel;
        state.page = 0;
        switchTab("turns");
        loadTurns();
        syncFilterButtonVisibility();
      });
    };
    barEl.querySelectorAll(".dist-segment").forEach(bindTierClick);
    legendEl.querySelectorAll(".legend-chip").forEach(bindTierClick);
  }

  function renderTurnRiskCell(turn) {
    if (turn.analysisStatus === "completed" && turn.riskScore !== null && turn.riskScore !== undefined) {
      const lvl = turn.riskLevel || scoreToLevel(turn.riskScore);
      return `<span class="risk-pill level-${lvl}">${escapeHtml(formatLevelPill(lvl, String(Math.round(turn.riskScore))))}</span>`;
    }
    if (turn.analysisStatus === "processing") {
      return `<span class="risk-pill level-low">● Scoring…</span>`;
    }
    if (turn.analysisStatus === "failed") {
      return `<span class="risk-pill level-critical" title="${escapeHtml(turn.analysisError || "Analysis failed")}">✕ Failed</span>`;
    }
    return `<span class="risk-pill level-unscored">— Pending</span>`;
  }

  function categoryShortName(key) {
    const found = CATEGORIES.find((c) => c.key === key);
    return found ? found.shortLabel : key;
  }

  function renderTurnsTable(turnList) {
    state.totalTurns = Number(turnList.total || 0);
    const items = Array.isArray(turnList.items) ? turnList.items : [];
    const tbody = $("turns-tbody");

    $("turns-count-meta").textContent = `Showing ${items.length} of ${state.totalTurns} turn${state.totalTurns === 1 ? "" : "s"}`;

    if (items.length === 0) {
      const hasFilters = Boolean(
        state.filters.search || state.filters.riskLevel || state.filters.category || state.filters.status
      );
      tbody.innerHTML = `
        <tr>
          <td colspan="6" class="empty-cell">
            ${
              hasFilters
                ? "No conversation turns match the active filters."
                : "No conversation turns captured yet. Send a ChatGPT prompt and run your scheduled sync (<code>Start-ScheduledTask -TaskName \"AIRiskAssessmentLogSync\"</code>) to populate the dashboard."
            }
          </td>
        </tr>
      `;
    } else {
      tbody.innerHTML = items
        .map((turn) => {
          const files = Array.isArray(turn.files) ? turn.files : [];
          const promptFileCount = files.filter((f) => f.direction === "prompt").length;
          const respFileCount = files.filter((f) => f.direction === "response").length;

          const fileChips = [];
          if (promptFileCount > 0) {
            fileChips.push(`<span class="mini-chip">↑ ${promptFileCount} uploaded</span>`);
          }
          if (respFileCount > 0) {
            fileChips.push(`<span class="mini-chip">↓ ${respFileCount} generated</span>`);
          }

          const cats = Array.isArray(turn.riskCategories) ? turn.riskCategories : [];
          const catTags =
            cats.length > 0
              ? cats.map((c) => `<span class="cat-tag">${escapeHtml(categoryShortName(c))}</span>`).join(" ")
              : `<span class="muted small">—</span>`;

          const promptPreview = turn.promptText
            ? escapeHtml(turn.promptText)
            : `<span class="muted">(file-only or standalone response)</span>`;
          const respPreview = turn.responseText
            ? escapeHtml(turn.responseText)
            : "Awaiting paired response…";

          return `
            <tr class="clickable-row" data-turn-id="${turn.id}">
              <td>${renderTurnRiskCell(turn)}</td>
              <td>
                <div class="cell-primary">
                  <button class="user-link-btn" type="button" data-scope-user="${escapeHtml(turn.username)}" title="View risk profile for ${escapeHtml(turn.username)}">
                    ${escapeHtml(turn.username)}
                  </button>
                </div>
                <div class="cell-sub">${escapeHtml(turn.hostname)}</div>
              </td>
              <td>
                <div class="cell-primary">${escapeHtml(turn.platform)}</div>
                <div class="cell-sub">${escapeHtml(turn.model || "auto")}</div>
              </td>
              <td>
                <div class="snippet-prompt">${promptPreview}</div>
                <div class="snippet-response">${respPreview}</div>
                ${fileChips.length > 0 ? `<div class="chip-row">${fileChips.join("")}</div>` : ""}
              </td>
              <td><div class="chip-row" style="margin-top: 0;">${catTags}</div></td>
              <td>
                <div class="cell-primary">${escapeHtml(formatTimestamp(turn.promptTimestamp || turn.createdAt))}</div>
                <div class="cell-sub">Turn #${turn.id}</div>
              </td>
            </tr>
          `;
        })
        .join("");

      tbody.querySelectorAll(".user-link-btn").forEach((btn) => {
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          const uname = btn.getAttribute("data-scope-user");
          if (uname) setUserScope(uname, true);
        });
      });

      tbody.querySelectorAll("tr.clickable-row").forEach((row) => {
        row.addEventListener("click", () => {
          const turnId = Number(row.getAttribute("data-turn-id"));
          if (turnId) openTurnDrawer(turnId);
        });
      });
    }

    const totalPages = Math.max(1, Math.ceil(state.totalTurns / PAGE_SIZE));
    $("pagination-info").textContent = `Page ${state.page + 1} of ${totalPages}`;
    $("btn-prev-page").disabled = state.page <= 0;
    $("btn-next-page").disabled = (state.page + 1) * PAGE_SIZE >= state.totalTurns;
  }

  function setUserScope(username, switchToTurns = true) {
    state.selectedUser = username || "";
    $("scope-user-select").value = state.selectedUser;
    state.page = 0;

    const banner = $("user-scope-banner");
    if (state.selectedUser) {
      const userObj = state.users.find(
        (u) => u.username.toLowerCase() === state.selectedUser.toLowerCase()
      );
      const hostsText =
        userObj && userObj.hostnames?.length > 0
          ? `Machines: ${userObj.hostnames.join(", ")}`
          : "Scoped to user";
      $("scope-banner-title").textContent = `User Scope: ${state.selectedUser}`;
      $("scope-banner-sub").textContent = `${hostsText} — Overall Gauge, Categories, KPIs, and Turns are filtered to this employee.`;
      banner.classList.remove("hidden");
    } else {
      banner.classList.add("hidden");
    }

    if (switchToTurns && state.activeTab === "users") {
      switchTab("turns");
    } else {
      refreshAll();
    }
  }

  function renderUserControlsAndBreakdown(users) {
    state.users = Array.isArray(users) ? users : [];

    // 1. Update topbar scope selector
    const select = $("scope-user-select");
    const prevValue = state.selectedUser;
    const optionsHtml = [
      `<option value="">All Users (Organization · ${state.users.length})</option>`,
      ...state.users.map((u) => {
        const peakText =
          u.maxRiskScore !== null && u.maxRiskScore !== undefined
            ? `Peak ${Math.round(u.maxRiskScore)} · ${u.riskLevel.toUpperCase()}`
            : "Unscored";
        return `<option value="${escapeHtml(u.username)}">${escapeHtml(u.username)} (${escapeHtml(peakText)})</option>`;
      })
    ].join("");
    select.innerHTML = optionsHtml;
    select.value = prevValue;

    // 2. Render Highest-Risk Users spotlight in Organization View
    const spotlightSection = $("users-spotlight-section");
    const spotlightGrid = $("users-spotlight-grid");
    if (state.selectedUser || state.users.length === 0) {
      spotlightSection.classList.add("hidden");
    } else {
      spotlightSection.classList.remove("hidden");
      const topUsers = state.users.slice(0, 4);
      spotlightGrid.innerHTML = topUsers
        .map((u) => {
          const lvl = u.riskLevel || "unscored";
          const peakLabel =
            u.maxRiskScore !== null && u.maxRiskScore !== undefined
              ? formatLevelPill(lvl, `Peak ${Math.round(u.maxRiskScore)}`)
              : formatLevelPill("unscored");
          const avgLabel =
            u.averageRiskScore !== null && u.averageRiskScore !== undefined
              ? Math.round(u.averageRiskScore)
              : "--";
          const catTags =
            u.topCategories?.length > 0
              ? u.topCategories
                  .slice(0, 3)
                  .map((c) => `<span class="cat-tag">${escapeHtml(categoryShortName(c))}</span>`)
                  .join(" ")
              : `<span class="muted small">No flagged categories</span>`;

          return `
            <article class="user-spot-card" data-username="${escapeHtml(u.username)}" tabindex="0" role="button">
              <div class="user-spot-head">
                <div>
                  <div class="user-spot-name">${escapeHtml(u.username)}</div>
                  <div class="user-spot-host">${escapeHtml((u.hostnames || []).join(", ") || "—")}</div>
                </div>
                <span class="risk-pill level-${lvl}">${escapeHtml(peakLabel)}</span>
              </div>
              <div class="user-spot-meta">
                <span>Avg: <strong>${avgLabel}</strong> · Turns: <strong>${u.totalTurns}</strong></span>
                <span><strong class="${u.criticalCount + u.highCount > 0 ? "text-danger" : ""}">${u.criticalCount}C / ${u.highCount}H</strong></span>
              </div>
              <div class="chip-row" style="margin-top: 0;">${catTags}</div>
            </article>
          `;
        })
        .join("");

      spotlightGrid.querySelectorAll(".user-spot-card").forEach((card) => {
        const pick = () => setUserScope(card.getAttribute("data-username"), true);
        card.addEventListener("click", pick);
        card.addEventListener("keydown", (e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            pick();
          }
        });
      });
    }

    // 3. Render full Users & Risk table
    const tbody = $("users-tbody");
    if (state.users.length === 0) {
      tbody.innerHTML = `<tr><td colspan="8" class="empty-cell">No users recorded yet.</td></tr>`;
      return;
    }

    tbody.innerHTML = state.users
      .map((u) => {
        const lvl = u.riskLevel || "unscored";
        const peakLabel =
          u.maxRiskScore !== null && u.maxRiskScore !== undefined
            ? formatLevelPill(lvl, String(Math.round(u.maxRiskScore)))
            : formatLevelPill("unscored");
        const avgLabel =
          u.averageRiskScore !== null && u.averageRiskScore !== undefined
            ? `${Math.round(u.averageRiskScore)} / 100`
            : "—";
        const catTags =
          u.topCategories?.length > 0
            ? u.topCategories.map((c) => `<span class="cat-tag">${escapeHtml(categoryShortName(c))}</span>`).join(" ")
            : `<span class="muted small">—</span>`;

        return `
          <tr class="clickable-row" data-username="${escapeHtml(u.username)}">
            <td><span class="risk-pill level-${lvl}">${escapeHtml(peakLabel)}</span></td>
            <td>
              <div class="cell-primary">${escapeHtml(u.username)}${u.userDomain ? ` <span class="muted small">(${escapeHtml(u.userDomain)})</span>` : ""}</div>
              <div class="cell-sub">${escapeHtml((u.hostnames || []).join(", ") || "—")}</div>
            </td>
            <td class="cell-primary">${avgLabel}</td>
            <td>
              <span class="${u.criticalCount > 0 ? "text-danger" : "muted"}"><strong>${u.criticalCount}</strong> Crit</span> ·
              <span><strong>${u.highCount}</strong> High</span> ·
              <span class="muted">${u.mediumCount} Med</span>
            </td>
            <td><div class="chip-row" style="margin-top: 0;">${catTags}</div></td>
            <td>
              <div class="cell-primary">${u.totalTurns} turn${u.totalTurns === 1 ? "" : "s"}</div>
              <div class="cell-sub">${u.fileCount} file${u.fileCount === 1 ? "" : "s"}</div>
            </td>
            <td>${escapeHtml(formatTimestamp(u.lastActiveAt))}</td>
            <td>
              <button class="btn btn-secondary btn-sm btn-inspect-user" type="button" data-username="${escapeHtml(u.username)}">
                Inspect →
              </button>
            </td>
          </tr>
        `;
      })
      .join("");

    tbody.querySelectorAll("tr.clickable-row").forEach((row) => {
      row.addEventListener("click", () => {
        setUserScope(row.getAttribute("data-username"), true);
      });
    });
  }

  function renderBatchesTable(batches) {
    const tbody = $("batches-tbody");
    if (!Array.isArray(batches) || batches.length === 0) {
      tbody.innerHTML = `<tr><td colspan="8" class="empty-cell">No 6am/6pm sync batches received yet.</td></tr>`;
      return;
    }

    tbody.innerHTML = batches
      .map(
        (b) => {
          const encLabel = b.decryptedEntries > 0 ? ` (${b.decryptedEntries} enc)` : "";
          const ingestLabel =
            b.ingestDurationMs !== null && b.ingestDurationMs !== undefined
              ? `${Number(b.ingestDurationMs).toFixed(1)} ms`
              : "—";
          return `
            <tr>
              <td class="cell-primary">#${b.id}</td>
              <td>${escapeHtml(b.username)}${b.userDomain ? ` <span class="muted small">(${escapeHtml(b.userDomain)})</span>` : ""}</td>
              <td>${escapeHtml(b.hostname)}</td>
              <td>${b.entryCount}<span class="muted small">${escapeHtml(encLabel)}</span></td>
              <td>${b.turnsCreated}</td>
              <td>${b.turnsUpdated}</td>
              <td>${escapeHtml(ingestLabel)}</td>
              <td>${escapeHtml(formatTimestamp(b.receivedAt))}</td>
            </tr>
          `;
        }
      )
      .join("");
  }

  // Turn Inspector Drawer
  async function openTurnDrawer(turnId) {
    state.selectedTurnId = turnId;
    $("drawer-backdrop").classList.remove("hidden");
    $("turn-drawer").classList.remove("hidden");
    $("turn-drawer").setAttribute("aria-hidden", "false");
    $("drawer-title").textContent = `Turn #${turnId}`;
    $("drawer-subtitle").textContent = "Loading turn details…";
    $("drawer-body").innerHTML = `<p class="muted">Loading paired conversation, files, and risk breakdown…</p>`;

    try {
      const turn = await apiJson(`/api/turns/${turnId}?include_file_content=true`);
      renderTurnDrawer(turn);
    } catch (err) {
      $("drawer-body").innerHTML = `<div class="error-callout">Failed to load turn: ${escapeHtml(err.message)}</div>`;
    }
  }

  function closeTurnDrawer() {
    state.selectedTurnId = null;
    $("drawer-backdrop").classList.add("hidden");
    $("turn-drawer").classList.add("hidden");
    $("turn-drawer").setAttribute("aria-hidden", "true");
  }

  async function openDeployModal() {
    $("deploy-backdrop").classList.remove("hidden");
    $("deploy-modal").classList.remove("hidden");
    $("deploy-install-cmd").textContent = "Loading server LAN info…";
    try {
      const info = await apiJson("/api/client/deploy-info");
      $("deploy-install-cmd").textContent = info.installCommand;
      $("btn-download-client-zip").href = info.packageZipUrl;
      $("deploy-key-meta").textContent = `Server: ${info.serverBaseUrl} · RSA Public Key ID: ${info.encryptionKeyId}`;
    } catch (err) {
      $("deploy-install-cmd").textContent = `Error: ${err.message}`;
    }
  }

  function closeDeployModal() {
    $("deploy-backdrop").classList.add("hidden");
    $("deploy-modal").classList.add("hidden");
  }

  function renderTurnDrawer(turn) {
    $("drawer-title").textContent = `Turn #${turn.id}`;
    $("drawer-subtitle").textContent = `${turn.username}@${turn.hostname} · ${turn.platform} (${turn.model || "auto"}) · Batch #${turn.batchId}`;

    const pill = $("drawer-risk-pill");
    if (turn.analysisStatus === "completed" && turn.riskScore !== null && turn.riskScore !== undefined) {
      const lvl = turn.riskLevel || scoreToLevel(turn.riskScore);
      pill.className = `risk-pill level-${lvl}`;
      pill.textContent = formatLevelPill(lvl, `${Math.round(turn.riskScore)}/100`);
    } else if (turn.analysisStatus === "failed") {
      pill.className = "risk-pill level-critical";
      pill.textContent = "✕ Analysis Failed";
    } else {
      pill.className = "risk-pill level-unscored";
      pill.textContent = `— ${turn.analysisStatus || "Pending"}`;
    }

    const catScores = turn.categoryScores || {};
    const catHtml = CATEGORIES.map((cat) => {
      const info = catScores[cat.key];
      const score = info ? Number(info.score || 0) : null;
      const lvl = info ? info.level || scoreToLevel(score) : "unscored";
      const color = LEVEL_COLORS[lvl];
      const findings = Array.isArray(info?.findings) ? info.findings : [];

      return `
        <div class="drawer-cat-item">
          <div class="drawer-cat-head">
            <strong>${escapeHtml(cat.label)}</strong>
            <span class="risk-pill level-${lvl}">${escapeHtml(score === null ? formatLevelPill("unscored") : formatLevelPill(lvl, String(Math.round(score))))}</span>
          </div>
          <div class="progress-track">
            <div class="progress-fill" style="width: ${score === null ? 0 : Math.min(100, score)}%; background-color: ${color};"></div>
          </div>
          ${
            findings.length > 0
              ? `<ul class="drawer-findings">${findings.map((f) => `<li>${escapeHtml(f)}</li>`).join("")}</ul>`
              : `<p class="muted small" style="margin: 6px 0 0;">No issues flagged in this category.</p>`
          }
        </div>
      `;
    }).join("");

    const files = Array.isArray(turn.files) ? turn.files : [];
    const filesHtml =
      files.length === 0
        ? `<p class="muted small" style="margin: 0;">No files uploaded or generated in this turn.</p>`
        : files
            .map((f) => {
              const dirClass = f.direction === "response" ? "file-dir-response" : "file-dir-prompt";
              const dirLabel = f.direction === "response" ? "Response File" : "Prompt Upload";
              const canDownload = !["omitted_too_large", "unavailable", "read_error"].includes(f.encoding);
              const downloadLink = canDownload
                ? `<a class="btn btn-secondary btn-sm" href="${API_BASE}/api/turns/${turn.id}/files/${f.id}/download" download>Download</a>`
                : `<span class="muted small">(${escapeHtml(f.encoding)})</span>`;

              const inlinePreview =
                f.encoding === "utf-8" && f.content
                  ? `
                    <details class="file-preview-details">
                      <summary>Preview text content (${f.content.length} chars)</summary>
                      <pre class="message-pre" style="margin-top: 8px;">${escapeHtml(f.content)}</pre>
                    </details>
                  `
                  : "";

              return `
                <div class="file-card">
                  <div class="file-head">
                    <div>
                      <span class="risk-pill ${dirClass}" style="margin-right: 6px;">${dirLabel}</span>
                      <strong>${escapeHtml(f.filename)}</strong>
                      <span class="muted small"> · ${escapeHtml(f.mimeType)} · ${formatBytes(f.sizeBytes)}</span>
                    </div>
                    ${downloadLink}
                  </div>
                  ${inlinePreview}
                </div>
              `;
            })
            .join("");

    const perfParts = [];
    if (turn.analysisDurationMs !== null && turn.analysisDurationMs !== undefined) {
      perfParts.push(`${(Number(turn.analysisDurationMs) / 1000).toFixed(2)}s`);
    }
    if (turn.promptTokens !== null && turn.promptTokens !== undefined) {
      perfParts.push(`${turn.promptTokens} prompt / ${turn.evalTokens ?? 0} output tokens`);
    }
    if (turn.tokensPerSec !== null && turn.tokensPerSec !== undefined) {
      perfParts.push(`${Number(turn.tokensPerSec).toFixed(1)} tok/s`);
    }
    const perfSuffix = perfParts.length > 0 ? ` · ${perfParts.join(" · ")}` : "";

    const analysisSection =
      turn.analysisStatus === "failed"
        ? `<div class="error-callout">${escapeHtml(turn.analysisError || "LLM risk evaluation failed.")}</div>`
        : `<p class="reasoning-text">${escapeHtml(
            turn.riskReasoning || "This turn has not been evaluated by the local LLM yet. Click 'Re-analyze Now' to score it."
          )}</p>
          ${
            turn.analysisModel
              ? `<p class="muted small" style="margin: 8px 0 0;">Evaluated by <strong>${escapeHtml(turn.analysisModel)}</strong> at ${escapeHtml(formatTimestamp(turn.analyzedAt))}${escapeHtml(perfSuffix)}</p>`
              : ""
          }`;

    $("drawer-body").innerHTML = `
      <section class="drawer-section">
        <h3>AI Risk Summary</h3>
        ${analysisSection}
      </section>

      <section class="drawer-section">
        <h3>Category Risk Breakdown</h3>
        <div class="drawer-cat-list">${catHtml}</div>
      </section>

      <section class="drawer-section">
        <h3>Attached Files (${files.length})</h3>
        ${filesHtml}
      </section>

      <section class="drawer-section">
        <h3>Paired Conversation</h3>
        <div class="message-box">
          <div class="message-meta">
            <strong>User Prompt (${escapeHtml(turn.promptSource || "n/a")})</strong>
            <span>${escapeHtml(formatTimestamp(turn.promptTimestamp))}</span>
          </div>
          <pre class="message-pre">${escapeHtml(turn.promptText || "(no prompt text)")}</pre>
        </div>
        <div class="message-box">
          <div class="message-meta">
            <strong>Assistant Response (${escapeHtml(turn.responseSource || "n/a")})</strong>
            <span>${escapeHtml(formatTimestamp(turn.responseTimestamp))}</span>
          </div>
          <pre class="message-pre">${escapeHtml(turn.responseText || "(no response captured yet)")}</pre>
        </div>
      </section>
    `;
  }

  // Data loading
  async function loadStatsAndStatus() {
    try {
      const statsQuery = state.selectedUser
        ? `/api/stats?username=${encodeURIComponent(state.selectedUser)}`
        : "/api/stats";
      const [stats, llmStatus, users] = await Promise.all([
        apiJson(statsQuery),
        apiJson("/api/llm/status"),
        apiJson("/api/users")
      ]);
      renderLlmStatus(llmStatus);
      renderUserControlsAndBreakdown(users);
      renderOverallGauge(stats);
      renderCategoryCards(stats);
      renderKpisAndDistribution(stats);
    } catch (err) {
      showToast(`Backend connection error: ${err.message}`, true);
    }
  }

  async function loadTurns() {
    const params = new URLSearchParams();
    params.set("include_file_content", "false");
    params.set("limit", String(PAGE_SIZE));
    params.set("offset", String(state.page * PAGE_SIZE));

    if (state.selectedUser) params.set("username", state.selectedUser);
    if (state.filters.search) params.set("search", state.filters.search);
    if (state.filters.riskLevel) params.set("risk_level", state.filters.riskLevel);
    if (state.filters.category) params.set("category", state.filters.category);
    if (state.filters.status) params.set("analysis_status", state.filters.status);

    try {
      const data = await apiJson(`/api/turns?${params.toString()}`);
      renderTurnsTable(data);
    } catch (err) {
      $("turns-tbody").innerHTML = `<tr><td colspan="6" class="empty-cell">Error loading turns: ${escapeHtml(err.message)}</td></tr>`;
    }
  }

  async function loadBatches() {
    try {
      const batches = await apiJson("/api/batches?limit=100");
      renderBatchesTable(batches);
    } catch (err) {
      $("batches-tbody").innerHTML = `<tr><td colspan="7" class="empty-cell">Error loading batches: ${escapeHtml(err.message)}</td></tr>`;
    }
  }

  async function refreshAll() {
    syncFilterButtonVisibility();
    await loadStatsAndStatus();
    if (state.activeTab === "turns") {
      await loadTurns();
    } else if (state.activeTab === "batches") {
      await loadBatches();
    }
  }

  function syncFilterButtonVisibility() {
    const hasFilters = Boolean(
      state.filters.search || state.filters.riskLevel || state.filters.category || state.filters.status
    );
    $("btn-clear-filters").classList.toggle("hidden", !hasFilters);
  }

  function switchTab(tabName) {
    state.activeTab = tabName;
    const isTurns = tabName === "turns";
    const isUsers = tabName === "users";
    const isBatches = tabName === "batches";

    $("tab-btn-turns").classList.toggle("active", isTurns);
    $("tab-btn-turns").setAttribute("aria-selected", String(isTurns));
    $("tab-btn-users").classList.toggle("active", isUsers);
    $("tab-btn-users").setAttribute("aria-selected", String(isUsers));
    $("tab-btn-batches").classList.toggle("active", isBatches);
    $("tab-btn-batches").setAttribute("aria-selected", String(isBatches));

    $("panel-turns").classList.toggle("hidden", !isTurns);
    $("panel-users").classList.toggle("hidden", !isUsers);
    $("panel-batches").classList.toggle("hidden", !isBatches);

    if (isTurns) {
      loadTurns();
    } else if (isUsers) {
      $("turns-count-meta").textContent = `${state.users.length} monitored user${state.users.length === 1 ? "" : "s"}`;
      loadStatsAndStatus();
    } else {
      $("turns-count-meta").textContent = "Recent 6am / 6pm sync batches";
      loadBatches();
    }
  }

  function setupAutoRefresh() {
    if (state.refreshTimer) {
      clearInterval(state.refreshTimer);
      state.refreshTimer = null;
    }
    if ($("toggle-autorefresh").checked) {
      state.refreshTimer = setInterval(() => {
        refreshAll();
      }, 10000);
    }
  }

  // Event bindings
  function initEvents() {
    $("btn-refresh").addEventListener("click", () => refreshAll());
    $("toggle-autorefresh").addEventListener("change", () => setupAutoRefresh());
    $("btn-deploy-client").addEventListener("click", () => openDeployModal());
    $("btn-close-deploy").addEventListener("click", () => closeDeployModal());
    $("deploy-backdrop").addEventListener("click", () => closeDeployModal());
    $("btn-copy-deploy-cmd").addEventListener("click", async () => {
      const cmd = $("deploy-install-cmd").textContent || "";
      try {
        await navigator.clipboard.writeText(cmd);
        showToast("Copied client install command to clipboard.");
      } catch {
        showToast("Copy failed — select and copy the command manually.", true);
      }
    });

    $("btn-analyze-pending").addEventListener("click", async () => {
      const btn = $("btn-analyze-pending");
      btn.disabled = true;
      try {
        const res = await apiJson("/api/analyze/pending?include_failed=true", { method: "POST" });
        if (res.queuedCount > 0) {
          showToast(`Queued ${res.queuedCount} turn(s) for local Ollama risk analysis.`);
        } else {
          showToast("All conversation turns are already evaluated.");
        }
        await refreshAll();
      } catch (err) {
        showToast(`Failed to queue analysis: ${err.message}`, true);
      } finally {
        btn.disabled = false;
      }
    });

    $("scope-user-select").addEventListener("change", (e) => {
      setUserScope(e.target.value, false);
    });
    $("btn-reset-user-scope").addEventListener("click", () => {
      setUserScope("", false);
    });
    $("btn-view-all-users").addEventListener("click", () => switchTab("users"));

    $("tab-btn-turns").addEventListener("click", () => switchTab("turns"));
    $("tab-btn-users").addEventListener("click", () => switchTab("users"));
    $("tab-btn-batches").addEventListener("click", () => switchTab("batches"));

    $("filter-search").addEventListener("input", (e) => {
      clearTimeout(state.searchDebounce);
      state.searchDebounce = setTimeout(() => {
        state.filters.search = e.target.value.trim();
        state.page = 0;
        syncFilterButtonVisibility();
        loadTurns();
      }, 220);
    });

    $("filter-risk-level").addEventListener("change", (e) => {
      state.filters.riskLevel = e.target.value;
      state.page = 0;
      syncFilterButtonVisibility();
      loadTurns();
    });

    $("filter-category").addEventListener("change", (e) => {
      state.filters.category = e.target.value;
      state.page = 0;
      refreshAll();
    });

    $("filter-status").addEventListener("change", (e) => {
      state.filters.status = e.target.value;
      state.page = 0;
      syncFilterButtonVisibility();
      loadTurns();
    });

    $("btn-clear-filters").addEventListener("click", () => {
      state.filters = { search: "", riskLevel: "", category: "", status: "" };
      $("filter-search").value = "";
      $("filter-risk-level").value = "";
      $("filter-category").value = "";
      $("filter-status").value = "";
      state.page = 0;
      refreshAll();
    });

    $("btn-prev-page").addEventListener("click", () => {
      if (state.page > 0) {
        state.page -= 1;
        loadTurns();
      }
    });

    $("btn-next-page").addEventListener("click", () => {
      if ((state.page + 1) * PAGE_SIZE < state.totalTurns) {
        state.page += 1;
        loadTurns();
      }
    });

    $("btn-close-drawer").addEventListener("click", closeTurnDrawer);
    $("drawer-backdrop").addEventListener("click", closeTurnDrawer);
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        if (state.selectedTurnId !== null) closeTurnDrawer();
        if (!$("deploy-modal").classList.contains("hidden")) closeDeployModal();
      }
    });

    $("btn-reanalyze-turn").addEventListener("click", async () => {
      if (!state.selectedTurnId) return;
      const btn = $("btn-reanalyze-turn");
      const prevText = btn.textContent;
      btn.disabled = true;
      btn.textContent = "Scoring…";
      try {
        const updated = await apiJson(`/api/turns/${state.selectedTurnId}/analyze?sync=true`, {
          method: "POST"
        });
        renderTurnDrawer(updated);
        await refreshAll();
        if (updated.analysisStatus === "completed") {
          showToast(`Turn #${updated.id} scored: ${Math.round(updated.riskScore)} (${updated.riskLevel}).`);
        } else {
          showToast(`Turn #${updated.id} analysis failed — check Ollama status.`, true);
        }
      } catch (err) {
        showToast(`Re-analysis error: ${err.message}`, true);
      } finally {
        btn.disabled = false;
        btn.textContent = prevText;
      }
    });
  }

  initEvents();
  setupAutoRefresh();
  refreshAll();
})();
