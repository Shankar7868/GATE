(() => {
  "use strict";

  // ==================== STORAGE KEYS ====================
  const STORE = {
    theme: "gatecs_theme",
    invert: "gatecs_img_invert",
    session: "gatecs_active_session",
    history: "gatecs_history",
    bookmarks: "gatecs_bookmarks",
    wrongBank: "gatecs_wrong_bank",
    customKeys: "gatecs_custom_keys",
    candidate: "gatecs_candidate",
  };

  // ==================== DATA & STATE ====================
  const RAW = window.GATE_DATA || { papers: [], archivePapers: [], questions: [] };
  const loadJSON = (k, fallback) => {
    try {
      const v = localStorage.getItem(k);
      return v ? JSON.parse(v) : fallback;
    } catch {
      return fallback;
    }
  };
  const saveJSON = (k, v) => {
    try { localStorage.setItem(k, JSON.stringify(v)); } catch {}
  };

  let customKeys = loadJSON(STORE.customKeys, {});
  let bookmarks = new Set(loadJSON(STORE.bookmarks, []));
  let wrongBank = new Set(loadJSON(STORE.wrongBank, []));
  let history = loadJSON(STORE.history, []);
  let selectedPapers = new Set(RAW.papers.map((p) => p.id));

  let activeSession = null; // current exam state
  let lastResult = null;    // currently viewed result object
  let timerHandle = null;
  let lastTickTs = 0;
  let zoomPct = 0;          // 0 = Fit, else percentage width (e.g. 100, 125, 150)

  const qById = new Map();
  RAW.questions.forEach((q) => qById.set(q.id, q));

  const getEffectiveKey = (q) => {
    if (customKeys[q.id]) {
      const ck = customKeys[q.id];
      return {
        type: (ck.type || q.type || "MCQ").toUpperCase(),
        answer: ck.answer,
        ranges: ck.ranges || (ck.type === "NAT" && typeof ck.answer === "string" ? parseRangeStr(ck.answer) : null),
        custom: true,
      };
    }
    if (q.hasKey) {
      return {
        type: q.type,
        answer: q.answer,
        ranges: q.ranges || null,
        custom: false,
      };
    }
    return null;
  };

  function parseRangeStr(raw) {
    const s = String(raw || "").trim();
    const parts = s.split(/\s+OR\s+/i);
    const out = [];
    for (const p of parts) {
      const m = p.match(/(-?\d+(?:\.\d+)?)\s*(?:to|:)\s*(-?\d+(?:\.\d+)?)/i);
      if (m) {
        const a = parseFloat(m[1]), b = parseFloat(m[2]);
        out.push([Math.min(a, b), Math.max(a, b)]);
      } else {
        const m2 = p.match(/(-?\d+(?:\.\d+)?)/);
        if (m2) {
          const v = parseFloat(m2[1]);
          out.push([v, v]);
        }
      }
    }
    return out.length ? out : null;
  }

  // ==================== SEEDED PRNG & SHUFFLE ====================
  function hashSeed(str) {
    let h = 1779033703 ^ str.length;
    for (let i = 0; i < str.length; i++) {
      h = Math.imul(h ^ str.charCodeAt(i), 3432918353);
      h = (h << 13) | (h >>> 19);
    }
    return () => {
      h = Math.imul(h ^ (h >>> 16), 2246822507);
      h = Math.imul(h ^ (h >>> 13), 3266489909);
      return ((h ^= h >>> 16) >>> 0) / 4294967296;
    };
  }

  function cryptoRandInt(max) {
    if (window.crypto && window.crypto.getRandomValues) {
      const buf = new Uint32Array(1);
      window.crypto.getRandomValues(buf);
      return buf[0] % max;
    }
    return Math.floor(Math.random() * max);
  }

  function randomSeedCode(len = 6) {
    const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let s = "";
    for (let i = 0; i < len; i++) s += chars[cryptoRandInt(chars.length)];
    return s;
  }

  function generateSessionCode() {
    return `G-${randomSeedCode(4)}-${randomSeedCode(4)}`;
  }

  function shuffleArray(arr, seedStr) {
    const out = arr.slice();
    const rng = seedStr ? hashSeed(seedStr) : Math.random;
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  }

  // ==================== HELPERS ====================
  const $ = (id) => document.getElementById(id);
  const fmtTime = (sec) => {
    const s = Math.max(0, Math.floor(sec));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    const p = (n) => String(n).padStart(2, "0");
    return h > 0 ? `${p(h)}:${p(m)}:${p(r)}` : `${p(m)}:${p(r)}`;
  };
  const fmtTimeFull = (sec) => {
    const s = Math.max(0, Math.floor(sec));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    const p = (n) => String(n).padStart(2, "0");
    return `${p(h)}:${p(m)}:${p(r)}`;
  };

  let toastTimer = null;
  function toast(msg) {
    const el = $("toast");
    el.textContent = msg;
    el.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add("hidden"), 2500);
  }

  function setTheme(theme) {
    document.documentElement.setAttribute("data-theme", theme);
    saveJSON(STORE.theme, theme);
  }
  function toggleTheme() {
    const cur = document.documentElement.getAttribute("data-theme") || "light";
    setTheme(cur === "dark" ? "light" : "dark");
  }
  function applyInvert(on) {
    document.body.classList.toggle("img-invert", !!on);
    saveJSON(STORE.invert, !!on);
  }

  function showView(name) {
    const isHome = name === "home";
    const isExam = name === "exam";
    const isRes = name === "results";
    $("appHeader").classList.toggle("hidden", isExam);
    $("viewHome").classList.toggle("hidden", !isHome);
    $("viewExam").classList.toggle("hidden", !isExam);
    $("viewResults").classList.toggle("hidden", !isRes);
    $("resumeBanner").classList.toggle("hidden", !isHome || !activeSession);
    if (!isExam) {
      $("calcModal").classList.add("hidden");
      stopTimer();
    }
    window.scrollTo({ top: 0 });
  }

  function switchHomeTab(tab) {
    document.querySelectorAll(".nav-pill").forEach((b) => {
      b.classList.toggle("active", b.dataset.tab === tab);
    });
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
    const map = { builder: "tabBuilder", papers: "tabPapers", history: "tabHistory", archive: "tabArchive" };
    if (map[tab]) $(map[tab]).classList.add("active");
    if (tab === "history") renderHistory();
  }

  // ==================== GRADING ====================
  function gradeQuestion(q, rawResp, manualOverride) {
    const key = getEffectiveKey(q);
    const hasResp = rawResp !== undefined && rawResp !== null && String(rawResp).trim() !== "";
    if (key && key.answer === "MTA") {
      return { status: "correct", award: q.marks, max: q.marks, official: "MTA", isKeyed: true, mta: true };
    }
    if (!key) {
      if (!hasResp) return { status: "skipped", award: 0, max: 0, official: null, isKeyed: false };
      if (manualOverride === "correct") return { status: "correct", award: q.marks, max: q.marks, official: "Self-graded", isKeyed: true };
      if (manualOverride === "wrong") {
        const neg = q.type === "MCQ" ? -(q.marks / 3) : 0;
        return { status: "wrong", award: neg, max: q.marks, official: "Self-graded", isKeyed: true };
      }
      return { status: "ungraded", award: 0, max: 0, official: null, isKeyed: false };
    }
    if (!hasResp) {
      return { status: "skipped", award: 0, max: q.marks, official: key.answer, isKeyed: true };
    }

    const rtype = (key.type || q.type || "MCQ").toUpperCase();
    const resp = String(rawResp).trim();
    if (rtype === "MCQ") {
      const ok = resp.toUpperCase() === String(key.answer).trim().toUpperCase();
      return {
        status: ok ? "correct" : "wrong",
        award: ok ? q.marks : -(q.marks / 3),
        max: q.marks,
        official: key.answer,
        isKeyed: true,
      };
    }
    if (rtype === "MSQ") {
      const norm = (s) => s.toUpperCase().replace(/[^A-D]/g, "").split("").filter((v, i, a) => a.indexOf(v) === i).sort().join("");
      const ok = norm(resp) === norm(String(key.answer));
      return { status: ok ? "correct" : "wrong", award: ok ? q.marks : 0, max: q.marks, official: norm(String(key.answer)), isKeyed: true };
    }
    if (rtype === "NAT") {
      const val = parseFloat(resp);
      let ok = false;
      const ranges = key.ranges || parseRangeStr(key.answer);
      if (!Number.isNaN(val) && ranges) {
        ok = ranges.some(([lo, hi]) => val >= lo - 1e-6 && val <= hi + 1e-6);
      }
      return { status: ok ? "correct" : "wrong", award: ok ? q.marks : 0, max: q.marks, official: key.answer, isKeyed: true };
    }
    return { status: "ungraded", award: 0, max: 0, official: key.answer, isKeyed: false };
  }

  // ==================== HOME RENDERING ====================
  function updateStats() {
    const total = RAW.questions.length;
    const keyed = RAW.questions.filter((q) => !!getEffectiveKey(q)).length;
    $("statTotalQs").textContent = total.toLocaleString();
    $("statTotalPapers").textContent = RAW.papers.length;
    $("statKeyedQs").textContent = keyed.toLocaleString();
    $("statAttempts").textContent = history.length;
    $("bmCount").textContent = bookmarks.size;
    $("wrongCount").textContent = wrongBank.size;
    $("customKeyCount").textContent = `${Object.keys(customKeys).length} custom keys loaded`;
  }

  function renderPaperChips() {
    const wrap = $("paperChips");
    wrap.innerHTML = "";
    RAW.papers.forEach((p) => {
      const btn = document.createElement("button");
      btn.type = "button";
      const keyedNow = RAW.questions.filter((q) => q.paperId === p.id && !!getEffectiveKey(q)).length;
      btn.className = "paper-chip" + (selectedPapers.has(p.id) ? " selected" : "");
      btn.innerHTML = `${keyedNow > 0 ? '<span class="chip-dot" title="Official answer key available"></span>' : ""}${p.year} ${p.session}`;
      btn.addEventListener("click", () => {
        if (selectedPapers.has(p.id)) selectedPapers.delete(p.id);
        else selectedPapers.add(p.id);
        btn.classList.toggle("selected");
        updatePoolCount();
      });
      wrap.appendChild(btn);
    });
  }

  function getFilteredPool() {
    const sec = $("cfgSection").value;
    const marks = $("cfgMarks").value;
    const type = $("cfgType").value;
    const keyedOnly = $("cfgKeyedOnly").checked;
    const kw = $("cfgSearch").value.trim().toLowerCase();

    return RAW.questions.filter((q) => {
      if (!selectedPapers.has(q.paperId)) return false;
      if (sec !== "ALL" && q.section !== sec) return false;
      if (marks !== "ALL" && String(q.marks) !== marks) return false;
      if (type !== "ALL" && q.type !== type) return false;
      if (keyedOnly && !getEffectiveKey(q)) return false;
      if (kw && !(q.snippet || "").toLowerCase().includes(kw)) return false;
      return true;
    });
  }

  function updatePoolCount() {
    const pool = getFilteredPool();
    $("poolMatchBadge").innerHTML = `Matching: <strong>${pool.length}</strong> questions`;
  }

  function renderPapersGrid() {
    const grid = $("papersGrid");
    grid.innerHTML = "";
    // Newest first
    const sorted = RAW.papers.slice().sort((a, b) => b.year - a.year || b.id.localeCompare(a.id));
    sorted.forEach((p) => {
      const keyedNow = RAW.questions.filter((q) => q.paperId === p.id && !!getEffectiveKey(q)).length;
      const card = document.createElement("div");
      card.className = "paper-card";
      card.innerHTML = `
        <div class="paper-card-top">
          <span class="paper-year">${p.year}</span>
          ${keyedNow >= p.count * 0.8
            ? '<span class="badge badge-key">Auto-Graded</span>'
            : keyedNow > 0
              ? `<span class="badge badge-key">${keyedNow}/${p.count} Keyed</span>`
              : '<span class="badge">Self-Grade</span>'}
        </div>
        <h3>${p.title}</h3>
        <div class="paper-meta">${p.count} Questions · GA: ${p.gaCount} · CS: ${p.csCount}</div>
        <div class="paper-actions">
          <button class="btn btn-primary btn-sm" data-act="shuf" type="button">Shuffled</button>
          <button class="btn btn-outline btn-sm" data-act="orig" type="button">Original</button>
        </div>
      `;
      card.querySelector('[data-act="shuf"]').addEventListener("click", () => {
        const qs = RAW.questions.filter((q) => q.paperId === p.id);
        startExam({
          title: `${p.title} (Shuffled)`,
          questions: qs,
          shuffle: true,
          seed: randomSeedCode(),
          timerMode: "countdown",
          minutes: 180,
          showSource: false,
          groupSections: false,
        });
      });
      card.querySelector('[data-act="orig"]').addEventListener("click", () => {
        const qs = RAW.questions
          .filter((q) => q.paperId === p.id)
          .sort((a, b) => (a.section === b.section ? a.qNo - b.qNo : a.section === "GA" ? -1 : 1));
        startExam({
          title: p.title,
          questions: qs,
          shuffle: false,
          seed: "ORIGINAL",
          timerMode: "countdown",
          minutes: 180,
          showSource: true,
          groupSections: false,
        });
      });
      grid.appendChild(card);
    });
  }

  function renderArchiveGrid() {
    const grid = $("archiveGrid");
    grid.innerHTML = "";
    (RAW.archivePapers || []).forEach((p) => {
      const card = document.createElement("div");
      card.className = "paper-card";
      card.innerHTML = `
        <div class="paper-card-top">
          <span class="paper-year">${p.year}</span>
          <span class="badge">${p.note}</span>
        </div>
        <h3>${p.title}</h3>
        <div class="paper-meta">${p.pages} pages · Full PDF booklet</div>
        <div class="paper-actions">
          <a class="btn btn-outline btn-sm" href="${p.file}" target="_blank" rel="noopener">Open PDF ↗</a>
        </div>
      `;
      grid.appendChild(card);
    });
  }

  function renderHistory() {
    updateStats();
    const list = $("historyList");
    if (!history.length) {
      list.innerHTML = `<div class="empty-state">No completed tests yet. Start a shuffled mock test to track your scores here!</div>`;
      return;
    }
    list.innerHTML = "";
    history.slice().reverse().forEach((item, revIdx) => {
      const realIdx = history.length - 1 - revIdx;
      const dt = new Date(item.completedAt).toLocaleString();
      const row = document.createElement("div");
      row.className = "history-item";
      row.innerHTML = `
        <div>
          <h3>${item.title}</h3>
          <div class="muted">${dt} · Seed: <span class="mono">${item.seed}</span> · ${item.qIds.length} Qs · Time: ${fmtTimeFull(item.elapsedSec)}</div>
        </div>
        <div class="history-score">
          <span class="badge badge-type mono">${item.summary.maxScore > 0 ? `${item.summary.score.toFixed(2)} / ${item.summary.maxScore}` : `${item.summary.attempted} attempted`}</span>
          <button class="btn btn-outline btn-sm" type="button">Review</button>
        </div>
      `;
      row.querySelector("button").addEventListener("click", () => {
        openResults(history[realIdx]);
      });
      list.appendChild(row);
    });
  }

  // ==================== START EXAM ====================
  function buildBlueprintMock(pool, seed) {
    // Try authentic 10 GA + 55 CS (25×1M + 30×2M, 5×1M GA + 5×2M GA)
    const ga1 = shuffleArray(pool.filter((q) => q.section === "GA" && q.marks === 1), seed + "_ga1").slice(0, 5);
    const ga2 = shuffleArray(pool.filter((q) => q.section === "GA" && q.marks === 2), seed + "_ga2").slice(0, 5);
    const cs1 = shuffleArray(pool.filter((q) => q.section === "CS" && q.marks === 1), seed + "_cs1").slice(0, 25);
    const cs2 = shuffleArray(pool.filter((q) => q.section === "CS" && q.marks === 2), seed + "_cs2").slice(0, 30);
    let chosen = [...ga1, ...ga2, ...cs1, ...cs2];
    if (chosen.length < Math.min(65, pool.length)) {
      const used = new Set(chosen.map((q) => q.id));
      const rest = shuffleArray(pool.filter((q) => !used.has(q.id)), seed + "_rest");
      chosen = chosen.concat(rest.slice(0, Math.min(65, pool.length) - chosen.length));
    }
    return shuffleArray(chosen, seed + "_final");
  }

  function startExam({ title, questions, shuffle, seed, timerMode, minutes, showSource, groupSections }) {
    if (!questions.length) {
      toast("No questions match your selected filters!");
      return;
    }
    const useSeed = shuffle ? (seed || randomSeedCode()) : "ORIGINAL";
    const sessionCode = generateSessionCode();
    const candidate = ($("cfgCandidate")?.value || loadJSON(STORE.candidate, "") || "").trim();
    if (candidate) saveJSON(STORE.candidate, candidate);
    let ordered = shuffle ? shuffleArray(questions, `${sessionCode}_${useSeed}`) : questions.slice();
    if (groupSections) {
      const ga = ordered.filter((q) => q.section === "GA");
      const cs = ordered.filter((q) => q.section === "CS");
      ordered = [...ga, ...cs];
    }

    activeSession = {
      id: "sess_" + Date.now() + "_" + randomSeedCode(4),
      sessionCode,
      candidate,
      title,
      seed: useSeed,
      shuffle,
      timerMode, // countdown | stopwatch | practice
      durationSec: timerMode === "countdown" ? Math.max(60, Math.round(minutes * 60)) : 0,
      elapsedSec: 0,
      showSource: !!showSource,
      groupSections: !!groupSections,
      sectionFilter: "ALL",
      qIds: ordered.map((q) => q.id),
      currentIdx: 0,
      responses: {},     // qId -> string ("A", "AC", "42.5")
      typeOverrides: {}, // qId -> "MCQ" | "MSQ" | "NAT"
      statuses: {},      // qId -> "not-visited" | "not-answered" | "answered" | "marked" | "ans-marked"
      timeSpent: {},     // qId -> seconds
      startedAt: Date.now(),
    };
    ordered.forEach((q, idx) => {
      activeSession.statuses[q.id] = idx === 0 ? "not-answered" : "not-visited";
      activeSession.timeSpent[q.id] = 0;
    });

    persistSession();
    openExamUI();
  }

  function persistSession() {
    // Use sessionStorage for strict per-tab isolation so multiple users/tabs on one browser never collide
    try {
      if (activeSession) sessionStorage.setItem(STORE.session, JSON.stringify(activeSession));
      else sessionStorage.removeItem(STORE.session);
    } catch {}
  }

  // ==================== EXAM UI ====================
  function openExamUI() {
    showView("exam");
    $("examTitle").textContent = activeSession.title;
    const candPart = activeSession.candidate ? `${activeSession.candidate} · ` : "";
    $("examSub").textContent = `${candPart}Session ${activeSession.sessionCode || activeSession.id} · ${activeSession.shuffle ? "Shuffled" : "Original"} (${activeSession.seed}) · ${activeSession.qIds.length} Qs`;
    $("btnCheckInstant").classList.toggle("hidden", activeSession.timerMode !== "practice");
    $("examSectionTabs").querySelectorAll(".sec-tab").forEach((b) => {
      b.classList.toggle("active", b.dataset.sec === (activeSession.sectionFilter || "ALL"));
    });

    renderCurrentQuestion();
    renderPalette();
    startTimer();
  }

  function startTimer() {
    stopTimer();
    lastTickTs = Date.now();
    const tick = () => {
      if (!activeSession) return;
      const now = Date.now();
      const delta = (now - lastTickTs) / 1000;
      lastTickTs = now;
      if (delta > 0 && delta < 10) {
        activeSession.elapsedSec += delta;
        const curQId = activeSession.qIds[activeSession.currentIdx];
        if (curQId) activeSession.timeSpent[curQId] = (activeSession.timeSpent[curQId] || 0) + delta;
      }
      updateTimerDisplay();
      if (activeSession.timerMode === "countdown" && activeSession.elapsedSec >= activeSession.durationSec) {
        stopTimer();
        toast("Time is up! Submitting your test…");
        finishExam();
      }
      if (Math.floor(activeSession.elapsedSec) % 5 === 0) persistSession();
    };
    updateTimerDisplay();
    timerHandle = setInterval(tick, 1000);
  }

  function stopTimer() {
    if (timerHandle) {
      clearInterval(timerHandle);
      timerHandle = null;
    }
  }

  function updateTimerDisplay() {
    if (!activeSession) return;
    const pill = $("timerDisplay");
    pill.classList.remove("warn", "danger");
    if (activeSession.timerMode === "countdown") {
      const rem = Math.max(0, activeSession.durationSec - activeSession.elapsedSec);
      $("timerText").textContent = fmtTimeFull(rem);
      if (rem <= 300) pill.classList.add("danger");
      else if (rem <= 900) pill.classList.add("warn");
    } else if (activeSession.timerMode === "stopwatch") {
      $("timerText").textContent = fmtTimeFull(activeSession.elapsedSec);
    } else {
      $("timerText").textContent = `Practice · ${fmtTime(activeSession.elapsedSec)}`;
    }
  }

  function getActiveQType(q) {
    if (activeSession.typeOverrides[q.id]) return activeSession.typeOverrides[q.id];
    const key = getEffectiveKey(q);
    if (key && (key.type === "MCQ" || key.type === "MSQ" || key.type === "NAT")) return key.type;
    return q.type === "MSQ" || q.type === "NAT" ? q.type : "MCQ";
  }

  function renderCurrentQuestion() {
    const idx = activeSession.currentIdx;
    const qId = activeSession.qIds[idx];
    const q = qById.get(qId);
    if (!q) return;

    // Mark visited
    if (activeSession.statuses[qId] === "not-visited") {
      activeSession.statuses[qId] = "not-answered";
    }

    const rtype = getActiveQType(q);
    const key = getEffectiveKey(q);
    const negLabel = rtype === "MCQ" ? `-${(q.marks / 3).toFixed(2)}` : "0";

    $("qIndexLabel").textContent = `Question ${idx + 1} of ${activeSession.qIds.length}`;
    $("qSecBadge").textContent = q.section;
    $("qTypeBadge").textContent = rtype;
    $("qMarksBadge").textContent = `+${q.marks} / ${negLabel}`;
    $("qKeyBadge").classList.toggle("hidden", !key);
    $("qSourceBadge").classList.toggle("hidden", !activeSession.showSource);
    $("qSourceBadge").textContent = `${q.year} ${q.session} · Q.${q.qNo}`;
    $("btnBookmarkQ").classList.toggle("active", bookmarks.has(q.id));

    const img = $("qImage");
    img.src = q.image;
    img.alt = `Question ${idx + 1}`;
    applyZoom();
    $("qStage").scrollTop = 0;

    // Type switcher highlight
    $("typeOverride").querySelectorAll(".tiny-tab").forEach((b) => {
      b.classList.toggle("active", b.dataset.rtype === rtype);
    });

    // Show response widget
    $("respMCQ").classList.toggle("hidden", rtype !== "MCQ");
    $("respMSQ").classList.toggle("hidden", rtype !== "MSQ");
    $("respNAT").classList.toggle("hidden", rtype !== "NAT");

    const curResp = activeSession.responses[q.id] || "";
    if (rtype === "MCQ") {
      $("respTitle").textContent = "Select one option (MCQ)";
      $("respMCQ").querySelectorAll(".opt-btn").forEach((b) => {
        b.classList.toggle("selected", curResp.toUpperCase() === b.dataset.opt);
      });
    } else if (rtype === "MSQ") {
      $("respTitle").textContent = "Select one or more options (MSQ)";
      const set = new Set(curResp.toUpperCase().split(""));
      $("respMSQ").querySelectorAll(".opt-btn").forEach((b) => {
        b.classList.toggle("selected", set.has(b.dataset.opt));
      });
    } else {
      $("respTitle").textContent = "Enter numerical value (NAT)";
      $("natInput").value = curResp;
    }

    $("instantFeedback").classList.add("hidden");
    $("btnPrevQ").disabled = idx === 0;
    $("btnSaveNext").textContent = idx === activeSession.qIds.length - 1 ? "Save & Review" : "Save & Next →";

    // Preload next image for snappy switching
    if (idx + 1 < activeSession.qIds.length) {
      const nextQ = qById.get(activeSession.qIds[idx + 1]);
      if (nextQ) { const pre = new Image(); pre.src = nextQ.image; }
    }
  }

  function applyZoom() {
    const wrap = $("qImageWrap");
    const img = $("qImage");
    if (zoomPct === 0) {
      wrap.classList.remove("zoomed");
      img.style.width = "";
      $("zoomLabel").textContent = "Fit";
    } else {
      wrap.classList.add("zoomed");
      img.style.width = `${Math.round(780 * (zoomPct / 100))}px`;
      $("zoomLabel").textContent = `${zoomPct}%`;
    }
  }

  function setResponseValue(val) {
    const qId = activeSession.qIds[activeSession.currentIdx];
    const hasVal = String(val || "").trim() !== "";
    if (hasVal) activeSession.responses[qId] = String(val).trim();
    else delete activeSession.responses[qId];

    const st = activeSession.statuses[qId];
    if (st === "marked" || st === "ans-marked") {
      activeSession.statuses[qId] = hasVal ? "ans-marked" : "marked";
    } else {
      activeSession.statuses[qId] = hasVal ? "answered" : "not-answered";
    }
    persistSession();
    renderPalette();
  }

  function renderPalette() {
    const grid = $("paletteGrid");
    grid.innerHTML = "";
    const counts = { answered: 0, "not-answered": 0, "not-visited": 0, marked: 0, "ans-marked": 0 };
    const filter = activeSession.sectionFilter || "ALL";

    activeSession.qIds.forEach((qId, idx) => {
      const q = qById.get(qId);
      const st = activeSession.statuses[qId] || "not-visited";
      counts[st] = (counts[st] || 0) + 1;
      if (filter !== "ALL" && q && q.section !== filter) return;
      const b = document.createElement("button");
      b.type = "button";
      b.className = `pal-btn ${st}${idx === activeSession.currentIdx ? " current" : ""}`;
      b.textContent = idx + 1;
      b.addEventListener("click", () => {
        activeSession.currentIdx = idx;
        renderCurrentQuestion();
        renderPalette();
        $("paletteSidebar").classList.remove("open");
      });
      grid.appendChild(b);
    });

    $("legAnswered").textContent = counts.answered;
    $("legNotAnswered").textContent = counts["not-answered"];
    $("legNotVisited").textContent = counts["not-visited"];
    $("legMarked").textContent = counts.marked;
    $("legAnsMarked").textContent = counts["ans-marked"];
  }

  function goRelative(delta) {
    const next = activeSession.currentIdx + delta;
    if (next < 0 || next >= activeSession.qIds.length) return;
    activeSession.currentIdx = next;
    renderCurrentQuestion();
    renderPalette();
  }

  function openSubmitModal() {
    const counts = { answered: 0, marked: 0, skipped: 0 };
    activeSession.qIds.forEach((id) => {
      const has = String(activeSession.responses[id] || "").trim() !== "";
      const st = activeSession.statuses[id];
      if (has) counts.answered++;
      else counts.skipped++;
      if (st === "marked" || st === "ans-marked") counts.marked++;
    });
    $("submitSummary").innerHTML = `
      <div class="sum-stat"><strong>${activeSession.qIds.length}</strong><span>Total Questions</span></div>
      <div class="sum-stat"><strong>${counts.answered}</strong><span>Answered</span></div>
      <div class="sum-stat"><strong>${counts.skipped}</strong><span>Unanswered</span></div>
      <div class="sum-stat"><strong>${counts.marked}</strong><span>Marked Review</span></div>
    `;
    $("submitModal").classList.remove("hidden");
  }

  function computeSummary(rec) {
    let score = 0, maxScore = 0, correct = 0, wrong = 0, skipped = 0, ungraded = 0, attempted = 0;
    const bySec = { GA: { c: 0, w: 0, t: 0 }, CS: { c: 0, w: 0, t: 0 } };
    const byMarks = { "1": { c: 0, w: 0, t: 0 }, "2": { c: 0, w: 0, t: 0 } };
    const byType = { MCQ: { c: 0, w: 0, t: 0 }, MSQ: { c: 0, w: 0, t: 0 }, NAT: { c: 0, w: 0, t: 0 } };
    const byYear = {};

    rec.qIds.forEach((id) => {
      const q = qById.get(id);
      if (!q) return;
      const resp = rec.responses[id];
      const has = resp !== undefined && resp !== null && String(resp).trim() !== "";
      if (has) attempted++;
      const g = gradeQuestion(q, resp, (rec.manualGrades || {})[id]);
      score += g.award;
      maxScore += g.max;
      if (g.status === "correct") correct++;
      else if (g.status === "wrong") wrong++;
      else if (g.status === "ungraded") ungraded++;
      else skipped++;

      const secB = bySec[q.section] || (bySec[q.section] = { c: 0, w: 0, t: 0 });
      const mkB = byMarks[String(q.marks)] || (byMarks[String(q.marks)] = { c: 0, w: 0, t: 0 });
      const tpKey = (rec.typeOverrides && rec.typeOverrides[id]) || q.type || "MCQ";
      const tpB = byType[tpKey] || (byType[tpKey] = { c: 0, w: 0, t: 0 });
      const yrB = byYear[q.year] || (byYear[q.year] = { c: 0, w: 0, t: 0 });

      [secB, mkB, tpB, yrB].forEach((b) => {
        if (g.isKeyed) {
          b.t++;
          if (g.status === "correct") b.c++;
          else if (g.status === "wrong") b.w++;
        }
      });
    });

    return { score, maxScore, correct, wrong, skipped, ungraded, attempted, bySec, byMarks, byType, byYear };
  }

  function finishExam() {
    $("submitModal").classList.add("hidden");
    stopTimer();
    const rec = {
      id: activeSession.id,
      sessionCode: activeSession.sessionCode || generateSessionCode(),
      candidate: activeSession.candidate || "",
      title: activeSession.title,
      seed: activeSession.seed,
      shuffle: activeSession.shuffle,
      completedAt: Date.now(),
      elapsedSec: Math.round(activeSession.elapsedSec),
      qIds: activeSession.qIds.slice(),
      responses: { ...activeSession.responses },
      typeOverrides: { ...activeSession.typeOverrides },
      timeSpent: { ...activeSession.timeSpent },
      manualGrades: {},
    };
    rec.summary = computeSummary(rec);

    // Update wrong-question bank
    rec.qIds.forEach((id) => {
      const q = qById.get(id);
      if (!q) return;
      const g = gradeQuestion(q, rec.responses[id], null);
      if (g.status === "wrong") wrongBank.add(id);
      else if (g.status === "correct") wrongBank.delete(id);
    });
    saveJSON(STORE.wrongBank, [...wrongBank]);

    history.push(rec);
    saveJSON(STORE.history, history);
    activeSession = null;
    persistSession();
    updateStats();
    openResults(rec);
  }

  // ==================== RESULTS VIEW ====================
  function openResults(rec) {
    lastResult = rec;
    rec.summary = computeSummary(rec);
    showView("results");

    const s = rec.summary;
    const acc = s.correct + s.wrong > 0 ? Math.round((s.correct / (s.correct + s.wrong)) * 100) : 0;
    const candLabel = rec.candidate ? `${rec.candidate} · ` : "";
    $("resMeta").textContent = `${candLabel}Session ${rec.sessionCode || rec.id} · ${new Date(rec.completedAt).toLocaleString()} · Seed: ${rec.seed} · ${rec.qIds.length} Questions`;
    $("resTitle").textContent = rec.title;
    $("resScore").textContent = s.maxScore > 0 ? s.score.toFixed(2) : "—";
    $("resMaxScore").textContent = s.maxScore > 0 ? `/ ${s.maxScore} graded marks` : "(no official keys in this set)";
    $("resAccuracy").textContent = `${acc}% accuracy`;
    $("resNote").textContent = s.ungraded > 0
      ? `${s.ungraded} attempted question(s) are from papers without embedded answer keys. Use the Right / Wrong self-grade buttons below (or import a JSON answer key) to include them in your score.`
      : "Scored using official GATE rules: +1/−⅓ and +2/−⅔ for MCQ, no negative marking for MSQ/NAT, full marks for MTA.";

    $("kpiCorrect").textContent = s.correct;
    $("kpiWrong").textContent = s.wrong;
    $("kpiSkipped").textContent = s.skipped;
    $("kpiUngraded").textContent = s.ungraded;
    $("kpiTime").textContent = fmtTime(rec.elapsedSec);

    $("btnRetryWrong").disabled = s.wrong === 0;
    renderBreakdown(s);
    document.querySelectorAll(".rf-btn").forEach((b) => b.classList.toggle("active", b.dataset.rf === "all"));
    renderReviewList("all");
  }

  function renderBreakdown(s) {
    const grid = $("breakdownGrid");
    grid.innerHTML = "";
    const makeBox = (title, obj) => {
      const entries = Object.entries(obj).filter(([, v]) => v.t > 0).sort((a, b) => a[0].localeCompare(b[0]));
      if (!entries.length) return;
      const box = document.createElement("div");
      box.className = "bd-box";
      box.innerHTML = `<h4>${title}</h4>` + entries.map(([k, v]) => {
        const pct = v.t ? Math.round((v.c / v.t) * 100) : 0;
        const cls = pct >= 70 ? "good" : pct >= 40 ? "warn" : "bad";
        return `
          <div class="bd-row">
            <div class="bd-label"><span>${k}</span><span>${v.c}/${v.t} (${pct}%)</span></div>
            <div class="bd-bar"><div class="bd-fill ${cls}" style="width:${pct}%"></div></div>
          </div>
        `;
      }).join("");
      grid.appendChild(box);
    };
    makeBox("By Section", s.bySec);
    makeBox("By Marks", Object.fromEntries(Object.entries(s.byMarks).map(([k, v]) => [`${k} Mark`, v])));
    makeBox("By Type", s.byType);
    makeBox("By Year", s.byYear);
    if (!grid.innerHTML) {
      grid.innerHTML = `<div class="muted">No graded questions yet — self-grade items below or import an answer key to see accuracy charts.</div>`;
    }
  }

  function renderReviewList(filter) {
    const list = $("reviewList");
    list.innerHTML = "";
    const rec = lastResult;
    if (!rec) return;

    let shown = 0;
    rec.qIds.forEach((id, idx) => {
      const q = qById.get(id);
      if (!q) return;
      const resp = rec.responses[id] || "";
      const g = gradeQuestion(q, resp, (rec.manualGrades || {})[id]);
      const isBM = bookmarks.has(id);

      if (filter === "wrong" && g.status !== "wrong") return;
      if (filter === "correct" && g.status !== "correct") return;
      if (filter === "skipped" && g.status !== "skipped") return;
      if (filter === "ungraded" && g.status !== "ungraded") return;
      if (filter === "bookmarked" && !isBM) return;
      shown++;

      const card = document.createElement("div");
      card.className = `review-card ${g.status}`;
      const statusBadge = {
        correct: `<span class="badge badge-key">Correct (${g.award >= 0 ? "+" : ""}${g.award.toFixed(2)})</span>`,
        wrong: `<span class="badge badge-red">Wrong (${g.award.toFixed(2)})</span>`,
        skipped: `<span class="badge">Skipped (0)</span>`,
        ungraded: `<span class="badge badge-marks">Self-Grade</span>`,
      }[g.status];

      const key = getEffectiveKey(q);
      card.innerHTML = `
        <div class="review-top">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
            <strong>#${idx + 1}</strong>
            <span class="badge badge-source">${q.year} ${q.session} · ${q.section} Q.${q.qNo}</span>
            <span class="badge">${q.type} · ${q.marks}M</span>
            ${statusBadge}
            <span class="muted mono" style="font-size:0.78rem">${fmtTime(rec.timeSpent[id] || 0)}</span>
          </div>
          <button class="btn btn-ghost btn-sm bm-toggle" type="button">${isBM ? "★ Saved" : "☆ Bookmark"}</button>
        </div>
        <div class="review-img-wrap">
          <img class="review-img" src="${q.image}" loading="lazy" alt="Q ${idx + 1}" />
        </div>
        <div class="review-answers">
          <span>Your Answer: <strong class="mono">${resp || "—"}</strong></span>
          <span>Official Key: <strong class="mono">${key ? key.answer : "Not embedded"}</strong></span>
          ${!key && resp ? `
            <div class="self-grade-btns">
              <button class="btn btn-outline btn-sm sg-right" type="button">✓ Mark Right</button>
              <button class="btn btn-outline btn-sm sg-wrong" type="button">✗ Mark Wrong</button>
            </div>
          ` : ""}
        </div>
      `;
      card.querySelector(".review-img").addEventListener("click", () => openLightbox(q.image));
      card.querySelector(".bm-toggle").addEventListener("click", (e) => {
        if (bookmarks.has(id)) { bookmarks.delete(id); e.target.textContent = "☆ Bookmark"; }
        else { bookmarks.add(id); e.target.textContent = "★ Saved"; }
        saveJSON(STORE.bookmarks, [...bookmarks]);
        updateStats();
      });
      const sgR = card.querySelector(".sg-right");
      const sgW = card.querySelector(".sg-wrong");
      if (sgR && sgW) {
        sgR.addEventListener("click", () => {
          rec.manualGrades[id] = "correct";
          saveJSON(STORE.history, history);
          openResults(rec);
        });
        sgW.addEventListener("click", () => {
          rec.manualGrades[id] = "wrong";
          saveJSON(STORE.history, history);
          openResults(rec);
        });
      }
      list.appendChild(card);
    });

    if (!shown) {
      list.innerHTML = `<div class="empty-state">No questions match this filter.</div>`;
    }
  }

  function openLightbox(src) {
    $("lightboxImg").src = src;
    $("lightbox").classList.remove("hidden");
  }

  // ==================== SAFE SCIENTIFIC CALCULATOR ====================
  const calc = {
    expr: "",
    display: "0",
    mem: 0,
    angle: "DEG",
    justEvaluated: false,
  };

  function factorial(n) {
    if (n < 0 || !Number.isFinite(n) || n > 170) return NaN;
    if (n === 0 || n === 1) return 1;
    let r = 1;
    for (let i = 2; i <= Math.floor(n); i++) r *= i;
    return r;
  }

  function safeEvalExpr(expr) {
    // Allow only numbers, operators, parens, dot, e-notation, spaces
    const cleaned = expr.replace(/×/g, "*").replace(/÷/g, "/").replace(/−/g, "-").trim();
    if (!cleaned) return 0;
    if (!/^[0-9+\-*/().%\s^eE]+$/.test(cleaned)) throw new Error("Invalid");
    // Handle ^ right-associatively by replacing with **
    const jsExpr = cleaned.replace(/\^/g, "**").replace(/%/g, "/100");
    // Safe Function execution strictly over validated numeric characters
    const fn = new Function(`"use strict"; return (${jsExpr});`);
    const v = fn();
    if (typeof v !== "number" || !Number.isFinite(v)) throw new Error("Math Error");
    return v;
  }

  function fmtCalcNum(n) {
    if (!Number.isFinite(n)) return "Error";
    if (Math.abs(n) < 1e-12) return "0";
    if (Math.abs(n) >= 1e12 || Math.abs(n) < 1e-7) return n.toExponential(7).replace(/\.?0+e/, "e");
    return String(parseFloat(n.toPrecision(12)));
  }

  function updateCalcUI() {
    $("calcExpr").textContent = calc.expr;
    $("calcVal").textContent = calc.display;
    $("calcAngleMode").textContent = calc.angle;
    $("calcMemFlag").textContent = calc.mem !== 0 ? "M" : "";
  }

  function handleCalcKey(k) {
    const toRad = (x) => (calc.angle === "DEG" ? (x * Math.PI) / 180 : x);
    const fromRad = (x) => (calc.angle === "DEG" ? (x * 180) / Math.PI : x);
    const curVal = () => {
      const n = parseFloat(calc.display);
      return Number.isNaN(n) ? 0 : n;
    };

    if (/^[0-9.]$/.test(k)) {
      if (calc.justEvaluated) { calc.display = ""; calc.expr = ""; calc.justEvaluated = false; }
      if (k === "." && calc.display.includes(".")) return;
      calc.display = calc.display === "0" && k !== "." ? k : calc.display + k;
    } else if (["+", "-", "*", "/", "^", "(", ")", "%"].includes(k)) {
      calc.justEvaluated = false;
      if (k === "(" || k === ")") {
        calc.expr += k;
      } else {
        calc.expr += (calc.expr.endsWith(")") ? "" : calc.display) + ` ${k} `;
        calc.display = "0";
      }
    } else if (k === "pow") {
      calc.expr += calc.display + " ^ ";
      calc.display = "0";
      calc.justEvaluated = false;
    } else if (k === "C") {
      calc.expr = ""; calc.display = "0"; calc.justEvaluated = false;
    } else if (k === "BACK") {
      calc.display = calc.display.length > 1 ? calc.display.slice(0, -1) : "0";
    } else if (k === "NEG") {
      calc.display = calc.display.startsWith("-") ? calc.display.slice(1) : (calc.display === "0" ? "0" : "-" + calc.display);
    } else if (k === "pi") {
      calc.display = fmtCalcNum(Math.PI); calc.justEvaluated = true;
    } else if (k === "e") {
      calc.display = fmtCalcNum(Math.E); calc.justEvaluated = true;
    } else if (["sin", "cos", "tan", "asin", "acos", "atan", "ln", "log", "log2", "sqrt", "sq", "exp", "pow10", "fact", "inv"].includes(k)) {
      const x = curVal();
      let r = NaN;
      if (k === "sin") r = Math.sin(toRad(x));
      if (k === "cos") r = Math.cos(toRad(x));
      if (k === "tan") r = Math.tan(toRad(x));
      if (k === "asin") r = fromRad(Math.asin(x));
      if (k === "acos") r = fromRad(Math.acos(x));
      if (k === "atan") r = fromRad(Math.atan(x));
      if (k === "ln") r = Math.log(x);
      if (k === "log") r = Math.log10(x);
      if (k === "log2") r = Math.log2(x);
      if (k === "sqrt") r = Math.sqrt(x);
      if (k === "sq") r = x * x;
      if (k === "exp") r = Math.exp(x);
      if (k === "pow10") r = Math.pow(10, x);
      if (k === "fact") r = factorial(x);
      if (k === "inv") r = 1 / x;
      calc.expr = `${k}(${x})`;
      calc.display = fmtCalcNum(r);
      calc.justEvaluated = true;
    } else if (k === "=") {
      try {
        const full = calc.expr + (calc.expr.trim().endsWith(")") ? "" : calc.display);
        const res = safeEvalExpr(full);
        calc.expr = full + " =";
        calc.display = fmtCalcNum(res);
        calc.justEvaluated = true;
      } catch {
        calc.display = "Error";
        calc.expr = "";
      }
    } else if (k === "MC") { calc.mem = 0; }
    else if (k === "MR") { calc.display = fmtCalcNum(calc.mem); calc.justEvaluated = true; }
    else if (k === "MS") { calc.mem = curVal(); }
    else if (k === "M+") { calc.mem += curVal(); }
    else if (k === "M-") { calc.mem -= curVal(); }
    updateCalcUI();
  }

  function makeCalcDraggable() {
    const win = $("calcModal");
    const handle = $("calcDragHandle");
    let dx = 0, dy = 0, dragging = false;
    handle.addEventListener("pointerdown", (e) => {
      if (e.target.closest("button")) return;
      dragging = true;
      const rect = win.getBoundingClientRect();
      dx = e.clientX - rect.left;
      dy = e.clientY - rect.top;
      handle.setPointerCapture(e.pointerId);
    });
    handle.addEventListener("pointermove", (e) => {
      if (!dragging) return;
      win.style.left = Math.max(8, Math.min(window.innerWidth - win.offsetWidth - 8, e.clientX - dx)) + "px";
      win.style.top = Math.max(8, Math.min(window.innerHeight - win.offsetHeight - 8, e.clientY - dy)) + "px";
      win.style.right = "auto";
    });
    handle.addEventListener("pointerup", () => { dragging = false; });
  }

  // ==================== SHARE LINK (URL HASH) ====================
  function applyHashConfig() {
    const h = location.hash.slice(1);
    if (!h) return;
    const params = new URLSearchParams(h);
    if (params.has("seed")) $("cfgSeed").value = params.get("seed");
    if (params.has("n")) $("cfgCount").value = params.get("n");
    if (params.has("sec")) $("cfgSection").value = params.get("sec");
    if (params.has("mode")) $("cfgTimerMode").value = params.get("mode");
    if (params.has("keyed")) $("cfgKeyedOnly").checked = params.get("keyed") === "1";
    if (params.has("papers")) {
      const list = params.get("papers").split(",").filter(Boolean);
      if (list.length) selectedPapers = new Set(list);
    }
  }

  function buildShareURL() {
    const params = new URLSearchParams();
    const seed = $("cfgSeed").value.trim() || randomSeedCode();
    $("cfgSeed").value = seed;
    params.set("seed", seed);
    params.set("n", $("cfgCount").value);
    params.set("sec", $("cfgSection").value);
    params.set("mode", $("cfgTimerMode").value);
    if ($("cfgKeyedOnly").checked) params.set("keyed", "1");
    if (selectedPapers.size < RAW.papers.length) params.set("papers", [...selectedPapers].join(","));
    return `${location.origin}${location.pathname}#${params.toString()}`;
  }

  // ==================== WIRE EVENTS ====================
  function init() {
    // Theme & Invert
    setTheme(loadJSON(STORE.theme, "light"));
    applyInvert(loadJSON(STORE.invert, false));
    $("btnThemeToggle").addEventListener("click", toggleTheme);
    $("btnExamTheme").addEventListener("click", toggleTheme);
    $("btnToggleImgInvert").addEventListener("click", () => {
      applyInvert(!document.body.classList.contains("img-invert"));
    });

    // Restore candidate name preference
    const savedCand = loadJSON(STORE.candidate, "");
    if (savedCand && $("cfgCandidate")) $("cfgCandidate").value = savedCand;
    $("cfgCandidate")?.addEventListener("input", () => saveJSON(STORE.candidate, $("cfgCandidate").value.trim()));

    // Check active session strictly in this tab's sessionStorage (each tab / user gets an isolated session)
    let saved = null;
    try {
      const rawSess = sessionStorage.getItem(STORE.session);
      saved = rawSess ? JSON.parse(rawSess) : null;
    } catch {}
    if (saved && saved.qIds && saved.qIds.length) {
      activeSession = saved;
      $("resumeText").textContent = `Resume "${saved.title}" · Session ${saved.sessionCode || ""} (${Object.keys(saved.responses || {}).length}/${saved.qIds.length} answered)`;
      $("resumeBanner").classList.remove("hidden");
    }
    $("btnResumeTest").addEventListener("click", () => activeSession && openExamUI());
    $("btnDiscardSession").addEventListener("click", () => {
      activeSession = null;
      persistSession();
      $("resumeBanner").classList.add("hidden");
      toast("Unfinished session discarded");
    });

    // Hash params
    applyHashConfig();

    // Render Home
    updateStats();
    renderPaperChips();
    updatePoolCount();
    renderPapersGrid();
    renderArchiveGrid();

    // Nav tabs
    document.querySelectorAll(".nav-pill").forEach((b) => {
      b.addEventListener("click", () => switchHomeTab(b.dataset.tab));
    });
    $("btnHomeBrand").addEventListener("click", () => { showView("home"); switchHomeTab("builder"); });

    // Presets
    document.querySelectorAll(".preset-card").forEach((card) => {
      card.addEventListener("click", () => {
        const p = card.dataset.preset;
        const seed = randomSeedCode();
        if (p === "full-mock") {
          const keyedPool = RAW.questions.filter((q) => !!getEffectiveKey(q));
          startExam({
            title: "Full Shuffled GATE Mock",
            questions: buildBlueprintMock(keyedPool, seed),
            shuffle: true,
            seed,
            timerMode: "countdown",
            minutes: 180,
            showSource: false,
            groupSections: false,
          });
        } else if (p === "keyed-sprint") {
          const pool = RAW.questions.filter((q) => !!getEffectiveKey(q));
          startExam({
            title: "Auto-Graded Sprint (20 Qs)",
            questions: shuffleArray(pool, seed).slice(0, 20),
            shuffle: true,
            seed,
            timerMode: "countdown",
            minutes: 45,
            showSource: false,
            groupSections: false,
          });
        } else if (p === "rapid-10") {
          const pool = RAW.questions.filter((q) => !!getEffectiveKey(q));
          startExam({
            title: "Rapid 10 Practice Drill",
            questions: shuffleArray(pool, seed).slice(0, 10),
            shuffle: true,
            seed,
            timerMode: "practice",
            minutes: 20,
            showSource: false,
            groupSections: false,
          });
        } else if (p === "recent-mix") {
          const pool = RAW.questions.filter((q) => q.year >= 2022);
          startExam({
            title: "Latest Pattern Mix (2022–2026)",
            questions: shuffleArray(pool, seed).slice(0, 30),
            shuffle: true,
            seed,
            timerMode: "countdown",
            minutes: 75,
            showSource: false,
            groupSections: false,
          });
        }
      });
    });

    // Builder quick paper selects
    document.querySelectorAll("[data-select]").forEach((b) => {
      b.addEventListener("click", () => {
        const mode = b.dataset.select;
        if (mode === "all") selectedPapers = new Set(RAW.papers.map((p) => p.id));
        if (mode === "none") selectedPapers = new Set();
        if (mode === "recent") selectedPapers = new Set(RAW.papers.filter((p) => p.year >= 2022).map((p) => p.id));
        if (mode === "keyed") selectedPapers = new Set(RAW.papers.filter((p) => RAW.questions.some((q) => q.paperId === p.id && !!getEffectiveKey(q))).map((p) => p.id));
        renderPaperChips();
        updatePoolCount();
      });
    });

    ["cfgSection", "cfgMarks", "cfgType", "cfgKeyedOnly", "cfgSearch"].forEach((id) => {
      $(id).addEventListener("input", updatePoolCount);
      $(id).addEventListener("change", updatePoolCount);
    });
    $("cfgTimerMode").addEventListener("change", () => {
      $("durationField").classList.toggle("hidden", $("cfgTimerMode").value !== "countdown");
    });
    $("btnSetMaxCount").addEventListener("click", () => {
      $("cfgCount").value = Math.max(1, getFilteredPool().length);
    });
    $("btnGenSeed").addEventListener("click", () => {
      $("cfgSeed").value = randomSeedCode();
    });
    $("btnCopyShareLink").addEventListener("click", () => {
      const url = buildShareURL();
      navigator.clipboard?.writeText(url).then(() => toast("Shareable seed link copied!"), () => prompt("Copy share link:", url));
    });

    $("btnStartCustom").addEventListener("click", () => {
      const pool = getFilteredPool();
      if (!pool.length) return toast("No questions match your filters.");
      const n = Math.max(1, Math.min(pool.length, parseInt($("cfgCount").value, 10) || 25));
      const shuf = $("cfgShuffle").checked;
      const seed = shuf ? ($("cfgSeed").value.trim() || randomSeedCode()) : "ORIGINAL";
      const selected = (shuf ? shuffleArray(pool, seed) : pool).slice(0, n);
      startExam({
        title: `Custom ${shuf ? "Shuffled" : ""} Test (${n} Qs)`,
        questions: selected,
        shuffle: shuf,
        seed,
        timerMode: $("cfgTimerMode").value,
        minutes: parseFloat($("cfgMinutes").value) || Math.round(n * 2.5),
        showSource: $("cfgShowSource").checked,
        groupSections: $("cfgGroupSections").checked,
      });
    });

    // History actions
    $("btnPracticeBookmarks").addEventListener("click", () => {
      const qs = [...bookmarks].map((id) => qById.get(id)).filter(Boolean);
      if (!qs.length) return toast("No bookmarked questions yet.");
      startExam({ title: "Bookmarked Questions", questions: qs, shuffle: true, seed: randomSeedCode(), timerMode: "practice", minutes: 60, showSource: true });
    });
    $("btnPracticeWrong").addEventListener("click", () => {
      const qs = [...wrongBank].map((id) => qById.get(id)).filter(Boolean);
      if (!qs.length) return toast("No wrong questions saved yet.");
      startExam({ title: "Wrong Questions Retry", questions: qs, shuffle: true, seed: randomSeedCode(), timerMode: "practice", minutes: 60, showSource: true });
    });
    $("btnClearHistory").addEventListener("click", () => {
      if (!confirm("Clear all saved attempt history?")) return;
      history = [];
      saveJSON(STORE.history, history);
      renderHistory();
      toast("History cleared");
    });

    // Exam controls
    $("btnExitExam").addEventListener("click", () => {
      persistSession();
      showView("home");
      toast("Progress saved — resume anytime!");
    });
    $("examSectionTabs").querySelectorAll(".sec-tab").forEach((b) => {
      b.addEventListener("click", () => {
        activeSession.sectionFilter = b.dataset.sec;
        $("examSectionTabs").querySelectorAll(".sec-tab").forEach((x) => x.classList.toggle("active", x === b));
        renderPalette();
      });
    });
    $("btnTogglePalette").addEventListener("click", () => $("paletteSidebar").classList.toggle("open"));
    $("btnClosePalette").addEventListener("click", () => $("paletteSidebar").classList.remove("open"));
    $("btnZoomIn").addEventListener("click", () => { zoomPct = zoomPct === 0 ? 115 : Math.min(220, zoomPct + 20); applyZoom(); });
    $("btnZoomOut").addEventListener("click", () => { zoomPct = zoomPct <= 100 ? 0 : zoomPct - 20; applyZoom(); });
    $("qImage").addEventListener("click", () => openLightbox($("qImage").src));
    $("btnCloseLightbox").addEventListener("click", () => $("lightbox").classList.add("hidden"));
    $("lightbox").addEventListener("click", (e) => { if (e.target.id === "lightbox") $("lightbox").classList.add("hidden"); });

    $("btnBookmarkQ").addEventListener("click", () => {
      const qId = activeSession.qIds[activeSession.currentIdx];
      if (bookmarks.has(qId)) { bookmarks.delete(qId); toast("Removed bookmark"); }
      else { bookmarks.add(qId); toast("Bookmarked ★"); }
      saveJSON(STORE.bookmarks, [...bookmarks]);
      $("btnBookmarkQ").classList.toggle("active", bookmarks.has(qId));
      updateStats();
    });

    // Type override switcher
    $("typeOverride").querySelectorAll(".tiny-tab").forEach((b) => {
      b.addEventListener("click", () => {
        const qId = activeSession.qIds[activeSession.currentIdx];
        activeSession.typeOverrides[qId] = b.dataset.rtype;
        delete activeSession.responses[qId];
        setResponseValue("");
        renderCurrentQuestion();
      });
    });

    // MCQ buttons
    $("respMCQ").querySelectorAll(".opt-btn").forEach((b) => {
      b.addEventListener("click", () => {
        const opt = b.dataset.opt;
        const qId = activeSession.qIds[activeSession.currentIdx];
        const nextVal = activeSession.responses[qId] === opt ? "" : opt;
        setResponseValue(nextVal);
        $("respMCQ").querySelectorAll(".opt-btn").forEach((x) => x.classList.toggle("selected", x.dataset.opt === nextVal));
      });
    });

    // MSQ buttons
    $("respMSQ").querySelectorAll(".opt-btn").forEach((b) => {
      b.addEventListener("click", () => {
        const qId = activeSession.qIds[activeSession.currentIdx];
        const set = new Set((activeSession.responses[qId] || "").toUpperCase().split("").filter(Boolean));
        if (set.has(b.dataset.opt)) set.delete(b.dataset.opt);
        else set.add(b.dataset.opt);
        const val = [...set].sort().join("");
        setResponseValue(val);
        $("respMSQ").querySelectorAll(".opt-btn").forEach((x) => x.classList.toggle("selected", set.has(x.dataset.opt)));
      });
    });

    // NAT input & keypad
    $("natInput").addEventListener("input", () => setResponseValue($("natInput").value));
    $("natKeypad").querySelectorAll("button").forEach((b) => {
      b.addEventListener("click", () => {
        const k = b.dataset.key;
        const inp = $("natInput");
        if (k === "BACK") inp.value = inp.value.slice(0, -1);
        else if (k === "CLR") inp.value = "";
        else if (k === "-" && inp.value.length === 0) inp.value = "-";
        else if (k === "." && !inp.value.includes(".")) inp.value += ".";
        else if (/^\d$/.test(k)) inp.value += k;
        setResponseValue(inp.value);
      });
    });

    // Exam footer actions
    $("btnPrevQ").addEventListener("click", () => goRelative(-1));
    $("btnSaveNext").addEventListener("click", () => {
      if (activeSession.currentIdx === activeSession.qIds.length - 1) openSubmitModal();
      else goRelative(1);
    });
    $("btnMarkReview").addEventListener("click", () => {
      const qId = activeSession.qIds[activeSession.currentIdx];
      const has = String(activeSession.responses[qId] || "").trim() !== "";
      activeSession.statuses[qId] = has ? "ans-marked" : "marked";
      persistSession();
      renderPalette();
      if (activeSession.currentIdx < activeSession.qIds.length - 1) goRelative(1);
    });
    $("btnClearResp").addEventListener("click", () => {
      setResponseValue("");
      renderCurrentQuestion();
    });
    $("btnCheckInstant").addEventListener("click", () => {
      const qId = activeSession.qIds[activeSession.currentIdx];
      const q = qById.get(qId);
      const fb = $("instantFeedback");
      const key = getEffectiveKey(q);
      if (!key) {
        fb.className = "instant-feedback info";
        fb.textContent = "No official answer key embedded for this question. Import a JSON key anytime from the top bar.";
        return;
      }
      const g = gradeQuestion(q, activeSession.responses[qId], null);
      if (g.status === "correct") {
        fb.className = "instant-feedback ok";
        fb.textContent = `✓ Correct! Official Key: ${key.answer} (+${g.award.toFixed(2)} marks)`;
      } else if (g.status === "wrong") {
        fb.className = "instant-feedback bad";
        fb.textContent = `✗ Incorrect. Official Key: ${key.answer} (${g.award.toFixed(2)} marks)`;
      } else {
        fb.className = "instant-feedback info";
        fb.textContent = `Official Key: ${key.answer}`;
      }
    });

    // Submit modal
    $("btnSubmitExam").addEventListener("click", openSubmitModal);
    $("btnSubmitSide").addEventListener("click", openSubmitModal);
    $("btnCancelSubmit").addEventListener("click", () => $("submitModal").classList.add("hidden"));
    $("btnKeepGoing").addEventListener("click", () => $("submitModal").classList.add("hidden"));
    $("btnConfirmSubmit").addEventListener("click", finishExam);

    // Results buttons
    $("btnResultHome").addEventListener("click", () => { showView("home"); switchHomeTab("builder"); });
    $("btnStartNewSession").addEventListener("click", () => {
      const n = lastResult ? lastResult.qIds.length : 20;
      const keyedPool = RAW.questions.filter((q) => !!getEffectiveKey(q));
      const newSeed = randomSeedCode();
      const qs = n >= 60 ? buildBlueprintMock(keyedPool, newSeed) : shuffleArray(keyedPool, newSeed).slice(0, Math.min(n, keyedPool.length));
      startExam({
        title: `New Shuffled Session (${qs.length} Qs)`,
        questions: qs,
        shuffle: true,
        seed: newSeed,
        timerMode: "countdown",
        minutes: n >= 60 ? 180 : Math.max(15, Math.round(qs.length * 2.25)),
        showSource: false,
        groupSections: false,
      });
    });
    $("btnPrintResult").addEventListener("click", () => window.print());
    $("btnNewShuffle").addEventListener("click", () => {
      const qs = lastResult.qIds.map((id) => qById.get(id)).filter(Boolean);
      startExam({ title: lastResult.title, questions: qs, shuffle: true, seed: randomSeedCode(), timerMode: "countdown", minutes: Math.round(qs.length * 2.5), showSource: false });
    });
    $("btnRetryWrong").addEventListener("click", () => {
      const qs = lastResult.qIds.filter((id) => gradeQuestion(qById.get(id), lastResult.responses[id], (lastResult.manualGrades || {})[id]).status === "wrong").map((id) => qById.get(id));
      startExam({ title: "Retry Wrong Questions", questions: qs, shuffle: true, seed: randomSeedCode(), timerMode: "practice", minutes: 45, showSource: true });
    });
    $("btnExportResult").addEventListener("click", () => {
      const blob = new Blob([JSON.stringify(lastResult, null, 2)], { type: "application/json" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `gate-cs-result-${lastResult.seed}.json`;
      a.click();
    });
    $("reviewFilters").querySelectorAll(".rf-btn").forEach((b) => {
      b.addEventListener("click", () => {
        $("reviewFilters").querySelectorAll(".rf-btn").forEach((x) => x.classList.toggle("active", x === b));
        renderReviewList(b.dataset.rf);
      });
    });

    // Calculator
    $("btnToggleCalc").addEventListener("click", () => $("calcModal").classList.toggle("hidden"));
    $("btnCloseCalc").addEventListener("click", () => $("calcModal").classList.add("hidden"));
    $("calcAngleMode").addEventListener("click", () => {
      calc.angle = calc.angle === "DEG" ? "RAD" : "DEG";
      updateCalcUI();
    });
    $("calcModal").querySelectorAll("[data-c]").forEach((b) => {
      b.addEventListener("click", () => handleCalcKey(b.dataset.c));
    });
    makeCalcDraggable();

    // Custom Key Import Modal
    $("btnImportKeyOpen").addEventListener("click", () => {
      updateStats();
      $("keyModal").classList.remove("hidden");
    });
    $("btnCloseKeyModal").addEventListener("click", () => $("keyModal").classList.add("hidden"));
    $("keyFileInput").addEventListener("change", (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      f.text().then((t) => { $("keyJsonText").value = t; });
    });
    $("btnSaveCustomKeys").addEventListener("click", () => {
      try {
        const parsed = JSON.parse($("keyJsonText").value.trim());
        if (!parsed || typeof parsed !== "object") throw new Error("Must be a JSON object");
        customKeys = { ...customKeys, ...parsed };
        saveJSON(STORE.customKeys, customKeys);
        updateStats();
        renderPaperChips();
        renderPapersGrid();
        $("keyModal").classList.add("hidden");
        toast(`Saved ${Object.keys(parsed).length} custom answer keys!`);
      } catch (err) {
        toast("Invalid JSON: " + err.message);
      }
    });
    $("btnClearCustomKeys").addEventListener("click", () => {
      customKeys = {};
      saveJSON(STORE.customKeys, customKeys);
      updateStats();
      renderPaperChips();
      renderPapersGrid();
      toast("Custom keys cleared");
    });

    // Keyboard shortcuts during exam
    document.addEventListener("keydown", (e) => {
      if (!activeSession || $("viewExam").classList.contains("hidden")) return;
      if (!$("submitModal").classList.contains("hidden") || !$("lightbox").classList.contains("hidden")) {
        if (e.key === "Escape") {
          $("submitModal").classList.add("hidden");
          $("lightbox").classList.add("hidden");
        }
        return;
      }
      const tag = document.activeElement?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") {
        if (e.key === "Enter" && document.activeElement.id === "natInput") {
          e.preventDefault();
          goRelative(1);
        }
        return;
      }
      const q = qById.get(activeSession.qIds[activeSession.currentIdx]);
      const rtype = q ? getActiveQType(q) : "MCQ";
      const k = e.key.toUpperCase();
      if (e.key === "ArrowRight") { e.preventDefault(); goRelative(1); }
      else if (e.key === "ArrowLeft") { e.preventDefault(); goRelative(-1); }
      else if (k === "M") { $("btnMarkReview").click(); }
      else if (k === "B") { $("btnBookmarkQ").click(); }
      else if (k === "C") { $("btnToggleCalc").click(); }
      else if (k === "ESCAPE") { $("calcModal").classList.add("hidden"); }
      else if ((rtype === "MCQ" || rtype === "MSQ") && ["A", "B", "C", "D", "1", "2", "3", "4"].includes(k)) {
        const letter = { "1": "A", "2": "B", "3": "C", "4": "D" }[k] || k;
        const container = rtype === "MCQ" ? $("respMCQ") : $("respMSQ");
        container.querySelector(`[data-opt="${letter}"]`)?.click();
      }
    });
  }

  document.addEventListener("DOMContentLoaded", init);
})();
