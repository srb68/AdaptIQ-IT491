// === ADAPTIQ METRICS VERIFICATION SUITE ===
// Runs with plain `node tests/metrics.test.js` — no dependencies.
// Tests the REAL production code: metrics-math.js is required directly, and
// the QuestionManager / InterviewScorecard blocks are extracted verbatim from
// app.html and executed in a sandboxed VM.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const MM = require('../metrics-math.js');
const html = fs.readFileSync(path.join(__dirname, '..', 'app.html'), 'utf8');

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { failed++; console.log(`  ✗ ${name}\n      ${e.message}`); }
}

// ───────────────────────────────────────────────────────────────
console.log('\n[1] Pitch detection (autocorrelation) — replaces fake "pitch" from spectral centroid');

function sine(freq, sampleRate = 48000, n = 2048, amp = 0.3) {
  const buf = new Float32Array(n);
  for (let i = 0; i < n; i++) buf[i] = amp * Math.sin(2 * Math.PI * freq * i / sampleRate);
  return buf;
}

test('detects 150 Hz tone within 5%', () => {
  const f0 = MM.autocorrelatePitch(sine(150), 48000);
  assert(f0 !== null && Math.abs(f0 - 150) / 150 < 0.05, `got ${f0}`);
});

test('detects 220 Hz tone within 5%', () => {
  const f0 = MM.autocorrelatePitch(sine(220), 48000);
  assert(f0 !== null && Math.abs(f0 - 220) / 220 < 0.05, `got ${f0}`);
});

test('avoids octave error (does not report 75 Hz for a 150 Hz tone)', () => {
  const f0 = MM.autocorrelatePitch(sine(150), 48000);
  assert(f0 > 120, `got ${f0} — subharmonic picked`);
});

test('returns null for white noise (unvoiced)', () => {
  const buf = new Float32Array(2048);
  let seed = 42; // deterministic LCG noise
  for (let i = 0; i < 2048; i++) { seed = (seed * 1103515245 + 12345) % 2147483648; buf[i] = (seed / 2147483648 - 0.5) * 0.4; }
  assert.strictEqual(MM.autocorrelatePitch(buf, 48000), null);
});

test('returns null for silence', () => {
  assert.strictEqual(MM.autocorrelatePitch(new Float32Array(2048), 48000), null);
});

test('pitch variability: monotone < natural < erratic', () => {
  const monotone = Array(20).fill(120);                                   // robotic
  const natural  = Array.from({ length: 20 }, (_, i) => 120 + 18 * Math.sin(i)); // normal prosody
  const erratic  = Array.from({ length: 20 }, (_, i) => i % 2 ? 90 : 250);       // wild swings
  const m = MM.pitchVariability(monotone), n = MM.pitchVariability(natural), e = MM.pitchVariability(erratic);
  assert(m < n && n < e, `monotone=${m} natural=${n} erratic=${e}`);
  assert.strictEqual(m, 0);
});

// ───────────────────────────────────────────────────────────────
console.log('\n[2] Speech rate — pauses no longer punished as "slow speech"');

test('thinking pause after a good answer is NOT penalised', () => {
  // 50 words spoken in 20s of actual speaking (=150 WPM), then 40s of silence.
  // Old formula: |50-135|/135*100 = 63% penalty. New: 150 WPM is in band → 0.
  const wpm = MM.computeWpm(50, 20);
  assert(Math.abs(wpm - 150) < 1, `wpm=${wpm}`);
  assert.strictEqual(MM.rateDeviation(wpm), 0);
});

test('genuinely slow speech IS penalised', () => {
  const wpm = MM.computeWpm(20, 30); // 40 WPM
  assert(MM.rateDeviation(wpm) > 50, `dev=${MM.rateDeviation(wpm)}`);
});

test('racing speech IS penalised', () => {
  const wpm = MM.computeWpm(120, 30); // 240 WPM
  assert(MM.rateDeviation(wpm) >= 50, `dev=${MM.rateDeviation(wpm)}`);
});

test('comfortable band (110–160 WPM) scores zero deviation', () => {
  for (const wpm of [110, 135, 160]) assert.strictEqual(MM.rateDeviation(wpm), 0, `wpm=${wpm}`);
});

