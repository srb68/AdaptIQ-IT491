/**
 * AdaptIQ — UI Module (ui.js)
 * Owns: screen transitions, chart rendering, overlay management,
 *       metric updates, event log, calibration animation, session timer.
 *
 * Depends on: Bus (global), Chart.js (CDN)
 * Does NOT depend on sensors.js or brain.js — communicates via Bus events.
 */

window.AdaptIQ_UI = (() => {
  'use strict';

  // ============================================================
  // THEME
  // ============================================================
  // Reads a CSS custom property's live computed value so Canvas 2D drawing
  // (which can't use var() directly) stays in sync with the active theme.
  function getThemeVar(name, fallback) {
    const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return v || fallback;
  }

  // ============================================================
  // STATE
  // ============================================================
  const state = {
    currentScreen: 'profile',
    profile: null,
    sessionStart: null,
    sessionTimerInterval: null,
    engagementTimerInterval: null,
    sessionSeconds: 0,
    engagedSeconds: 0,
    lastFaceTime: 0,
    scores: { eyeContact: 0, headStability: 0, vocalConfidence: 0, speechClarity: 0, overall: 0, grade: '—' },
    metrics: { gds: 0, osr: 0, hpd: 0, et: 0, ves: 0, pvs: 0, silr: 0, sr: 0, bra: 0, ces: 0 },
    faceDetected: false,
    calibrationStages: { face: 'pending', gaze: 'pending', audio: 'pending' },
    flags: [],
    flagTimers: [],
    intervention: { active: false, timer: null, progressTimer: null },
    eventLog: [],
    charts: {},
    dashboardInitialized: false,
    sparkBuffers: { gds: [], hpd: [], ves: [], ces: [], silr: [] },
    maxSparkPoints: 40,
    mode: 'simple',
    // New: per-question tracking
    questionIndex: 0,
    questionSnapshots: Array.from({ length: 30 }, () => ({
      eyeContact: 0, headStability: 0, vocalConfidence: 0, speechClarity: 0, samples: 0, claritySamples: 0
    })),
    // Timestamp each question became active, so transcript segments (Phase 5)
    // can be sliced by time range and attributed to the right question.
    questionStartTimes: {},
    coachBuffer: '',
  };

  // ============================================================
  // SCREEN MANAGEMENT
  // ============================================================
  function showScreen(id) {
    document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
    const target = document.getElementById(`screen-${id}`);
    if (target) target.classList.add('active');
    state.currentScreen = id;
  }

  // ============================================================
  // PROFILE SELECTION SCREEN
  // ============================================================
  // Cards themselves are multi-select toggles (owned by the inline script in
  // index.html that also drives the cosmetic account-dropdown label — that's
  // the only place that toggles `.selected`, so this only reads the result).
  // Navigation happens once via the Continue button, which the inline setup
  // wizard script also listens on to reset its own step state.
  const WEAKNESS_LABELS = {
    stuttering: 'Stuttering', eye_contact: 'Eye Contact', distraction: 'Distraction',
    speaking_too_fast: 'Speaking Fast', anxiety: 'Anxiety',
  };

  function initProfileScreen() {
    document.getElementById('weakness-continue-btn')?.addEventListener('click', () => {
      const weaknesses = [...document.querySelectorAll('#weakness-picker .profile-card.selected')]
        .map(c => c.dataset.weakness);
      if (!weaknesses.length) return;

      const label = weaknesses.map(w => WEAKNESS_LABELS[w] || w).join(' + ');
      state.profile = label;
      document.getElementById('topbar-profile-label').textContent = label.toUpperCase();
      Bus.emit('profile:selected', { weaknesses, label });
      addEventLog('info', `Struggles selected: <strong>${label.toUpperCase()}</strong>`);
      showScreen('setup');
    });
  }

  // ============================================================
  // SESSION MANAGEMENT
  // ============================================================
  function startSession() {
    state.sessionAuthPaused = false;
    state.sessionStart = Date.now();
    state.sessionSeconds = 0;
    updateTimer();
    state.engagedSeconds = 0;
    state.lastFaceTime = 0;
    initDashboard();
    Bus.emit('session:started', {});

    // Show "Warming up…" pill and auto-dismiss after 8s
    const warmupPill = document.getElementById('warmup-pill');
    if (warmupPill) {
      warmupPill.style.opacity = '1';
      setTimeout(() => { warmupPill.style.opacity = '0'; }, 8000);
    }

state.sessionTimerInterval = setInterval(() => {
  if (!state.sessionAuthPaused) {
    state.sessionSeconds++;
    updateTimer();
  }
}, 1000);

    // Engagement Time: count seconds where a face was actively detected
    state.engagementTimerInterval = setInterval(() => {
      if (state.lastFaceTime && Date.now() - state.lastFaceTime < 2000) {
        state.engagedSeconds++;
        updateMetricValue('metric-et', state.engagedSeconds, 0);
      }
    }, 1000);


    addEventLog('info', `Session started · Profile: <strong>${(state.profile || 'default').toUpperCase()}</strong>`);
  }

  // Listen once for authentication interruptions.
  window.addEventListener("adaptiq:practice-auth-paused", () => {
    state.sessionAuthPaused = true;
  });

  window.addEventListener("adaptiq:practice-auth-restored", () => {
    state.sessionAuthPaused = false;
  });

  function updateTimer() {
    const el = document.getElementById('session-timer');
    if (!el) return;
    const m = String(Math.floor(state.sessionSeconds / 60)).padStart(2, '0');
    const s = String(state.sessionSeconds % 60).padStart(2, '0');
    el.textContent = `${m}:${s}`;
  }

  function formatTime() {
    const m = String(Math.floor(state.sessionSeconds / 60)).padStart(2, '0');
    const s = String(state.sessionSeconds % 60).padStart(2, '0');
    return `${m}:${s}`;
  }

  function endSession() {
    clearInterval(state.sessionTimerInterval);
    clearInterval(state.engagementTimerInterval);

    // Build summary from current scores
    showSummary({
      eyeContact:      state.scores.eyeContact,
      headStability:   state.scores.headStability,
      vocalConfidence: state.scores.vocalConfidence,
      speechClarity:   state.scores.speechClarity,
      overall:         state.scores.overall,
      grade:           state.scores.grade,
    });
  }

  // ============================================================
  // DASHBOARD INIT
  // ============================================================
  function initDashboard() {
    initScoreRing();
    initVideoFeed();
    for (const [key, chart] of Object.entries(state.charts)) {
      state.sparkBuffers[key].length = 0;
      if (!chart) continue;
      chart.data.labels = [];
      chart.data.datasets[0].data = [];
      chart.update('none');
    }
    setMode('simple');
    if (state.dashboardInitialized) return;
    initSparklines();

    // Mic toggle
    const btnMic = document.getElementById('btn-mic-toggle');
    if (btnMic) {
      btnMic.onclick = () => {
        const icon = document.getElementById('mic-icon');
        const muted = btnMic.classList.toggle('muted');
        if (icon) icon.className = muted ? 'ti ti-microphone-off' : 'ti ti-microphone';
        // Mute/unmute the media stream if available
        const video = document.getElementById('video-feed');
        if (video && video.srcObject) {
          video.srcObject.getAudioTracks().forEach(t => { t.enabled = !muted; });
        }
        Bus.emit('microphone:changed', { muted });
      };
    }

    // Camera toggle
    const btnCam = document.getElementById('btn-cam-toggle');
    if (btnCam) {
      btnCam.addEventListener('click', () => {
        const icon = document.getElementById('cam-icon');
        const hidden = btnCam.classList.toggle('muted');
        if (icon) icon.className = hidden ? 'ti ti-video-off' : 'ti ti-video';
        const video = document.getElementById('video-feed');
        if (video && video.srcObject) {
          video.srcObject.getVideoTracks().forEach(t => { t.enabled = !hidden; });
        }
        if (video) video.style.opacity = hidden ? '0' : '1';
      });
    }

    // Track question index for per-question snapshots. QuestionManager emits
    // this on EVERY navigation path (buttons, arrow keys, programmatic reset),
    // so the snapshot index can no longer desync from the displayed question.
    if (typeof Bus !== 'undefined') {
      Bus.on('question:changed', ({ index }) => {
        state.questionIndex = Math.max(0, Math.min(state.questionSnapshots.length - 1, index || 0));
        if (state.questionStartTimes[state.questionIndex] === undefined) {
          state.questionStartTimes[state.questionIndex] = Date.now();
        }
      });
    }

    // Mode toggle pill buttons (legacy)
    const btnSimple = document.getElementById('mode-btn-simple');
    const btnTech   = document.getElementById('mode-btn-technical');
    if (btnSimple) btnSimple.addEventListener('click', () => setMode('simple'));
    if (btnTech)   btnTech.addEventListener('click',   () => setMode('technical'));

    const modeToggle = document.getElementById('mode-toggle');
    if (modeToggle) {
      modeToggle.addEventListener('change', (e) => {
        setMode(e.target.checked ? 'technical' : 'simple');
      });
    }

    const apiKeyInput = document.getElementById('api-key-input');
    const apiKey = apiKeyInput ? apiKeyInput.value.trim() : '';
    updateSensorDot('ai', apiKey ? 'active' : 'inactive',
      apiKey ? 'AI ready' : 'AI offline — enter API key');

    initPanelToggles();
    initCameraViewModes();
    initLayoutModes();
    initCanvasResizeSync();
    initHelpButton();
    initCodeSandbox();
    state.dashboardInitialized = true;
  }

  // ============================================================
  // PANEL TOGGLE LOGIC
  // ============================================================
  function initPanelToggles() {
    const panelMap = {
      coach:   { btn: 'btn-coach',   panel: 'panel-coach' },
      score:   { btn: 'btn-score',   panel: 'panel-score' },
      signals: { btn: 'btn-signals', panel: 'panel-signals' },
      code:    { btn: 'btn-code',    panel: 'panel-code' },
    };

    function closeAll() {
      Object.values(panelMap).forEach(({ btn, panel }) => {
        document.getElementById(panel)?.classList.remove('visible');
        document.getElementById(btn)?.classList.remove('active');
      });
    }

    Object.entries(panelMap).forEach(([key, { btn, panel }]) => {
      const btnEl   = document.getElementById(btn);
      const panelEl = document.getElementById(panel);
      if (!btnEl || !panelEl) return;

      btnEl.addEventListener('click', () => {
        const isOpen = panelEl.classList.contains('visible');
        closeAll();
        if (!isOpen) {
          panelEl.classList.add('visible');
          btnEl.classList.add('active');
          if (key === 'code') initMonacoEditor();
        }
      });

      // Close button inside panel
      panelEl.querySelector('.overlay-panel-close')?.addEventListener('click', closeAll);
    });
  }

  // ============================================================
  // CODE SANDBOX (technical questions — Monaco editor, Phase 9)
  // ============================================================
  let monacoEditorInstance = null;
  let monacoLoader = null;

  // Loaded lazily on first open — Monaco is heavy and most sessions never
  // hit a technical question.
  async function initMonacoEditor() {
    if (monacoEditorInstance || monacoLoader) return;
    const vsPath = 'https://cdn.jsdelivr.net/npm/monaco-editor@0.45.0/min/vs';
    // Clerk's browser bundle must initialize before Monaco registers AMD globals.
    monacoLoader = Promise.resolve(window.AdaptIQAuthReady).then(() => new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = `${vsPath}/loader.js`;
      script.onload = resolve;
      script.onerror = () => reject(new Error('Could not load Monaco'));
      document.head.appendChild(script);
    }));
    try {
      await monacoLoader;
    } catch (error) {
      monacoLoader = null;
      console.warn('[Code Sandbox] Editor unavailable:', error);
      return;
    }

    require.config({ paths: { vs: vsPath } });
    require(['vs/editor/editor.main'], () => {
      const container = document.getElementById('monaco-editor-container');
      if (!container || monacoEditorInstance) return;
      monacoEditorInstance = monaco.editor.create(container, {
        value: '// Write your solution here\n',
        language: 'javascript',
        theme: document.documentElement.getAttribute('data-theme') === 'light' ? 'vs' : 'vs-dark',
        automaticLayout: true,
        minimap: { enabled: false },
        fontSize: 13,
      });

      document.getElementById('code-language-select')?.addEventListener('change', (e) => {
        monaco.editor.setModelLanguage(monacoEditorInstance.getModel(), e.target.value);
      });
    }, error => {
      monacoLoader = null;
      console.warn('[Code Sandbox] Editor unavailable:', error);
    });
  }

  // Shows/hides the Code panel toggle based on whether the active question
  // is a technical/coding question, and auto-opens the panel when arriving
  // on one so the editor is immediately visible.
  function updateCodePanelVisibility(qData) {
    const btn = document.getElementById('btn-code');
    if (!btn) return;
    const isTechnical = qData && qData.cat === 'Technical';
    btn.style.display = isTechnical ? '' : 'none';
    if (isTechnical) {
      document.getElementById('panel-code')?.classList.add('visible');
      btn.classList.add('active');
      initMonacoEditor();
    } else {
      document.getElementById('panel-code')?.classList.remove('visible');
      btn.classList.remove('active');
    }
  }

  // Sends the current editor contents to a server-side execution sandbox.
  // No backend exists yet (Firebase Functions doesn't suit arbitrary code
  // execution) — this is the wired submission path, ready to point at real
  // infra. It fails gracefully with a clear message rather than a silent
  // console error, and the result shape it expects
  // ({ passed, total, timeComplexity, spaceComplexity }) is what a future
  // backend should return so renderSandboxResult() needs no changes.
  async function submitCode() {
    const resultsEl = document.getElementById('code-results');
    const submitBtn = document.getElementById('btn-submit-code');
    if (!resultsEl || !monacoEditorInstance) return;

    const code     = monacoEditorInstance.getValue();
    const language = document.getElementById('code-language-select')?.value || 'javascript';
    const qm       = window.QuestionManager;
    const qData    = qm ? qm.get(state.questionIndex) : null;

    resultsEl.textContent = 'Submitting…';
    if (submitBtn) submitBtn.disabled = true;

    try {
      const resp = await fetch('/api/sandbox/execute', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code, language, question: qData?.q || '' }),
      });
      if (!resp.ok) throw new Error(`Sandbox returned HTTP ${resp.status}`);
      const result = await resp.json();
      renderSandboxResult(result);
      if (typeof Bus !== 'undefined') Bus.emit('sandbox:result', result);
    } catch (err) {
      console.warn('[Sandbox] execution backend not configured yet:', err.message);
      resultsEl.innerHTML = '<span style="color:var(--red)">⚠ Code execution backend isn\'t configured yet — this editor and submission flow are wired and ready for when it is.</span>';
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  }

  function renderSandboxResult(result) {
    const resultsEl = document.getElementById('code-results');
    if (!resultsEl || !result) return;
    const { passed, total, timeComplexity, spaceComplexity } = result;
    const passColor = passed === total ? 'var(--green)' : 'var(--yellow)';
    resultsEl.innerHTML =
      `<span style="color:${passColor}">${passed}/${total} tests passed</span>` +
      (timeComplexity ? ` · O(${timeComplexity}) time` : '') +
      (spaceComplexity ? ` · O(${spaceComplexity}) space` : '');
  }

  function initCodeSandbox() {
    document.getElementById('btn-submit-code')?.addEventListener('click', submitCode);
    if (typeof Bus !== 'undefined') {
      Bus.on('question:changed', ({ index }) => {
        const qm = window.QuestionManager;
        const qData = qm ? qm.get(index) : null;
        updateCodePanelVisibility(qData);
      });
    }
  }

  // ============================================================
  // CAMERA VIEW MODES
  // ============================================================
  function initCameraViewModes() {
    const container     = document.getElementById('video-container');
    const btnDefault    = document.getElementById('cam-btn-default');
    const btnMinimized  = document.getElementById('cam-btn-minimized');
    const btnFullscreen = document.getElementById('cam-btn-fullscreen');
    if (!container || !btnDefault) return;

    function setViewMode(mode) {
      container.className = 'video-container' + (mode === 'default' ? '' : ' cam-' + mode);
      [btnDefault, btnMinimized, btnFullscreen].forEach(b => b && b.classList.remove('active'));
      const activeBtn = { default: btnDefault, minimized: btnMinimized, fullscreen: btnFullscreen }[mode];
      if (activeBtn) activeBtn.classList.add('active');

      if (mode !== 'minimized') {
        container.style.cssText = '';
      }
    }

    btnDefault    && btnDefault.addEventListener('click',    () => setViewMode('default'));
    btnMinimized  && btnMinimized.addEventListener('click',  () => setViewMode('minimized'));
    btnFullscreen && btnFullscreen.addEventListener('click', () => setViewMode('fullscreen'));

    // Drag for minimized PiP
    let dragging = false, dragOffX = 0, dragOffY = 0;

    container.addEventListener('mousedown', (e) => {
      if (!container.classList.contains('cam-minimized')) return;
      if (e.target.closest('.cam-mode-toggle')) return;
      dragging = true;
      const rect = container.getBoundingClientRect();
      dragOffX = e.clientX - rect.left;
      dragOffY = e.clientY - rect.top;
      e.preventDefault();
    });

    document.addEventListener('mousemove', (e) => {
      if (!dragging) return;
      container.style.left   = (e.clientX - dragOffX) + 'px';
      container.style.top    = (e.clientY - dragOffY) + 'px';
      container.style.right  = 'auto';
      container.style.bottom = 'auto';
    });

    document.addEventListener('mouseup', () => { dragging = false; });
  }

  // ============================================================
  // ON-DEMAND HELP
  // ============================================================
  // ui.js stays decoupled from brain.js/sensors.js — it only knows the
  // current question, and emits a Bus event so the integration layer
  // (which already owns AudioEngine/ClaudeClient/the active profile) can
  // gather transcript context and call the LLM.
  function initHelpButton() {
    const btn = document.getElementById('btn-help');
    if (!btn || typeof Bus === 'undefined') return;

    btn.addEventListener('click', () => {
      const qm = window.QuestionManager;
      const qData = qm ? qm.get(state.questionIndex) : null;
      const questionText = qData ? qData.q : (document.getElementById('question-text')?.textContent || '');

      // Surface the coach panel so the response is visible when it arrives
      document.getElementById('panel-coach')?.classList.add('visible');
      document.getElementById('btn-coach')?.classList.add('active');
      document.getElementById('panel-score')?.classList.remove('visible');
      document.getElementById('panel-signals')?.classList.remove('visible');
      document.getElementById('btn-score')?.classList.remove('active');
      document.getElementById('btn-signals')?.classList.remove('active');

      state.coachBuffer = '';
      updateCoachPanel('Thinking…', true);

      Bus.emit('help:requested', { questionText, questionIndex: state.questionIndex });
    });
  }

  // ============================================================
  // RESIZABLE LAYOUT (split / focus / pip)
  // ============================================================
  function initLayoutModes() {
    const dashMain = document.getElementById('dash-main');
    const toggle   = document.getElementById('layout-toggle');
    if (!dashMain || !toggle) return;

    toggle.querySelectorAll('.layout-toggle-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const layout = btn.dataset.layout;
        dashMain.classList.remove('layout-split', 'layout-focus', 'layout-pip');
        dashMain.classList.add(`layout-${layout}`);
        toggle.querySelectorAll('.layout-toggle-btn').forEach(b => b.classList.toggle('active', b === btn));
      });
    });
  }

  // ============================================================
  // CANVAS RESIZE SYNC
  // ============================================================
  // The face-mesh overlay canvas must stay pixel-aligned with the video
  // element even when the grid layout resizes it (split/focus/pip toggle,
  // or any other container resize) — not just on the next tracking frame.
  function initCanvasResizeSync() {
    const videoPanel = document.getElementById('video-panel');
    if (!videoPanel || typeof ResizeObserver === 'undefined') return;

    const observer = new ResizeObserver(() => {
      drawFaceOverlay(lastFaceData);
    });
    observer.observe(videoPanel);
  }

  // ============================================================
  // VIDEO FEED
  // ============================================================
  function initVideoFeed() {
    const video = document.getElementById('video-feed');
    if (!video) return;

    // Video stream is now provided by APP INIT (shared with AudioEngine)
    // Only request if not already set (for standalone testing)
    if (!video.srcObject && !window.SensorManager) {
      navigator.mediaDevices.getUserMedia({ video: { width: 1280, height: 720 }, audio: false })
        .then(stream => {
          video.srcObject = stream;
          updateSensorDot('camera', 'nominal', 'Camera active');
        })
        .catch(err => {
          console.warn('[AdaptIQ UI] Camera access denied:', err);
          updateVideoStatus(false);
          updateSensorDot('camera', 'error', 'Camera denied');
          updateSystemStatus('error', 'Camera access denied — please allow camera permission');
        });
    } else if (video.srcObject?.getVideoTracks().length) {
      updateSensorDot('camera', 'nominal', 'Camera active');
    }
  }

  function updateVideoStatus(detected) {
    state.faceDetected = detected;
    updateSensorDot('camera', detected ? 'active' : 'warning',
      detected ? 'Camera — face detected' : 'Camera — no face');
  }

  // ============================================================
  // FACE OVERLAY RENDERING
  // ============================================================
  let lastFaceData = null;

  function drawFaceOverlay(data) {
    const canvas = document.getElementById('face-overlay-canvas');
    const video  = document.getElementById('video-feed');
    if (!canvas || !video) return;

    if (data) lastFaceData = data;

    canvas.width  = video.videoWidth  || canvas.offsetWidth;
    canvas.height = video.videoHeight || canvas.offsetHeight;

    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    if (state.mode !== 'technical') return;
    if (!data || !data.bbox) return;

    const { x, y, width, height } = data.bbox;
    const W = canvas.width;
    const H = canvas.height;

    // Scale bbox to canvas size
    const sx = W / (video.videoWidth  || W);
    const sy = H / (video.videoHeight || H);
    const bx = x * sx, by = y * sy, bw = width * sx, bh = height * sy;

    // Overlay draws on top of the live camera feed, not the page chrome, so
    // it uses a dedicated accent var that's intentionally constant across
    // themes (must stay visible against a face, not the app background).
    const accentRgb = getThemeVar('--face-overlay-rgb', '0,229,255');

    // Face bounding box
    ctx.strokeStyle = `rgba(${accentRgb},0.7)`;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(bx, by, bw, bh);

    // Corner accents
    const cs = 12;
    ctx.strokeStyle = `rgb(${accentRgb})`;
    ctx.lineWidth = 2.5;
    [[bx, by], [bx + bw, by], [bx, by + bh], [bx + bw, by + bh]].forEach(([cx, cy], i) => {
      const dx = i % 2 === 0 ? 1 : -1;
      const dy = i < 2 ? 1 : -1;
      ctx.beginPath();
      ctx.moveTo(cx + dx * cs, cy); ctx.lineTo(cx, cy); ctx.lineTo(cx, cy + dy * cs);
      ctx.stroke();
    });

    // Landmarks
    if (data.landmarks && Array.isArray(data.landmarks)) {
      ctx.fillStyle = `rgba(${accentRgb},0.6)`;
      data.landmarks.forEach(pt => {
        ctx.beginPath();
        ctx.arc((pt.x || pt[0]) * sx, (pt.y || pt[1]) * sy, 1.5, 0, Math.PI * 2);
        ctx.fill();
      });
    }

    // Expression label
    if (data.expressions) {
      const top = Object.entries(data.expressions).sort((a, b) => b[1] - a[1])[0];
      if (top && top[1] > 0.4) {
        ctx.fillStyle = `rgba(${accentRgb},0.9)`;
        ctx.font = '11px JetBrains Mono, monospace';
        ctx.fillText(top[0].toUpperCase(), bx, by - 6);
      }
    }
  }

  // ============================================================
  // SPARKLINE CHARTS (Chart.js)
  // ============================================================
  function makeSparkline(canvasId, color) {
    const canvas = document.getElementById(canvasId);
    if (!canvas || typeof Chart === 'undefined') return null;
    return new Chart(canvas.getContext('2d'), {
      type: 'line',
      data: {
        labels: [],
        datasets: [{
          data: [],
          borderColor: color,
          borderWidth: 1.5,
          fill: true,
          backgroundColor: hexToRgba(color, 0.08),
          pointRadius: 0,
          tension: 0.4,
        }]
      },
      options: {
        responsive: false,
        animation: false,
        plugins: { legend: { display: false }, tooltip: { enabled: false } },
        scales: {
          x: { display: false },
          y: { display: false },
        },
        elements: { line: { borderCapStyle: 'round' } }
      }
    });
  }

  function hexToRgba(hex, alpha) {
    // Accepts CSS var names or hex
    if (hex.startsWith('var(')) {
      return `rgba(0,229,255,${alpha})`; // fallback
    }
    const r = parseInt(hex.slice(1, 3), 16);
    const g = parseInt(hex.slice(3, 5), 16);
    const b = parseInt(hex.slice(5, 7), 16);
    return `rgba(${r},${g},${b},${alpha})`;
  }

  function initSparklines() {
    state.charts.gds  = makeSparkline('spark-gds',  '#00e5ff');
    state.charts.hpd  = makeSparkline('spark-hpd',  '#ffb700');
    state.charts.ves  = makeSparkline('spark-ves',  '#a855f7');
    state.charts.ces  = makeSparkline('spark-ces',  '#ffb700');
    state.charts.silr = makeSparkline('spark-silr', '#00b4d8');
  }

  function pushSparkData(key, value) {
    const buf = state.sparkBuffers[key];
    if (!buf) return;
    buf.push(value);
    if (buf.length > state.maxSparkPoints) buf.shift();

    const chart = state.charts[key];
    if (!chart) return;
    chart.data.labels = buf.map((_, i) => i);
    chart.data.datasets[0].data = [...buf];
    chart.update('none');
  }

  // ============================================================
  // SCORE RING (Canvas-based donut)
  // ============================================================
  function initScoreRing() {
    updateScoreRing(0, '—');
  }

  function updateScoreRing(overall, grade) {
    const canvas = document.getElementById('score-ring-canvas');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const W = canvas.width, H = canvas.height;
    const cx = W / 2, cy = H / 2;
    const r = 40, lineW = 7;

    ctx.clearRect(0, 0, W, H);

    // Background track
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.strokeStyle = `rgba(${getThemeVar('--overlay-rgb', '255,255,255')},0.06)`;
    ctx.lineWidth = lineW;
    ctx.stroke();

    // Progress arc
    const pct = (overall || 0) / 100;
    const start = -Math.PI / 2;
    const end = start + pct * Math.PI * 2;

    const gradeColor = {
      'A': '#00ff88', 'A+': '#00ff88', 'A-': '#00ff88',
      'B': '#00e5ff', 'B+': '#00e5ff', 'B-': '#00e5ff',
      'C': '#ffb700', 'C+': '#ffb700', 'C-': '#ffb700',
      'D': '#ff3d5a', 'F': '#ff3d5a',
    }[grade] || '#00e5ff';

    if (pct > 0) {
      const grad = ctx.createLinearGradient(0, 0, W, H);
      grad.addColorStop(0, gradeColor);
      grad.addColorStop(1, '#a855f7');

      ctx.beginPath();
      ctx.arc(cx, cy, r, start, end);
      ctx.strokeStyle = grad;
      ctx.lineWidth = lineW;
      ctx.lineCap = 'round';
      ctx.stroke();
    }

    // Center values
    document.getElementById('score-overall').textContent = overall > 0 ? Math.round(overall) : '--';
    document.getElementById('score-grade').textContent   = grade || '—';
  }

  // ============================================================
  // METRIC UPDATES
  // ============================================================
  function animateValue(el, value, decimals = 0) {
    if (!el) return;
    const formatted = decimals > 0 ? value.toFixed(decimals) : Math.round(value).toString();
    if (el.dataset.lastVal === formatted) return;
    el.dataset.lastVal = formatted;
    el.classList.remove('value-update');
    void el.offsetWidth; // reflow
    el.classList.add('value-update');
    // Update only the text node, preserving the unit <span>
    const textNode = Array.from(el.childNodes).find(n => n.nodeType === Node.TEXT_NODE);
    if (textNode) textNode.textContent = formatted;
    else el.firstChild && (el.firstChild.textContent = formatted);
  }

  function setBarWidth(barId, pct) {
    const el = document.getElementById(barId);
    if (el) el.style.width = `${Math.min(100, Math.max(0, pct))}%`;
  }

  function updateSignal(data) {
    const m = state.metrics;
    if (data.gds   !== undefined) { m.gds   = data.gds;   pushSparkData('gds', data.gds); }
    if (data.osr   !== undefined) { m.osr   = data.osr;   }
    if (data.hpd   !== undefined) { m.hpd   = data.hpd;   pushSparkData('hpd', data.hpd); }
    if (data.et    !== undefined) { m.et    = data.et;    }
    if (data.ves   !== undefined) { m.ves   = data.ves;   pushSparkData('ves', data.ves); }
    if (data.pvs   !== undefined) { m.pvs   = data.pvs;   }
    if (data.silr  !== undefined) { m.silr  = data.silr;  pushSparkData('silr', data.silr); }
    if (data.sr    !== undefined) { m.sr    = data.sr;    }
    if (data.bra   !== undefined) { m.bra   = data.bra;   }
    if (data.ces   !== undefined) { m.ces   = data.ces;   pushSparkData('ces', data.ces); }

    renderMetrics();
    renderSignalsPanel();
  }

  function renderSignalsPanel() {
    const m = state.metrics;
    // Eye = 100 - off-screen ratio
    const eyeVal  = Math.round(Math.max(0, 100 - (m.osr || 0)));
    // Calm = 100 - emotional tension
    const calmVal = Math.round(Math.max(0, 100 - (m.et || 0)));
    // Voice = vocal presence (100 - silence ratio). VES was wrong here: it is
    // a spike detector that reads ~0 during normal steady speech.
    const voiceVal = Math.round(Math.max(0, Math.min(100, 100 - (m.silr || 0))));

    function setSignal(id, val) {
      const el = document.getElementById(id);
      if (!el) return;
      el.textContent = val;
      el.style.color = scoreColor(val);
    }
    setSignal('sig-eye',   eyeVal);
    setSignal('sig-calm',  calmVal);
    setSignal('sig-voice', voiceVal);
  }

  function renderMetrics() {
    const m = state.metrics;

    // Left panel
    updateMetricValue('metric-gds',  m.gds,  2);
    updateMetricValue('metric-hpd',  m.hpd,  1);
    updateMetricValue('metric-bra',  m.bra,  0);
    updateMetricValue('metric-ves',  m.ves,  2);
    updateMetricValue('metric-sr',   m.sr,   0);

    // Right panel
    updateMetricValue('metric-osr',  m.osr,  1);
    // metric-et is Engagement Time — updated by its own 1s interval in startSession, not from signal
    updateMetricValue('metric-ces',  m.ces,  2);
    updateMetricValue('metric-silr', m.silr, 2);
    updateMetricValue('metric-pvs',  m.pvs,  2);

    // Bar fills
    setBarWidth('bar-bra',  (m.bra / 30) * 100);   // norm 0-30 blinks/min
    setBarWidth('bar-sr',   (m.sr  / 200) * 100);  // norm 0-200 wpm
    setBarWidth('bar-osr',  m.osr);
    setBarWidth('bar-pvs',  (m.pvs / 2) * 100);    // norm 0-2
  }

  function updateMetricValue(id, value, decimals) {
    const el = document.getElementById(id);
    if (!el) return;
    const numStr = decimals > 0 ? (+value).toFixed(decimals) : Math.round(+value).toString();
    // Find the text node (before any unit span)
    const nodes = Array.from(el.childNodes);
    const textNode = nodes.find(n => n.nodeType === Node.TEXT_NODE);
    if (textNode) {
      if (textNode.textContent !== numStr) {
        textNode.textContent = numStr;
        el.classList.remove('value-update');
        void el.offsetWidth;
        el.classList.add('value-update');
      }
    } else {
      el.textContent = numStr;
    }
  }

  // ============================================================
  // FACE SIGNAL
  // ============================================================
  function handleFaceSignal(data) {
    if (!data) return;
    updateVideoStatus(true);

    // Track when face was last seen — used by the engagement time counter in startSession
    if (data.bbox) state.lastFaceTime = Date.now();
    if (data.hpd !== undefined) {
      updateMetricValue('metric-hpd', data.hpd, 1);
      pushSparkData('hpd', data.hpd);
    }
    if (data.bra !== undefined) {
      updateMetricValue('metric-bra', data.bra, 0);
      setBarWidth('bar-bra', (data.bra / 30) * 100);
    }

    drawFaceOverlay(data);
  }

  // ============================================================
  // GAZE SIGNAL
  // ============================================================
  function handleGazeSignal(data) {
    if (!data) return;
    if (data.gds !== undefined) {
      updateMetricValue('metric-gds', data.gds, 2);
      pushSparkData('gds', data.gds);
    }
    if (data.osr !== undefined) {
      updateMetricValue('metric-osr', data.osr, 1);
      setBarWidth('bar-osr', data.osr);
    }

    if (state.mode === 'technical' && data.x !== undefined && data.y !== undefined) {
      const dot = document.getElementById('gaze-dot');
      if (dot) {
        dot.style.display = 'block';
        dot.style.left = `${data.x}px`;
        dot.style.top = `${data.y}px`;
      }
    }
  }

  // ============================================================
  // SCORE COLOR HELPER
  // ============================================================
  function scoreColor(val) {
    if (val >= 75) return '#30d158';
    if (val >= 50) return '#ffd60a';
    return '#ff453a';
  }

  // Legacy no-ops kept for any external callers
  function hideIntervention() {}
  function handleIntervention(data) {
    if (!data) return;

    // Feed the Coach panel
    if (data.action === 'claude_response') {
      if (data.chunk !== undefined) {
        state.coachBuffer += data.chunk;
        updateCoachPanel(state.coachBuffer, false);
      }
      if (data.done) {
        if (!state.coachBuffer && data.message) state.coachBuffer = data.message;
        updateCoachPanel(state.coachBuffer, true);
        state.coachBuffer = '';
      }
    } else if (data.message) {
      updateCoachPanel(data.message, true);
    }

    console.log('[AdaptIQ Intervention]', data.action || 'adaptive break');
  }

  // ============================================================
  // MARKDOWN → HTML (lightweight, regex-based)
  // ============================================================
  // LLM responses default to markdown (headers, bullets, bold) even when
  // asked for plain text — this renders it instead of leaking raw
  // #/*/- characters into the UI.
  function escapeHtml(s) {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  function inlineMarkdown(s) {
    return s
      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
      .replace(/__(.+?)__/g, '<strong>$1</strong>')
      .replace(/\*(.+?)\*/g, '<em>$1</em>')
      .replace(/_(.+?)_/g, '<em>$1</em>');
  }

  function renderMarkdown(text) {
    if (!text) return '';
    const lines = escapeHtml(text).split('\n');
    let html = '';
    let inList = false;

    lines.forEach(line => {
      const trimmed = line.trim();
      const listMatch = trimmed.match(/^[*-]\s+(.*)$/);
      const headingMatch = trimmed.match(/^#{1,6}\s+(.*)$/);

      if (listMatch) {
        if (!inList) { html += '<ul>'; inList = true; }
        html += `<li>${inlineMarkdown(listMatch[1])}</li>`;
        return;
      }
      if (inList) { html += '</ul>'; inList = false; }

      if (headingMatch) {
        html += `<strong>${inlineMarkdown(headingMatch[1])}</strong><br>`;
      } else if (trimmed) {
        html += `${inlineMarkdown(trimmed)}<br>`;
      } else {
        html += '<br>';
      }
    });

    if (inList) html += '</ul>';
    return html;
  }

  function updateCoachPanel(text, final) {
    const el = document.getElementById('coach-tip-text');
    if (!el || !text) return;
    el.innerHTML = renderMarkdown(text) + (final ? '' : ' <span style="opacity:0.5">▌</span>');
  }

  // ============================================================
  // SCORES UPDATE
  // ============================================================
  function handleScoresUpdate(data) {
    if (!data) return;
    const { eyeContact, headStability, vocalConfidence, speechClarity, overall, grade } = data;

    state.scores = { eyeContact, headStability, vocalConfidence, speechClarity, overall, grade };

    updateScoreRing(overall, grade);

    // Legacy hidden breakdown
    const legacyVals = [
      ['score-eye',    'sbar-eye',    eyeContact],
      ['score-head',   'sbar-head',   headStability],
      ['score-vocal',  'sbar-vocal',  vocalConfidence],
      ['score-clarity','sbar-clarity', speechClarity],
    ];
    legacyVals.forEach(([scoreId, barId, val]) => {
      const scoreEl = document.getElementById(scoreId);
      const barEl   = document.getElementById(barId);
      if (scoreEl) scoreEl.textContent = Math.round(val || 0);
      if (barEl)   barEl.style.width = `${Math.min(100, val || 0)}%`;
    });

    // ── Score overlay panel ──
    const panelVals = [
      ['ps-eye',    'psb-eye',    eyeContact],
      ['ps-head',   'psb-head',   headStability],
      ['ps-vocal',  'psb-vocal',  vocalConfidence],
      ['ps-clarity','psb-clarity', speechClarity],
    ];
    panelVals.forEach(([valId, barId, val]) => {
      const valEl = document.getElementById(valId);
      const barEl = document.getElementById(barId);
      if (val == null) {
        // Speech recognition unavailable in this browser — show N/A, not a fake score
        if (valEl) { valEl.textContent = 'N/A'; valEl.style.color = 'rgba(255,255,255,0.3)'; }
        if (barEl) { barEl.style.width = '0%'; }
        return;
      }
      const v = Math.round(val || 0);
      const color = scoreColor(v);
      if (valEl) { valEl.textContent = v; valEl.style.color = color; }
      if (barEl) { barEl.style.width = `${v}%`; barEl.style.background = color; }
    });

    // ── Per-question snapshot (running average) ──
    const qi = state.questionIndex;
    if (qi >= 0 && qi < state.questionSnapshots.length) {
      const snap = state.questionSnapshots[qi];
      snap.samples++;
      const n = snap.samples;
      snap.eyeContact      += ((eyeContact      || 0) - snap.eyeContact)      / n;
      snap.headStability   += ((headStability   || 0) - snap.headStability)   / n;
      snap.vocalConfidence += ((vocalConfidence || 0) - snap.vocalConfidence) / n;
      if (speechClarity != null) {
        snap.claritySamples = (snap.claritySamples || 0) + 1;
        snap.speechClarity += (speechClarity - snap.speechClarity) / snap.claritySamples;
      }
    }

    console.log(`[AdaptIQ Scores] Overall: ${Math.round(overall)}% (${grade})`);
  }

  // ============================================================
  // CALIBRATION COMPLETE
  // ============================================================
  function handleCalibrationComplete(data) {
    // Calibration completes silently in background — dashboard is already showing
  }

  // ============================================================
  // EVENT LOG (dev-only — no longer rendered in the UI)
  // ============================================================
  function addEventLog(type, html) {
    const plain = html.replace(/<[^>]+>/g, '');
    console.log(`[AdaptIQ:${type}]`, plain);
  }

  // ============================================================
  // SESSION SUMMARY
  // ============================================================
  function renderSpeakingPace(summary) {
    const jsonDetails = document.getElementById('summary-analytics-json');
    const jsonContent = document.getElementById('summary-analytics-json-content');
    if (jsonDetails && jsonContent) {
      jsonDetails.open = false;
      jsonDetails.hidden = !summary;
      jsonContent.textContent = summary ? JSON.stringify(summary, null, 2) : '';
    }

    const status = document.getElementById('summary-pace-status');
    const list = document.getElementById('summary-pace-findings');
    const overall = document.getElementById('summary-overall-pace');
    if (overall) {
      overall.hidden = !Number.isFinite(summary?.overallWpm);
      overall.textContent = overall.hidden ? '' : `Overall rate: ${summary.overallWpm} words per minute, including pauses.`;
      if (!overall.hidden && summary.recognition?.error) {
        overall.textContent += ' Based on the words the browser captured.';
      }
    }
    if (!status || !list) return;
    list.replaceChildren();
    list.hidden = !summary?.findings.length;
    status.textContent = '';
    if (!summary) return;

    const paceFindings = summary.findings.filter(finding => finding.kind === 'pace');
    const paceStatus = summary.status === 'not enough data'
      ? 'We couldn’t measure enough of your speech to compare your pace.'
      : paceFindings.length
        ? 'Your pace changed in parts of this interview.'
        : 'Your pace was fairly steady in the parts we could measure.';
    const pauseTiming = Object.values(summary.pauseTimingByAnswer ?? {});
    const showReviewedReflection = window.ADAPTIQ_CONFIG?.showReviewedReflectionMessages === true;
    const pauseStatus = pauseTiming.includes('available')
      ? summary.findings.some(finding => finding.kind === 'pause')
        ? 'A pause is a normal part of speaking. The notes below point out longer gaps you can review.'
        : 'We didn’t hear any long gaps in the answers we could measure.'
      : 'We couldn’t measure pauses in this interview.';
    const evidence = summary.recognition;
    let recognitionStatus = '';
    if (evidence?.error === 'network') {
      recognitionStatus = 'A network error interrupted speech recognition. Some words and timing may be missing.';
    } else if (evidence?.error) {
      recognitionStatus = 'The browser reported a speech recognition error.';
    } else if (evidence && !evidence.supported) {
      recognitionStatus = 'This browser did not provide speech recognition.';
    } else if (evidence && evidence.recognizedWords === 0) {
      recognitionStatus = 'The browser did not recognize any words in this interview.';
    } else if (evidence && summary.status === 'not enough data') {
      recognitionStatus = `The browser recognized ${evidence.recognizedWords} words.`;
    } else if (summary.paceBasis === 'answer_duration') {
      recognitionStatus = 'Pace was compared across whole answers using their elapsed time.';
    }
    status.textContent = [recognitionStatus, paceStatus, pauseStatus].filter(Boolean).join(' ');

    const pausesByAnswer = new Map();
    for (const finding of summary.findings) {
      if (finding.kind !== 'pause') continue;
      const pauses = pausesByAnswer.get(finding.answerId) ?? [];
      pauses.push(finding);
      pausesByAnswer.set(finding.answerId, pauses);
    }

    for (const finding of summary.findings) {
      const seconds = Math.floor(finding.startMs / 1000);
      const time = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
      let note;
      if (showReviewedReflection && finding.message) {
        note = [finding.message, finding.suggestion].filter(Boolean).join(' ');
      } else if (finding.kind === 'pace') {
        note = finding.wpm > finding.baselineWpm
          ? 'You spoke faster here than in the rest of this interview. Try taking a breath between ideas.'
          : 'You spoke more slowly here than in the rest of this interview. Try saying the main point first, then adding one detail.';
      } else if (finding.kind === 'pause') {
        const pauses = pausesByAnswer.get(finding.answerId);
        if (pauses[0] !== finding) continue;
        const duration = Math.round((finding.endMs - finding.startMs) / 100) / 10;
        note = pauses.length > 1
          ? `There were ${pauses.length} long pauses in this answer. Try outlining two key points before you begin.`
          : `You paused for about ${duration} seconds in this answer.`;
      } else if (finding.kind === 'possible_restart') {
        note = 'You may have restarted a sentence here. It’s okay to take a moment and try again.';
      } else {
        continue;
      }
      const item = document.createElement('li');
      item.textContent = `${time} · Question ${Number(finding.questionId) + 1} · ${note}`;
      list.append(item);
    }
  }

  function practiceFeedback(summary) {
    const findings = summary?.findings ?? [];
    const questionLabel = ({ questionId }) => /^\d+$/.test(questionId) ? ` on question ${Number(questionId) + 1}` : '';
    const pace = findings.find(item => item.kind === 'pace');
    if (pace) {
      const faster = pace.wpm > pace.baselineWpm;
      return {
        observation: `One ${summary.paceBasis === 'answer_duration' ? 'answer' : 'part of an answer'}${questionLabel(pace)} was about ${Math.round(pace.wpm)} words per minute. Your comparison pace was ${Math.round(pace.baselineWpm)}.`,
        nextStep: faster
          ? 'Try that answer again and leave a brief beat between your main point and your example. See whether the transition feels easier to follow.'
          : 'Try that answer again with your main point in the first sentence. Then add one concrete example and see if the answer feels easier to deliver.',
      };
    }
    const pause = findings.find(item => item.kind === 'pause');
    if (pause) {
      const seconds = Math.round((pause.endMs - pause.startMs) / 100) / 10;
      return {
        observation: `There was a pause of about ${seconds} seconds between two parts of your answer${questionLabel(pause)}. Pauses can give you time to think.`,
        nextStep: 'Try the same question again. Take a moment to pick one example, then explain what you did and what happened.',
      };
    }
    const restart = findings.find(item => item.kind === 'possible_restart');
    if (restart) {
      return {
        observation: `You may have restarted a sentence${questionLabel(restart)}.`,
        nextStep: 'Try that answer again. If you lose your place, take a breath and restate the main point in one short sentence.',
      };
    }
    return {
      observation: summary?.status === 'ok'
        ? 'Your pace stayed within the comparison threshold in the parts we could measure.'
        : 'There wasn’t enough timed speech to identify changes in pace.',
      nextStep: 'Pick one question and answer it in three parts. Give your main point, share one specific example, and explain the result.',
    };
  }

  function showSummary(data, paceSummary) {
    showScreen('summary');
    renderSpeakingPace(paceSummary);
    const feedback = practiceFeedback(paceSummary);
    document.getElementById('summary-feedback-observation').textContent = feedback.observation;
    document.getElementById('summary-feedback-next-step').textContent = feedback.nextStep;
    const aiInsights = document.getElementById('summary-ai-insights');
    aiInsights.hidden = true;
    aiInsights.open = false;
    document.getElementById('summary-insights').textContent = '';

    document.getElementById('summary-grade').textContent    = data.grade || '—';
    document.getElementById('summary-subtitle').textContent =
      `Session ended · Profile: ${(state.profile || 'default').toUpperCase()} · Duration: ${formatTime()}`;

    document.getElementById('sum-overall').textContent = data.overall  ? Math.round(data.overall)  : '--';
    document.getElementById('sum-eye').textContent     = data.eyeContact    ? Math.round(data.eyeContact)    : '--';
    document.getElementById('sum-head').textContent    = data.headStability ? Math.round(data.headStability) : '--';
    document.getElementById('sum-vocal').textContent   = data.vocalConfidence ? Math.round(data.vocalConfidence) : '--';

    // Summary actions
    document.getElementById('btn-new-session').onclick = () => {
      state.profile = null;
      state.sessionSeconds = 0;
      state.questionIndex = 0;
      state.coachBuffer = '';
      state.questionSnapshots = Array.from({ length: 30 }, () => ({
        eyeContact: 0, headStability: 0, vocalConfidence: 0, speechClarity: 0, samples: 0, claritySamples: 0
      }));
      state.questionStartTimes = {};
      state.sparkBuffers = { gds: [], hpd: [], ves: [], ces: [], silr: [] };
      // Reset coach panel
      const coachTip = document.getElementById('coach-tip-text');
      if (coachTip) coachTip.innerHTML = '<em>Listening for cues…</em>';
      renderSpeakingPace(null);
      showScreen('profile');
    };

    document.getElementById('btn-export').onclick = exportReport;
  }

  async function exportReport() {
    const btn = document.getElementById('btn-export');
    if (btn) { btn.textContent = 'Generating…'; btn.disabled = true; }
    try {
      await generatePDF();
    } finally {
      if (btn) {
        btn.innerHTML = '<i class="ti ti-download"></i> Download PDF Report';
        btn.disabled = false;
      }
    }
  }

  // ============================================================
  // DETERMINISTIC REPORT TEMPLATES
  // ============================================================
  // Pre-authored feedback bands per metric — biometric commentary is fully
  // deterministic (no LLM, no latency/token cost) so a report is useful even
  // without an API key. The LLM (below) is reserved for judging what the
  // candidate actually SAID, which no biometric threshold can capture.
  const METRIC_TEMPLATES = {
    eyeContact: [
      { min: 80, text: 'Excellent eye contact — you stayed engaged with the camera throughout.' },
      { min: 60, text: 'Good eye contact overall, with some moments looking away.' },
      { min: 40, text: "Eye contact dipped several times — try anchoring back to the camera after checking notes." },
      { min: 0,  text: 'Eye contact was inconsistent — practice holding the camera\'s gaze for longer stretches.' },
    ],
    headStability: [
      { min: 80, text: 'Your head position was steady and composed.' },
      { min: 60, text: 'Mostly stable head position, with occasional movement.' },
      { min: 40, text: 'Noticeable head movement — this can read as distraction or nervousness.' },
      { min: 0,  text: 'Frequent head movement — try to settle into a stable position before answering.' },
    ],
    vocalConfidence: [
      { min: 80, text: 'Your voice carried strong, steady confidence.' },
      { min: 60, text: 'Generally confident vocal tone, with a few wavering moments.' },
      { min: 40, text: 'Your vocal tone showed some hesitation or strain.' },
      { min: 0,  text: 'Vocal confidence was low — pacing and breath control can help here.' },
    ],
    speechClarity: [
      { min: 80, text: 'Speech was clear and well-paced, with minimal filler words.' },
      { min: 60, text: 'Fairly clear speech with occasional filler words or pacing issues.' },
      { min: 40, text: 'Clarity was affected by filler words or speaking rate — slow down and pause more.' },
      { min: 0,  text: 'Speech clarity needs work — reduce filler words and moderate your pace.' },
    ],
  };

  function templateFor(metric, value) {
    const bands = METRIC_TEMPLATES[metric];
    const v = Math.round(value || 0);
    return (bands.find(b => v >= b.min) || bands[bands.length - 1]).text;
  }

  // Deterministic per-question paragraph: the metric furthest from "good"
  // (below 60) is the most actionable, so lead with that; otherwise lead
  // with the strongest metric so the note isn't uniformly generic.
  function deterministicNote(snap) {
    const metrics = ['eyeContact', 'headStability', 'vocalConfidence', 'speechClarity'];
    const weak = metrics.filter(m => (snap[m] || 0) < 60).sort((a, b) => (snap[a] || 0) - (snap[b] || 0));
    const lead = weak.length ? weak[0] : metrics.reduce((best, m) => (snap[m] || 0) > (snap[best] || 0) ? m : best, metrics[0]);
    return templateFor(lead, snap[lead]);
  }

  // Attributes transcript segments (Phase 5's structured array) to a question
  // by time range: from when that question became active until the next one did.
  function segmentsForQuestion(allSegments, qIndex, totalQuestions) {
    const start = state.questionStartTimes[qIndex];
    if (start === undefined) return [];
    let end = Infinity;
    for (let j = qIndex + 1; j < totalQuestions; j++) {
      if (state.questionStartTimes[j] !== undefined) { end = state.questionStartTimes[j]; break; }
    }
    return allSegments.filter(s => s.timestamp >= start && s.timestamp < end);
  }

  // ============================================================
  // PDF GENERATION
  // ============================================================
  async function generatePDF() {
    if (!window.jspdf) {
      console.warn('[PDF] jsPDF not loaded');
      return;
    }
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ unit: 'pt', format: 'letter' });

    const profile  = state.profile || 'default';
    const scores   = state.scores;
    const dateStr  = new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
    const duration = formatTime();
    const pageW    = doc.internal.pageSize.getWidth();
    const pageH    = doc.internal.pageSize.getHeight();
    const margin   = 40;
    const contentW = pageW - margin * 2;
    let y = margin;
    let pageNum = 1;

    function addFooter() {
      const fy = pageH - 20;
      doc.setDrawColor(200, 200, 200);
      doc.setLineWidth(0.5);
      doc.line(margin, fy - 8, pageW - margin, fy - 8);
      doc.setFontSize(8);
      doc.setTextColor(150, 150, 150);
      doc.setFont('helvetica', 'normal');
      doc.text('AdaptIQ — Adaptive Interview Intelligence', margin, fy);
      doc.text(`Page ${pageNum}`, pageW - margin, fy, { align: 'right' });
    }

    function newPage() {
      addFooter();
      doc.addPage();
      pageNum++;
      y = margin;
    }

    function checkBreak(needed) {
      if (y + needed > pageH - 40) newPage();
    }

    // ── Cover ──
    doc.setFontSize(32);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(41, 151, 255);
    doc.text('AdaptIQ', margin, y);
    y += 24;

    doc.setFontSize(14);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(120, 120, 120);
    doc.text('Session Report', margin, y);
    y += 14;

    doc.setFontSize(10);
    doc.setTextColor(100, 100, 100);
    doc.text(`${dateStr}  ·  Duration: ${duration}  ·  Profile: ${profile.toUpperCase()}`, margin, y);
    y += 10;

    doc.setDrawColor(200, 200, 200);
    doc.setLineWidth(0.5);
    doc.line(margin, y, pageW - margin, y);
    y += 16;

    // ── Overall Scores ──
    doc.setFontSize(12);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(50, 50, 50);
    doc.text('Overall Scores', margin, y);
    y += 12;

    [
      ['Eye Contact',       scores.eyeContact],
      ['Head Stability',    scores.headStability],
      ['Vocal Confidence',  scores.vocalConfidence],
      ['Clarity',           scores.speechClarity],
    ].forEach(([label, val]) => {
      const v = Math.round(val || 0);
      const rgb = v >= 75 ? [48, 209, 88] : v >= 50 ? [245, 166, 35] : [255, 69, 58];
      doc.setFontSize(10);
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(60, 60, 60);
      doc.text(label, margin + 8, y);
      doc.setTextColor(...rgb);
      doc.setFont('helvetica', 'bold');
      doc.text(`${v}`, pageW - margin, y, { align: 'right' });
      y += 8;
    });
    y += 10;

    doc.setDrawColor(200, 200, 200);
    doc.line(margin, y, pageW - margin, y);
    y += 16;

    // ── Deterministic biometric commentary (no LLM — always available) ──
    const deterministicNotes = {};
    state.questionSnapshots.forEach((s, i) => {
      if (s.samples > 0) deterministicNotes[i + 1] = deterministicNote(s);
    });

    // ── Qualitative answer-content feedback from Claude ──
    // Biometrics above are 100% deterministic; the LLM is reserved for the
    // one thing a threshold can't judge — what the candidate actually said.
    let contentNotes = {};
    const apiKey = document.getElementById('api-key-input')?.value?.trim();
    const qmForContent = window.QuestionManager;
    const totalForContent = qmForContent ? qmForContent.total : state.questionSnapshots.length;
    const allSegments = window.AudioEngine && AudioEngine.getTranscriptSegments
      ? AudioEngine.getTranscriptSegments()
      : [];

    if (apiKey && allSegments.length > 0) {
      const answers = state.questionSnapshots
        .map((s, i) => {
          if (s.samples === 0) return null;
          const answerText = segmentsForQuestion(allSegments, i, totalForContent).map(seg => seg.text).join(' ').trim();
          return answerText ? { q: i + 1, answer: answerText.slice(0, 800) } : null;
        })
        .filter(Boolean);

      if (answers.length > 0) {
        try {
          const resp = await fetch('https://api.anthropic.com/v1/messages', {
            method: 'POST',
            headers: {
              'x-api-key': apiKey,
              'anthropic-version': '2023-06-01',
              'content-type': 'application/json',
              'anthropic-dangerous-direct-browser-access': 'true',
            },
            body: JSON.stringify({
              model: 'claude-haiku-4-5',
              max_tokens: 2000,
              messages: [{
                role: 'user',
                content: `You are a supportive interview coach writing a session report for a neurodivergent job seeker (profile: ${profile}). Delivery metrics (eye contact, head stability, vocal confidence, clarity) are scored separately — your job is ONLY to judge the CONTENT of what they said below: did it answer the question, was it specific, was anything missing. Write 1-2 plain-English sentences per question. Be warm and never use jargon or acronyms.${(window.ResumeText || '') ? ` The candidate's resume is provided — where it helps, tie feedback to their real background (projects, jobs, skills) so it's concrete. Resume: "${window.ResumeText.slice(0, 3000)}".` : ''} Return a JSON array where each element has "q" (question number) and "note" fields only. Answers: ${JSON.stringify(answers)}`,
              }],
            }),
          });
          if (resp.ok) {
            const json = await resp.json();
            const text = json.content?.[0]?.text || '';
            const match = text.match(/\[[\s\S]*\]/);
            if (match) {
              JSON.parse(match[0]).forEach(item => { contentNotes[item.q] = item.note; });
            }
          }
        } catch (err) {
          console.warn('[PDF] Claude content notes failed:', err);
        }
      }
    }

    // ── Per-question breakdown ──
    doc.setFontSize(12);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(50, 50, 50);
    doc.text('Question-by-question Breakdown', margin, y);
    y += 14;

    const qm = window.QuestionManager;
    const total = qm ? qm.total : state.questionSnapshots.length;

    for (let i = 0; i < total; i++) {
      const snap  = state.questionSnapshots[i];
      if (!snap || snap.samples === 0) continue;

      const qData = qm ? qm.get(i) : null;
      const qText = qData ? `Q${i + 1}. ${qData.q}` : `Question ${i + 1}`;
      const { overall: overallQ, grade } = window.MetricsMath.overallScore({
        eyeContact:      snap.eyeContact,
        headStability:   snap.headStability,
        vocalConfidence: snap.vocalConfidence,
        speechClarity:   (snap.claritySamples || 0) > 0 ? snap.speechClarity : null,
      });

      checkBreak(60);

      // Question text + grade
      const lines = doc.splitTextToSize(qText, contentW - 30);
      doc.setFontSize(10);
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(50, 50, 50);
      doc.text(lines, margin, y);
      doc.setTextColor(41, 151, 255);
      doc.text(grade, pageW - margin, y, { align: 'right' });
      y += lines.length * 12 + 4;

      // Tags
      const tags = [];
      if (snap.eyeContact >= 75)     tags.push({ t: '✓ Good eye contact',       c: [48,209,88]  });
      if (snap.headStability >= 75)  tags.push({ t: '✓ Stable head position',    c: [48,209,88]  });
      if (snap.vocalConfidence >= 75)tags.push({ t: '✓ Strong vocal confidence', c: [48,209,88]  });
      if (snap.eyeContact < 50)      tags.push({ t: '⚠ Eye contact needs work',  c: [255,214,10] });
      if (snap.headStability < 50)   tags.push({ t: '⚠ Head movement detected',  c: [255,214,10] });
      if (snap.speechClarity < 50)   tags.push({ t: '✗ Speech clarity low',      c: [255,69,58]  });

      doc.setFontSize(8);
      doc.setFont('helvetica', 'normal');
      tags.forEach(({ t, c }) => {
        checkBreak(12);
        doc.setTextColor(...c);
        doc.text(t, margin + 8, y);
        y += 11;
      });

      // Deterministic delivery note (always available, no LLM)
      const deterministic = deterministicNotes[i + 1];
      if (deterministic) {
        checkBreak(20);
        doc.setFontSize(9);
        doc.setFont('helvetica', 'italic');
        doc.setTextColor(80, 80, 80);
        const noteLines = doc.splitTextToSize(deterministic, contentW - 8);
        checkBreak(noteLines.length * 11 + 4);
        doc.text(noteLines, margin + 8, y);
        y += noteLines.length * 11 + 4;
      }

      // LLM content note — judges what was actually said, not delivery
      const content = contentNotes[i + 1];
      if (content) {
        checkBreak(20);
        doc.setFontSize(9);
        doc.setFont('helvetica', 'italic');
        doc.setTextColor(41, 151, 255);
        const contentLines = doc.splitTextToSize(content, contentW - 8);
        checkBreak(contentLines.length * 11 + 4);
        doc.text(contentLines, margin + 8, y);
        y += contentLines.length * 11 + 4;
      }

      // Separator
      doc.setDrawColor(220, 220, 220);
      doc.setLineWidth(0.3);
      doc.line(margin, y, pageW - margin, y);
      y += 10;
    }

    addFooter();
    doc.save(`adaptiq-report-${new Date().toISOString().split('T')[0]}.pdf`);
  }

  // ============================================================
  // DISPLAY MODE
  // ============================================================
  function setMode(mode) {
    state.mode = mode;
    document.body.classList.toggle('mode-simple',    mode === 'simple');
    document.body.classList.toggle('mode-technical', mode === 'technical');

    // Hide gaze dot immediately when switching to simple
    if (mode === 'simple') {
      const dot = document.getElementById('gaze-dot');
      if (dot) dot.style.display = 'none';
    }

    // Pill toggle buttons (new design)
    const btnSimple = document.getElementById('mode-btn-simple');
    const btnTech   = document.getElementById('mode-btn-technical');
    if (btnSimple) btnSimple.classList.toggle('active', mode === 'simple');
    if (btnTech)   btnTech.classList.toggle('active',   mode === 'technical');

    // Legacy hidden checkbox
    const modeToggle = document.getElementById('mode-toggle');
    if (modeToggle) modeToggle.checked = (mode === 'technical');

    // Legacy hidden label spans (kept for any external code)
    const lblSimple    = document.getElementById('mode-label-simple');
    const lblTechnical = document.getElementById('mode-label-technical');
    if (lblSimple)    lblSimple.classList.toggle('active',    mode === 'simple');
    if (lblTechnical) lblTechnical.classList.toggle('active', mode === 'technical');
  }

  // ============================================================
  // SENSOR DOT UPDATES
  // ============================================================
  function updateSensorDot(id, dotState, message) {
    // dotState: 'inactive' | 'nominal' | 'active' | 'warning' | 'error'
    const dot = document.getElementById(`status-dot-${id}`);
    if (!dot) return;
    dot.className = `sensor-dot ${dotState}`;
    const tooltip = dot.querySelector('.sensor-dot-tooltip');
    if (tooltip && message) tooltip.textContent = message;
  }

  function updateSystemStatus(level, message) {
    // Map to sensor dot on the new design
    const stateMap = { nominal: 'nominal', warning: 'warning', error: 'error' };
    const dotState = stateMap[level] || 'inactive';
    const defaultMsg = level === 'nominal' ? 'All systems nominal'
                     : level === 'warning' ? 'Warning — degraded state'
                     : 'Error — check permissions';
    updateSensorDot('system', dotState, message || defaultMsg);

    // Backward compat: legacy status dot (may not exist in new HTML)
    const dot     = document.getElementById('system-status-dot');
    const tooltip = document.getElementById('ssd-tooltip-text');
    if (dot) dot.className = `system-status-dot status-${level}`;
    if (tooltip) tooltip.textContent = message || defaultMsg;
  }

  // ============================================================
  // BUS SUBSCRIPTIONS
  // ============================================================
  function attachBusListeners() {
    Bus.on('signal:update',         updateSignal);
    Bus.on('signal:face',           handleFaceSignal);
    Bus.on('signal:batch', ({ gaze, audio }) => {
      if (gaze) handleGazeSignal(gaze);
      if (audio) updateSensorDot('mic', 'active', 'Microphone active');
    });
    Bus.on('intervention:trigger',  handleIntervention);
    Bus.on('scores:update',         handleScoresUpdate);
    Bus.on('calibration:complete',  handleCalibrationComplete);
    Bus.on('models:loaded',         () => { /* models ready */ });
    Bus.on('session:end', (data) => {
      if (data && data.summary) {
        clearInterval(state.sessionTimerInterval);
        clearInterval(state.engagementTimerInterval);
        showSummary(data.summary.scores ?? data.summary, data.paceSummary);
      }
      else endSession();
    });
    Bus.on('session:debrief', ({ text }) => {
      if (state.currentScreen !== 'summary' || !text?.trim()) return;
      document.getElementById('summary-insights').textContent = text;
      document.getElementById('summary-ai-insights').hidden = false;
    });

    Bus.on('claude:ready', () => {
      updateSensorDot('ai', 'active', 'AI ready');
    });
    Bus.on('claude:error', (err) => {
      updateSensorDot('ai', 'error', err && err.message ? err.message : 'AI error');
    });
  }

  // ============================================================
  // KEYBOARD SHORTCUTS
  // ============================================================
  function initKeyboardShortcuts() {
    document.addEventListener('keydown', (e) => {
      if (e.key === 'g' && state.currentScreen === 'dashboard' && state.mode === 'technical') {
        const dot = document.getElementById('gaze-dot');
        if (dot) dot.style.display = dot.style.display === 'none' ? 'block' : 'none';
      }
    });
  }

  // ============================================================
  // PUBLIC INIT
  // ============================================================
  function init() {
    attachBusListeners();
    initProfileScreen();
    initKeyboardShortcuts();
  }

  // Expose a minimal public API for debugging/external use
  return {
    init,
    showScreen,
    startSession,
    addEventLog,
    handleIntervention,
    updateSignal,
    handleFaceSignal,
    handleGazeSignal,
    handleScoresUpdate,
    handleCalibrationComplete,
    setMode,
    updateSystemStatus,
    updateSensorDot,
  };

})();