test('no data → no penalty (null wpm)', () => {
  assert.strictEqual(MM.computeWpm(0, 60), null);
  assert.strictEqual(MM.computeWpm(10, 3), null); // <5s speaking = insufficient
  assert.strictEqual(MM.rateDeviation(null), 0);
});

// ───────────────────────────────────────────────────────────────
console.log('\n[3] Adaptive calibration — talking at session start no longer poisons baselines');

test('silence threshold tracks ambient floor even when user talks from second 0', () => {
  // 70% speech windows (RMS .15-.25), 30% ambient (.004) — old code calibrated
  // from the FIRST 5 samples which here are all speech.
  const samples = [];
  for (let i = 0; i < 60; i++) samples.push(i % 10 < 7 ? 0.15 + (i % 3) * 0.05 : 0.004);
  const th = MM.adaptiveSilenceThreshold(samples);
  assert(th >= 0.005 && th <= 0.02, `threshold=${th} escaped clamps`);
  assert(th < 0.15, 'speech would be classified as silence');
  assert(th > 0.004, 'ambient noise would be classified as speech');
});

test('blink threshold adapts to narrow eyes (low open EAR)', () => {
  const narrowEyes = Array(50).fill(0.22); // open-eye EAR below the old fixed 0.23!
  const th = MM.adaptiveEarThreshold(narrowEyes);
  assert(th < 0.22, `threshold=${th} — every open-eye frame would count as a blink`);
  assert(Math.abs(th - 0.72 * 0.22) < 1e-9);
});

test('blink threshold adapts to wide eyes', () => {
  const wideEyes = Array(50).fill(0.38);
  const th = MM.adaptiveEarThreshold(wideEyes);
  assert(th > 0.23, `threshold=${th} — half-blinks would be missed`);
});

test('blink threshold stays at default until enough data, and clamps', () => {
  assert.strictEqual(MM.adaptiveEarThreshold([0.3, 0.3]), 0.23);
  assert.strictEqual(MM.adaptiveEarThreshold(Array(50).fill(0.05)), 0.15);
  assert.strictEqual(MM.adaptiveEarThreshold(Array(50).fill(0.9)), 0.30);
});

// ───────────────────────────────────────────────────────────────
console.log('\n[4] Gaze head-pose compensation — head turn with eyes on screen ≠ looking away');

test('head turns, eyes counter-rotate to stay on screen → reads as ON screen', () => {
  // Head yaw shifts nose ratio by -0.1; fixating eyes counter-rotate the iris
  // by ≈ k*0.1 the other way. Compensated gaze ≈ 0 (centre).
  const irisDelta = +0.06;   // eyes rotated right-in-head to hold the screen
  const noseDelta = -0.1;    // head turned left
  const out = MM.compensateGaze(irisDelta, noseDelta, 0.6);
  assert(Math.abs(out) < Math.abs(irisDelta), `|${out}| should shrink vs |${irisDelta}|`);
});

test('head turns AND eyes follow (truly looking away) → still reads as OFF screen', () => {
  const irisDelta = 0;       // eyes centred in head
  const noseDelta = -0.15;   // head turned away
  const out = MM.compensateGaze(irisDelta, noseDelta, 0.6);
  assert(Math.abs(out) > 0.05, `compensated=${out} — look-away was erased`);
});

test('correction is clamped (extreme head pose cannot explode coordinates)', () => {
  assert(Math.abs(MM.compensateGaze(0, 10, 0.6)) <= 0.2);
});

// ───────────────────────────────────────────────────────────────
console.log('\n[5] Overall score — Firefox "free perfect Speech Clarity" hole closed');

test('null clarity is excluded and weights renormalised (NOT treated as 100)', () => {
  const base = { eyeContact: 60, headStability: 60, vocalConfidence: 60 };
  const withNull = MM.overallScore({ ...base, speechClarity: null });
  assert.strictEqual(Math.round(withNull.overall), 60, `got ${withNull.overall}`);
  // Old behaviour was effectively clarity=100 → 0.25*60+0.20*60+0.25*60+0.30*100 = 72
  const oldBug = MM.overallScore({ ...base, speechClarity: 100 });
  assert(withNull.overall < oldBug.overall, 'null must not score like a perfect 100');
});

test('with clarity present, weights match the original formula', () => {
  const { overall } = MM.overallScore({ eyeContact: 80, headStability: 70, vocalConfidence: 60, speechClarity: 90 });
  assert(Math.abs(overall - (80 * .25 + 70 * .20 + 60 * .25 + 90 * .30)) < 1e-9);
});

test('grade boundaries', () => {
  assert.strictEqual(MM.gradeFor(85), 'A');
  assert.strictEqual(MM.gradeFor(84.9), 'B');
  assert.strictEqual(MM.gradeFor(55), 'C');
  assert.strictEqual(MM.gradeFor(40), 'D');
  assert.strictEqual(MM.gradeFor(39), 'F');
});

// ───────────────────────────────────────────────────────────────
console.log('\n[6] QuestionManager (real code from app.html) — arrow-key desync bug');

function makeBus() {
  const events = [];
  const handlers = {};
  return {
    events,
    on(name, fn) { (handlers[name] = handlers[name] || []).push(fn); },
    off() {},
    emit(name, data) { events.push({ name, data }); (handlers[name] || []).forEach(fn => fn(data)); },
  };
}

function fakeEl() {
  return {
    textContent: '', disabled: false, innerHTML: '',
    addEventListener() {}, classList: { contains: () => true, add() {}, remove() {} },
  };
}

function loadQuestionManager(Bus) {
  const m = html.match(/window\.QuestionManager = \(\(\) => \{[\s\S]*?\}\)\(\);/);
  assert(m, 'QuestionManager block not found in app.html');
  const docListeners = {};
  const sandbox = {
    window: {}, Bus, console,
    document: {
      getElementById: () => fakeEl(),
      addEventListener: (name, fn) => { docListeners[name] = fn; },
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(m[0], sandbox);
  return { qm: sandbox.window.QuestionManager, docListeners };
}

test('next() emits question:changed with the new index', () => {
  const Bus = makeBus();
  const { qm } = loadQuestionManager(Bus);
  qm.init();
  qm.next();
  const ev = Bus.events.filter(e => e.name === 'question:changed').pop();
  assert(ev && ev.data.index === 1, JSON.stringify(ev));
});

test('ARROW-KEY navigation also emits question:changed (the desync bug)', () => {
  const Bus = makeBus();
  const { qm, docListeners } = loadQuestionManager(Bus);
  qm.init();
  assert(docListeners.keydown, 'keydown handler not registered');
  docListeners.keydown({ key: 'ArrowRight', target: { tagName: 'DIV' } });
  docListeners.keydown({ key: 'ArrowRight', target: { tagName: 'DIV' } });
  const ev = Bus.events.filter(e => e.name === 'question:changed').pop();
  assert(ev && ev.data.index === 2, `expected index 2, got ${JSON.stringify(ev)}`);
});

test('setQuestions() resets index and announces it', () => {
  const Bus = makeBus();
  const { qm } = loadQuestionManager(Bus);
  qm.init();
  qm.next(); qm.next();
  qm.setQuestions([{ cat: 'X', q: 'one?' }, { cat: 'X', q: 'two?' }]);
  const ev = Bus.events.filter(e => e.name === 'question:changed').pop();
  assert(ev && ev.data.index === 0, JSON.stringify(ev));
  assert.strictEqual(qm.total, 2);
});

// ───────────────────────────────────────────────────────────────
console.log('\n[7] InterviewScorecard (real code from app.html) — end-to-end score path');

function loadScorecard(Bus, srAvailable, transcript = '') {
  const m = html.match(/const InterviewScorecard = \(\(\) => \{[\s\S]*?\nwindow\.InterviewScorecard = InterviewScorecard;/);
  assert(m, 'InterviewScorecard block not found in app.html');
  const sandbox = {
    Bus, console, TELEMETRY_BATCH_MS: 500,
    setInterval: () => 0, clearInterval: () => {},
    window: {
      MetricsMath: MM,
      AudioEngine: { hasSpeechRecognition: () => srAvailable, getTranscript: () => transcript },
      AnomalyDetector: { isCalibrating: false },
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(m[0], sandbox);
  return sandbox.window.InterviewScorecard;
}

test('Chrome path: clarity is a real number, weighted into overall', () => {
  const Bus = makeBus();
  const sc = loadScorecard(Bus, true, 'tell me about your team project experience');
  sc.init();
  for (let i = 0; i < 10; i++) Bus.emit('signal:update', { osr: 10, hpd: 20 }); // good eye contact
  Bus.emit('signal:batch', { audio: { pvs: 10, silr: 0, sr: 0 } });
  const s = sc.getScores();
  assert.strictEqual(s.eyeContact, 100);
  assert.strictEqual(s.headStability, 80);
  assert(typeof s.speechClarity === 'number' && s.speechClarity === 100, `clarity=${s.speechClarity}`);
  const expected = MM.overallScore(s).overall;
  assert(Math.abs(s.overall - expected) < 1e-9);
});

test('Firefox path: clarity is null and overall does NOT get a free 100', () => {
  const Bus = makeBus();
  const sc = loadScorecard(Bus, false);
  sc.init();
  for (let i = 0; i < 10; i++) Bus.emit('signal:update', { osr: 50, hpd: 40 }); // mediocre
  Bus.emit('signal:batch', { audio: { pvs: 20, silr: 50, sr: 0 } });
  const s = sc.getScores();
  assert.strictEqual(s.speechClarity, null);
  // eye=0 (osr 50 ≥ 30), head=60, vocal=100-6-35=59 → overall=(0*.25+60*.20+59*.25)/0.70 ≈ 38.2
  assert(Math.abs(s.overall - (60 * .20 + 59 * .25) / 0.70) < 0.01, `overall=${s.overall}`);
  // The old bug scored this as 0*.25+60*.20+59*.25+100*.30 = 56.75 (D→C jump)
  assert(s.overall < 56, 'free-100 bug has regressed');
});

test('filler words ("um, like") reduce clarity', () => {
  const Bus = makeBus();
  const sc = loadScorecard(Bus, true, 'um so like I basically worked on um a project');
  sc.init();
  Bus.emit('signal:update', { osr: 0, hpd: 0 });
  Bus.emit('signal:batch', { audio: { pvs: 0, silr: 0, sr: 0 } });
  const s = sc.getScores();
  assert(s.speechClarity < 100, `clarity=${s.speechClarity} ignored fillers`);
});

// ───────────────────────────────────────────────────────────────
const createSpeakingPace = require('../speaking-pace.js');

test('interview speech feedback keeps timed findings within an answer', () => {
  let now = 0;
  const tracker = createSpeakingPace({ now: () => now, pauseThresholdMs: 2000 });
  const speak = (start, end, text) => {
    now = start;
    tracker.speechStart();
    now = end;
    tracker.speechEnd();
    tracker.finalResult(text, 0.9);
  };
  tracker.start('session', 0);
  speak(1000, 1500, 'My first idea.');
  speak(3500, 4500, 'Sorry, let me start again.');
  speak(7000, 8000, 'My next idea.');
  now = 10000;
  tracker.next(1);
  speak(14000, 15000, 'New answer.');
  tracker.recognitionEnded();
  speak(20000, 21000, 'Continued after a recognition interruption.');
  tracker.speechStart();
  now = 26000;
  tracker.next(2);
  tracker.speechEnd();
  const summary = tracker.finish();
  assert.deepStrictEqual(summary.pauseTimingByAnswer, {
    '1': 'available', '2': 'unavailable', '3': 'unavailable',
  });
  assert.deepStrictEqual(summary.findings.map(({ kind, answerId, startMs, endMs }) =>
    [kind, answerId, startMs, endMs]), [
    ['pause', '1', 1500, 3500],
    ['possible_restart', '1', 3500, 4500],
    ['pause', '1', 4500, 7000],
  ]);
  assert(summary.findings.every(finding => finding.reason));
  assert.strictEqual(summary.findings[0].message, 'There was a pause between parts of your answer.');
  assert.strictEqual(summary.findings[1].message, 'You may have restarted a sentence here.');
  assert(summary.findings.every(finding => finding.suggestion));
});

test('interview review describes faster and slower speech, repeated pauses, and possible restarts', () => {
  const ui = fs.readFileSync(path.join(__dirname, '..', 'ui.js'), 'utf8');
  const render = ui.match(/function renderSpeakingPace\(summary\) \{[\s\S]*?\n  \}/);
  assert(render, 'speech feedback renderer not found');
  const status = {};
  const jsonDetails = {};
  const jsonContent = {};
  const overall = {};
  const list = {
    replaceChildren() { this.items = []; },
    append(item) { this.items.push(item.textContent); },
  };
  const sandbox = {
    window: {},
    document: {
      getElementById: id => ({
        'summary-pace-status': status,
        'summary-overall-pace': overall,
        'summary-pace-findings': list,
        'summary-analytics-json': jsonDetails,
        'summary-analytics-json-content': jsonContent,
      })[id],
      createElement: () => ({}),
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(render[0], sandbox);
  const finding = { answerId: '1', questionId: '0', startMs: 1000, endMs: 4500 };
  sandbox.renderSpeakingPace({
    status: 'ok',
    pauseTimingByAnswer: { '1': 'available' },
    findings: [
      { ...finding, kind: 'pace', wpm: 180, baselineWpm: 140 },
      { ...finding, kind: 'pace', wpm: 90, baselineWpm: 140 },
      { ...finding, kind: 'pause' },
      { ...finding, kind: 'pause', startMs: 6000, endMs: 9500 },
      { ...finding, kind: 'possible_restart' },
    ],
  });
  assert.strictEqual(list.items.length, 4);
  assert.match(list.items[0], /spoke faster/);
  assert.match(list.items[1], /spoke more slowly/);
  assert.match(list.items[2], /2 long pauses/);
  assert.match(list.items[3], /may have restarted a sentence/);
  sandbox.window.ADAPTIQ_CONFIG = { showReviewedReflectionMessages: true };
  sandbox.renderSpeakingPace({
    status: 'ok',
    findings: [{ ...finding, kind: 'possible_restart', message: 'A possible sentence restart.', suggestion: 'Reflect if you’d like.' }],
  });
  assert.match(list.items[0], /A possible sentence restart\. Reflect if you’d like\./);
  const incomplete = { sessionId: 'session', status: 'not enough data', overallWpm: 121, findings: [] };
  sandbox.renderSpeakingPace(incomplete);
  assert(list.hidden);
  assert.equal(overall.hidden, false);
  assert.match(overall.textContent, /121 words per minute/);
  assert.match(status.textContent, /couldn’t measure/);
  assert.equal(jsonDetails.hidden, false);
  assert.equal(jsonDetails.open, false);
  assert.deepStrictEqual(JSON.parse(jsonContent.textContent), incomplete);
  jsonDetails.open = true;
  sandbox.renderSpeakingPace(null);
  assert.equal(overall.hidden, true);
  assert(jsonDetails.hidden);
  assert.equal(jsonDetails.open, false);
  assert.equal(jsonContent.textContent, '');
});

test('practice feedback recommends a next step with or without timed speech', () => {
  const ui = fs.readFileSync(path.join(__dirname, '..', 'ui.js'), 'utf8');
  const source = ui.match(/function practiceFeedback\(summary\) \{[\s\S]*?\n  \}/);
  assert(source);
  const sandbox = {};
  vm.runInNewContext(source[0], sandbox);
  const feedback = sandbox.practiceFeedback({
    findings: [{ kind: 'pace', questionId: '2', wpm: 160, baselineWpm: 120 }],
  });
  assert.match(feedback.observation, /question 3.*160.*120/);
  assert.match(feedback.nextStep, /main point and your example/);
  const pause = sandbox.practiceFeedback({
    findings: [{ kind: 'pause', questionId: '0', startMs: 2000, endMs: 5500 }],
  });
  assert.match(pause.observation, /3\.5 seconds.*Pauses can give you time to think/);
  const unavailable = sandbox.practiceFeedback({ status: 'not enough data', findings: [] });
  assert.match(unavailable.observation, /enough timed speech/);
  assert.match(unavailable.nextStep, /specific example/);
});

test('interview speech feedback retains faster and slower pace findings', () => {
  let now = 0;
  const tracker = createSpeakingPace({ now: () => now });
  tracker.start('session', 0);
  for (const [start, words] of [[1000, 20], [16000, 35], [31000, 50]]) {
    now = start;
    tracker.speechStart();
    now += 1000;
    tracker.speechEnd();
    tracker.finalResult('word '.repeat(words), 0.9);
  }
  now = 45000;
  const summary = tracker.finish();
  assert.strictEqual(summary.status, 'ok');
  assert.strictEqual(summary.analysisStatus, 'ok');
  assert.strictEqual(summary.baselineWpm, 140);
  assert.strictEqual(summary.answers[0].answerLengthMs, 45000);
  assert.deepStrictEqual(summary.paceMeasurements.map(({ wpm }) => wpm), [80, 140, 200]);
  assert.deepStrictEqual(
    summary.findings.filter(finding => finding.kind === 'pace')
      .map(({ wpm, baselineWpm }) => [wpm, baselineWpm]),
    [[80, 140], [200, 140]],
  );
  assert.deepStrictEqual(summary.findings
    .filter(finding => finding.kind === 'pace')
    .map(finding => finding.message), [
    'You spoke more slowly in this part of your answer than your typical pace in this interview.',
    'You spoke faster in this part of your answer than your typical pace in this interview.',
  ]);
});

test('practice speech counts final results, respects mute, and flushes the last words', () => {
  const source = html.match(/const AudioEngine = \(\(\) => \{[\s\S]*?window\.AudioEngine = AudioEngine;/);
  assert(source, 'AudioEngine block not found in app.html');
  const status = {};
  const microphone = { enabled: true, muted: false, readyState: 'live', addEventListener() {} };
  const paceResults = [];
  const coverage = [];
  let audioNow = 0;
  let pauseBreaks = 0;
  const timers = new Map();
  let nextTimer = 0;
  let recognizer;
  let starts = 0;
  class Recognition {
    constructor() { recognizer = this; }
    start() { starts++; }
    abort() { this.onend(); }
    stop() {
      result('last words', true);
      this.onend();
    }
  }
  function result(transcript, isFinal) {
    recognizer.onresult({
      resultIndex: 0,
      results: [Object.assign([{ transcript, confidence: 0.9 }], { isFinal })],
    });
  }
  const sandbox = {
    window: { SpeechRecognition: Recognition, AudioContext: class {
      createMediaStreamSource() { return { connect() {} }; }
      createAnalyser() { return {}; }
    } },
    document: { getElementById: () => status },
    SignalBuffer: class { clear() {} },
    speakingPace: {
      finalResult: text => paceResults.push(text),
      interrupt() {},
      recognitionEnded(continuousCoverage) { coverage.push(continuousCoverage); },
      breakPauseTiming() { pauseBreaks++; },
    },
    Meyda: { createMeydaAnalyzer() {} },
    console: { warn() {} },
    performance: { now: () => audioNow },
    setTimeout(callback, delay) {
      timers.set(++nextTimer, { callback, delay });
      return nextTimer;
    },
    clearTimeout(id) { timers.delete(id); },
  };
  vm.runInNewContext(source[0], sandbox);
  const audio = sandbox.window.AudioEngine;
  audio.startSpeech();
  assert.match(status.textContent, /Waiting for microphone/);
  audio.init({ getAudioTracks: () => [microphone] });
  assert.strictEqual(starts, 1);
  assert.strictEqual(recognizer.continuous, false);
  result('practice words', false);
  assert.strictEqual(audio.getTranscript(), '');
  result('practice words', true);
  assert.strictEqual(status.textContent, 'Words detected: 2');
  audio.setSpeechMuted(true);
  result('ignore these words', true);
  assert.strictEqual(microphone.enabled, false);
  audio.setSpeechMuted(false);
  assert.strictEqual(starts, 2);
  audio.flushSpeech();
  assert.strictEqual(starts, 2);
  assert.strictEqual(audio.getTranscript(), 'practice words last words');
  assert.deepStrictEqual(paceResults, ['practice words', 'last words']);
  audio.startSpeech();
  recognizer.onerror({ error: 'no-speech' });
  recognizer.onend();
  assert.strictEqual(starts, 4, 'listening resumes after a silence timeout');
  recognizer.onerror({ error: 'not-allowed' });
  recognizer.onend();
  result('ignored after denial', true);
  assert.strictEqual(starts, 4, 'permission failure does not retry automatically');
  assert.match(status.textContent, /needs microphone permission/);
  assert.strictEqual(audio.getTranscript(), 'practice words last words');

  audio.startSpeech();
  result('words before interruption', true);
  for (const delay of [500, 1000, 2000]) {
    recognizer.onerror({ error: 'network' });
    recognizer.onend();
    assert.match(status.textContent, /Retrying/);
    const [[timerId, timer]] = timers;
    assert.equal(timer.delay, delay);
    timers.delete(timerId);
    timer.callback();
  }
  assert.equal(starts, 8);
  recognizer.onerror({ error: 'network' });
  recognizer.onend();
  assert.equal(timers.size, 0);
  assert.match(status.textContent, /Could not reconnect/);
  assert.equal(audio.getSpeechDiagnostics().recognizedWords, 3);
  assert.equal(audio.getSpeechDiagnostics().error, 'network');

  audio.startSpeech();
  recognizer.onerror({ error: 'network' });
  recognizer.onend();
  assert.equal(timers.size, 1);
  audio.flushSpeech();
  assert.equal(timers.size, 0);

  audio.startSpeech();
  recognizer.onaudioend();
  recognizer.onend();
  assert.equal(coverage.at(-1), true);
  audioNow += 100;
  recognizer.onaudiostart();
  assert.equal(pauseBreaks, 0);
  recognizer.onaudioend();
  recognizer.onend();
  audioNow += 500;
  recognizer.onaudiostart();
  assert.equal(pauseBreaks, 1);
  audio.stop();

  const unsupported = { ...sandbox, window: { AudioContext: sandbox.window.AudioContext } };
  vm.runInNewContext(source[0], unsupported);
  const unsupportedAudio = unsupported.window.AudioEngine;
  unsupportedAudio.init({ getAudioTracks: () => [{ ...microphone }] });
  unsupportedAudio.startSpeech();
  assert.match(status.textContent, /does not support speech recognition/);
});

test('utterance-by-utterance recognition measures a long pause with near-continuous capture', () => {
  let now = 0;
  const tracker = createSpeakingPace({ now: () => now });
  tracker.start('utterances', 'q1');
  for (const [start, end] of [[1000, 3000], [7000, 10000], [14000, 16000]]) {
    now = start;
    tracker.speechStart();
    now = end;
    tracker.speechEnd();
    tracker.finalResult('Here are the details.', 0.9);
    tracker.recognitionEnded(true);
    if (start === 7000) tracker.breakPauseTiming();
  }
  const summary = tracker.finish();
  assert.equal(summary.answers[0].pauseStatus, 'ok');
  assert.deepEqual(summary.findings.map(({ kind, startMs, endMs }) => [kind, startMs, endMs]), [
    ['pause', 3000, 7000],
  ]);
});

test('speech results keep the button-click end time and exclude captured text', () => {
  let now = 1000;
  const tracker = createSpeakingPace({ now: () => now });
  tracker.start('session', 'q1');
  now = 2000;
  tracker.speechStart();
  now = 3000;
  tracker.speechEnd();
  const endTime = 4000;
  now = 4500;
  tracker.finalResult('Let me start again. Private sample words.', 0.9);
  const summary = tracker.finish(endTime);
  assert.strictEqual(summary.answers[0].answerLengthMs, 3000);
  assert.strictEqual(summary.answers[0].restartStatus, 'ok');
  assert.strictEqual(summary.findings[0].kind, 'possible_restart');
  assert.doesNotMatch(JSON.stringify(summary), /Private sample words/);
});

test('long utterances use comparable whole-answer rates when windows lack word timing', () => {
  let now = 0;
  const tracker = createSpeakingPace({ now: () => now });
  tracker.start('long-answers', 'q1');
  for (const [index, words] of [40, 60, 80].entries()) {
    now = index * 30000;
    tracker.next(`q${index + 1}`);
    now += 1000;
    tracker.speechStart();
    now += 21000;
    tracker.speechEnd();
    tracker.finalResult(Array.from({ length: words }, (_, index) => `word${index}`).join(' '), 0.9);
  }
  now = 90000;
  const summary = tracker.finish();
  assert.equal(summary.paceBasis, 'answer_duration');
  assert.equal(summary.baselineWpm, 120);
  assert.deepEqual(summary.paceMeasurements.map(item => item.wpm), [80, 120, 160]);
  assert.deepEqual(summary.findings.map(item => item.kind), ['pace', 'pace']);
  assert.equal(summary.answers[0].pauseStatus, 'not enough data');
});

console.log(`\n${'─'.repeat(50)}\n${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
