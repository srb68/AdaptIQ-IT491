const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const createSpeakingPace = require('../speaking-pace.js');

const readPage = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
const homepage = readPage('index.html');
const interview = readPage('app.html');
const onboardingDashboard = readPage('onboarding-dashboard.html');

function pageElements() {
  const elements = new Map();
  return {
    getElementById(id) {
      if (!elements.has(id)) {
        const span = {};
        const svg = { style: {} };
        elements.set(id, {
          style: {},
          value: '',
          classList: { add() {}, remove() {}, toggle() {} },
          replaceChildren() {},
          querySelector(selector) { return selector === 'span' ? span : svg; },
          listeners: {},
          addEventListener(type, callback) { this.listeners[type] = callback; },
        });
      }
      return elements.get(id);
    },
  };
}

async function loadSignIn(page, session, { configured = true } = {}) {
  const document = pageElements();
  document.body = { style: {} };
  const urls = [];
  const calls = [];
  let reloads = 0;
  let listener;
  const pageEvents = new Map();
  const clerk = {
    get user() { return session.user; },
    async load() {},
    addListener(callback) { listener = callback; },

    openSignIn(options) { calls.push(options.forceRedirectUrl); },

    openSignIn(options) {
      if (session.openError) {
        throw session.openError;
      }

      calls.push(options.forceRedirectUrl);
    },

    openSignUp(options) {
      if (session.openError) {
        throw session.openError;
      }

      calls.push({
        signup: options.forceRedirectUrl,
      });
    },

    async signOut({ redirectUrl }) {
      calls.push({ signOut: redirectUrl });

      if (session.signOutError) throw session.signOutError;
      session.user = null;
      listener({ user: null });
    },
  };
  document.head = { appendChild(script) { urls.push(script.src); script.onload(); } };
  document.createElement = () => ({ setAttribute() {} });
  if (page === 'landing') {
    const getElement = document.getElementById;
    document.getElementById = id => id === 'account-auth-btn' ? null : getElement(id);
  }
  const signUpId = page === 'landing' ? 'hero-signup-btn' : 'account-create-btn';
  document.querySelectorAll = () => [document.getElementById(signUpId)];
  const window = {
    ADAPTIQ_CONFIG: {
      clerkPublishableKey: configured
        ? 'pk_test_' + Buffer.from('fixture.clerk.accounts.dev$').toString('base64')
        : '',
    },
    Clerk: clerk,
    addEventListener(type, handler) { pageEvents.set(type, handler); },
    location: {
      href: 'http://localhost:8000/' + (page === 'landing' ? 'index.html' : 'app.html'),
      reload() { reloads++; },
    },
  };
  vm.runInNewContext(readPage('auth.js'), {
    document, window, atob, URL, console: { warn() {} },
  });
  await new Promise(resolve => setImmediate(resolve));
  return {
    document, calls, urls, window, pageEvents,
    get reloads() { return reloads; },
    changeUser(user) {
      session.user = user;
      listener({ user });
    },
  };
}

test('the guest link opens the interview setup independently of Firebase', () => {
  assert.match(homepage, /<a\b[^>]*href="app\.html"[^>]*>Practice as a Guest<\/a>/);
  assert.match(interview, /id="screen-profile" class="screen active"/);
  assert.match(interview, /id="weakness-continue-btn"[^>]*>Set Up Practice Interview/);
});

test('the interview studio has an accessible, reopenable first-practice walkthrough', () => {
  assert.match(interview, /id="walkthrough-modal"[^>]*role="dialog"[^>]*aria-modal="true"/);
  assert.match(interview, /id="walkthrough-exit-btn"/);
  assert.match(interview, /id="walkthrough-skip-btn"/);
  assert.match(interview, /adaptiq-studio-walkthrough-complete/);
  assert.match(interview, /id="open-walkthrough-btn"/);
  assert.match(interview, /event\.key === 'Escape'/);
  assert.match(interview, /event\.shiftKey && document\.activeElement === first/);
  assert.match(interview, /window\.AdaptIQ_UI\.startSession\(\)/);
});

test('supervisor dashboard script parses and renders only pseudonymous progress fields', () => {
  const scripts = [...onboardingDashboard.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)];
  assert.ok(scripts.length > 0);
  scripts.forEach(([, source]) => { if (source.trim()) new Function(source); });
  for (const field of ['tester_id', 'cohort_id', 'onboarding_status', 'last_activity_at']) {
    assert.match(onboardingDashboard, new RegExp(field));
  }
  assert.match(onboardingDashboard, /onboarding-progress\/organizations/);
  assert.match(onboardingDashboard, /onboarding-progress\/\$\{record\.tester_id\}/);
});

test('tester progress tracking shows a notice before submitting consented milestones', () => {
  const marker = 'const params = new URLSearchParams(window.location.search);';
  const scriptStart = interview.indexOf(marker);
  const start = interview.lastIndexOf('<script>', scriptStart) + '<script>'.length;
  const end = interview.indexOf('</script>', scriptStart);
  assert.notEqual(scriptStart, -1);
  new Function(interview.slice(start, end));
  assert.match(interview, /id="onboarding-progress-notice"[^>]*role="dialog"[^>]*aria-modal="true"/);
  assert.match(interview, /notice_acknowledged: true/);
  assert.match(interview, /setup_started/);
  assert.match(interview, /walkthrough_skipped/);
  assert.match(interview, /Continue without tracking/);
test('live setup fields, question types, and step changes are keyboard and screen-reader accessible', () => {
  for (const [id, label] of [
    ['setup-role', 'Target role'],
    ['setup-company', 'Company'],
    ['setup-jd', 'Job description (optional)'],
    ['setup-notes', 'Additional practice notes (optional)'],
  ]) {
    const escapedLabel = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    assert.match(interview, new RegExp(`<label class="setup-screen-reader" for="${id}">${escapedLabel}</label>`));
  }
  assert.doesNotMatch(interview, /\.setup-type-chip input\s*\{\s*display:\s*none/);
  assert.match(interview, /\.setup-type-chip:focus-within/);
  assert.match(interview, /id="setup-step-announcement"[^>]*role="status"[^>]*aria-live="polite"/);
  assert.match(interview, /panel\.classList\.toggle\('active', Number\(panel\.dataset\.step\) === step\)/);
  assert.match(interview, /id="setup-step-error"[^>]*role="alert"/);
});

test('interrupted setup drafts restore answers, question choices, and the current step', () => {
  assert.match(interview, /sessionStorage\.setItem\(DRAFT_KEY/);
  assert.match(interview, /sessionStorage\.getItem\(DRAFT_KEY/);
  assert.match(interview, /step = Math\.max\(1, Math\.min\(TOTAL_STEPS, Number\(draft\.step\) \|\| 1\)\)/);
  assert.match(interview, /sessionStorage\.removeItem\(DRAFT_KEY\)/);
});

test('an interrupted setup restores entered role, selected types, and step in the same tab', () => {
  const bank = interview.indexOf('const FALLBACK_BANK');
  const begin = interview.lastIndexOf('<script>', bank) + '<script>'.length;
  const source = interview.slice(begin, interview.indexOf('</script>', bank));
  const stored = new Map();
  const storage = {
    getItem: key => stored.get(key) ?? null,
    setItem: (key, value) => stored.set(key, value),
    removeItem: key => stored.delete(key),
  };

  function loadTab() {
    const document = pageElements();
    const panelNodes = [1, 2, 3].map(step => ({
      dataset: { step }, active: false,
      classList: { toggle(name, value) { if (name === 'active') this.active = value; } },
    }));
    const progressNodes = [1, 2, 3].map(step => ({
      dataset: { step }, active: false,
      classList: { toggle(name, value) { if (name === 'active') this.active = value; } },
      setAttribute() {}, removeAttribute() {},
    }));
    const options = ['Background', 'Behavioral', 'Technical'].map(value => ({
      value, checked: false, listeners: {},
      addEventListener(type, callback) { this.listeners[type] = callback; },
    }));
    const append = [];
    document.querySelectorAll = selector => {
      if (selector === '.setup-step') return panelNodes;
      if (selector === '.setup-prog-step') return progressNodes;
      if (selector === '.setup-type-chip input') return options;
      if (selector === '.setup-type-chip input:checked') return options.filter(option => option.checked);
      return [];
    };
    document.querySelector = () => ({ focus() {} });
    document.createElement = () => ({
      style: {},
      querySelector: () => ({}),
    });
    document.getElementById('setup-questions').appendChild = item => append.push(item);
    vm.runInNewContext(source, {
      document,
      sessionStorage: storage,
      window: {
        AdaptIQ_UI: { showScreen() {}, startSession() {} },
        QuestionManager: { setQuestions() {} },
      },
    });
    return { document, panelNodes, progressNodes, options };
  }

  const first = loadTab();
  first.document.getElementById('setup-role').value = 'Data analyst';
  first.document.getElementById('setup-role').listeners.input();
  first.options.find(option => option.value === 'Technical').checked = true;
  first.options.find(option => option.value === 'Technical').listeners.change();
  first.document.getElementById('weakness-continue-btn').listeners.click();
  first.document.getElementById('setup-next-step').listeners.click();

  const resumed = loadTab();
  resumed.document.getElementById('weakness-continue-btn').listeners.click();
  assert.equal(resumed.document.getElementById('setup-role').value, 'Data analyst');
  assert.equal(resumed.options.find(option => option.value === 'Technical').checked, true);
  assert.equal(resumed.panelNodes[1].classList.active, true);
  assert.equal(resumed.document.getElementById('setup-step-announcement').textContent, 'Step 2 of 3');
});

test('setup rejects an empty question-type selection with an announced error', () => {
  const bank = interview.indexOf('const FALLBACK_BANK');
  const begin = interview.lastIndexOf('<script>', bank) + '<script>'.length;
  const document = pageElements();
  document.querySelectorAll = () => [];
  document.querySelector = () => ({ focus() {} });
  const stored = new Map();
  vm.runInNewContext(interview.slice(begin, interview.indexOf('</script>', bank)), {
    document,
    sessionStorage: {
      getItem: key => stored.get(key) ?? null,
      setItem: (key, value) => stored.set(key, value),
      removeItem: key => stored.delete(key),
    },
    window: { AdaptIQ_UI: { showScreen() {}, startSession() {} } },
  });

  document.getElementById('weakness-continue-btn').listeners.click();
  document.getElementById('setup-next-step').listeners.click();
  document.getElementById('setup-next-step').listeners.click();

  const error = document.getElementById('setup-step-error');
  assert.equal(error.textContent, 'Select at least one question type.');
  assert.equal(error.style.display, 'block');
  assert.match(interview, /id="setup-step-error"[^>]*role="alert"/);
});

test('the guest setup generates built-in questions and starts the dashboard without an API key', async () => {
  const bank = interview.indexOf('const FALLBACK_BANK');
  assert.notEqual(bank, -1);
  const begin = interview.lastIndexOf('<script>', bank) + '<script>'.length;
  const document = pageElements();
  const stepNodes = [1, 2, 3].map(step => ({
    dataset: { step },
    classList: { toggle() {} },
    setAttribute() {},
    removeAttribute() {},
  }));
  document.querySelectorAll = selector => {
    if (selector === '.setup-type-chip input:checked') return [{ value: 'Behavioral' }];
    if (selector === '.setup-step') return stepNodes;
    if (selector === '.setup-prog-step') return stepNodes;
    return [];
  };
  document.querySelector = () => ({ focus() {} });
  const sessionValues = new Map();
  const sessionStorage = {
    getItem: key => sessionValues.get(key) ?? null,
    setItem: (key, value) => sessionValues.set(key, value),
    removeItem: key => sessionValues.delete(key),
  };
  document.createElement = () => ({
    style: {},
    querySelector: () => ({}),
  });
  const renderedQuestions = [];
  document.getElementById('setup-questions').appendChild = item => renderedQuestions.push(item);
  let questions;
  const actions = [];
  vm.runInNewContext(interview.slice(begin, interview.indexOf('</script>', bank)), {
    document,
    sessionStorage,
    window: {
      AdaptIQ_UI: {
        showScreen: screen => actions.push(screen),
        startSession: () => actions.push('start'),
      },
      QuestionManager: { setQuestions(list) { questions = list; } },
    },
  });
  const click = id => document.getElementById(id).listeners.click();
  click('weakness-continue-btn');
  click('setup-next-step');
  click('setup-next-step');
  await click('setup-generate-btn');
  click('setup-start-btn');
  assert.ok(questions.length > 0);
  assert.equal(renderedQuestions.length, questions.length);
  assert.deepEqual(actions, ['dashboard', 'start']);
  click('weakness-continue-btn');
  click('setup-next-step');
  click('setup-next-step');
  click('setup-start-btn');
  assert.deepEqual(actions, ['dashboard', 'start']);
  await click('setup-generate-btn');
  click('setup-start-btn');
  click('setup-start-btn');
  assert.deepEqual(actions, ['dashboard', 'start', 'dashboard', 'start']);
});

test('a second dashboard start reuses charts and attaches question listeners only once', () => {
  const ui = readPage('ui.js');
  const source = ui.match(/function initDashboard\(\) \{[\s\S]*?\n  \}/);
  assert(source, 'dashboard setup function missing');
  let chartStarts = 0;
  let listeners = 0;
  const chart = { data: { labels: [], datasets: [{ data: [] }] }, update() {} };
  const state = { charts: {}, sparkBuffers: { gds: [] }, dashboardInitialized: false };
  const sandbox = {
    state,
    document: { getElementById() { return null; } },
    Bus: { on() { listeners++; } },
    initSparklines() {
      assert.equal(++chartStarts, 1, 'rebuilding a chart would reuse a canvas already in use');
      state.charts.gds = chart;
    },
  };
  for (const name of [
    'initScoreRing', 'initVideoFeed', 'setMode', 'updateSensorDot', 'initPanelToggles',
    'initCameraViewModes', 'initLayoutModes', 'initCanvasResizeSync', 'initHelpButton', 'initCodeSandbox',
  ]) sandbox[name] = () => {};
  vm.createContext(sandbox);
  vm.runInContext(source[0], sandbox);
  sandbox.initDashboard();
  chart.data.datasets[0].data = [12];
  state.sparkBuffers.gds.push(12);
  sandbox.initDashboard();
  assert.equal(chartStarts, 1);
  assert.equal(listeners, 1);
  assert.equal(chart.data.datasets[0].data.length, 0);
  assert.equal(state.sparkBuffers.gds.length, 0);
});

test('the two pages share the same Clerk client code', () => {
  for (const page of [homepage, interview]) {
    assert.match(page, /<script src="auth\.js"><\/script>/);
    assert.doesNotMatch(page, /firebase-auth-compat/);
  }
  assert.doesNotMatch(interview, /\/vs\/loader\.js/);
});

test('a returning Clerk session is shown on both pages and signing out returns to the index', async () => {
  const session = {
    user: { id: 'user_test', firstName: 'Student', primaryEmailAddress: { emailAddress: 'student@example.test' } },
  };
  const landing = await loadSignIn('landing', session);
  assert.equal(landing.document.getElementById('auth-status-note').textContent, 'Signed in as student@example.test');
  assert.equal(landing.document.getElementById('practice-link').textContent, 'Open Practice Interview');
  assert.ok(landing.window.location.href.endsWith('/index.html'));
  const app = await loadSignIn('interview', session);
  assert.equal(app.window.AdaptIQ_Auth.user.id, 'user_test');
  assert.equal(app.document.getElementById('account-sub').textContent, 'Signed in as student@example.test');
  const button = app.document.getElementById('account-auth-btn');
  const create = app.document.getElementById('account-create-btn');
  assert.equal(button.querySelector('span').textContent, 'Sign Out');
  assert.equal(create.style.display, 'none');
  await button.listeners.click();
  assert.deepEqual(app.calls, [
    { signOut: "http://localhost:8000/index.html" },
  ]);
  assert.equal(app.reloads, 1);
  assert.equal(app.document.body.style.display, 'none');
  const signedOutApp = await loadSignIn('interview', session);
  assert.equal(signedOutApp.document.getElementById('account-sub').textContent, 'Not signed in');
  assert.equal(signedOutApp.document.getElementById('account-create-btn').style.display, '');
  const returned = await loadSignIn('landing', session);
  assert.equal(returned.document.getElementById('auth-status-note').textContent, 'Not signed in');
});

test('a Clerk identity change discards the current interview page before showing the next account', async () => {
  const session = { user: { id: 'user_one', firstName: 'First' } };
  const first = await loadSignIn('interview', session);
  first.window.ResumeText = 'Private setup for account one';
  first.document.getElementById('job-description-input').value = 'Private job description';
  first.changeUser({ id: 'user_one', firstName: 'Updated name' });
  assert.equal(first.reloads, 0);
  first.changeUser(undefined);
  assert.equal(first.reloads, 0);
  first.changeUser({ id: 'user_two', firstName: 'Second' });
  assert.equal(first.reloads, 1);
  assert.equal(first.document.body.style.display, 'none');
  const second = await loadSignIn('interview', session);
  assert.equal(second.document.getElementById('account-name').textContent, 'Second');
  assert.equal(second.window.ResumeText, undefined);
  assert.equal(second.document.getElementById('job-description-input').value, '');
});

test('restoring a cached interview page checks the session on a fresh page', async () => {
  const app = await loadSignIn('interview', { user: { id: 'user_test' } });
  app.pageEvents.get('pageshow')({ persisted: false });
  assert.equal(app.reloads, 0);
  app.pageEvents.get('pageshow')({ persisted: true });
  assert.equal(app.reloads, 1);
  assert.equal(app.document.body.style.display, 'none');
});

test('sign-in opens Clerk and redirects a newly signed-in user to the interview', async () => {
  const { document, calls, urls } = await loadSignIn('landing', { user: null });
  const button = document.getElementById('hero-signin-btn');
  await button.listeners.click({ currentTarget: button });
  assert.deepEqual(calls, ['http://localhost:8000/app.html']);
  assert.match(urls[0], /clerk\.accounts\.dev\/npm\/@clerk\/ui@1\//);
  assert.match(urls[1], /clerk-js@6/);
});

test('create-account opens Clerk sign-up from both pages', async () => {
  for (const [page, buttonId] of [['landing', 'hero-signup-btn'], ['interview', 'account-create-btn']]) {
    const { document, calls } = await loadSignIn(page, { user: null });
    const button = document.getElementById(buttonId);
    await button.listeners.click({ currentTarget: button });
    assert.deepEqual(calls, [{ signup: 'http://localhost:8000/app.html' }]);
  }
});

test('a sign-out error keeps the account visible and allows a retry', async () => {
  const session = { user: { id: 'user_test', firstName: 'Student' }, signOutError: new Error('Offline') };
  const app = await loadSignIn('interview', session);
  const { document } = app;
  const button = document.getElementById('account-auth-btn');
  await button.listeners.click();
  assert.match(document.getElementById('account-auth-status').textContent, /Sign-out failed/);
  assert.equal(document.getElementById('account-sub').textContent, 'Signed in');
  assert.equal(button.disabled, false);
  assert.equal(app.reloads, 0);
  session.signOutError = null;
  await button.listeners.click();
  assert.equal(app.reloads, 1);
});

test('Clerk launcher errors identify the failed action and leave the controls usable', async () => {
  const { document } = await loadSignIn('interview', { user: null, openError: new Error('Offline') });
  for (const [id, message] of [
    ['account-auth-btn', 'Sign-in could not open. Please try again.'],
    ['account-create-btn', 'Account creation could not open. Please try again.'],
  ]) {
    const button = document.getElementById(id);
    await button.listeners.click({ currentTarget: button });
    assert.equal(document.getElementById('account-auth-status').textContent, message);
    assert.equal(button.disabled, false);
  }
});

test('without a publishable key, guest practice remains available', async () => {
  const { document, urls } = await loadSignIn('landing', { user: null }, { configured: false });
  assert.deepEqual(urls, []);
  assert.equal(document.getElementById('hero-signin-btn').disabled, true);
  assert.match(document.getElementById('auth-status-note').textContent, /practice as a guest/);
});

test('app wiring falls back to microphone-only practice and passes the review a timed JSON result', async () => {
  const start = interview.indexOf('// === APP INIT === //');
  assert.notEqual(start, -1);
  const document = pageElements();
  const listeners = new Map();
  const mediaRequests = [];
  const audioOnly = { getVideoTracks: () => [], getAudioTracks: () => [{}] };
  let now = 0;
  const speakingPace = createSpeakingPace({ now: () => now });
  let speechStarted = false;
  let summary;
  let initializedStream;
  let sensorsStopped = false;
  const AudioEngine = {
    reset() {},
    getSpeechDiagnostics() { return { supported: true, recognizedWords: 289, speechStarts: 1, speechEnds: 1, error: null }; },
    startSpeech() { speechStarted = true; },
    async flushSpeech() {
      now += 500;
      speakingPace.finalResult('Let me start again. Sample answer text.', 0.9);
    },
  };
  const QuestionManager = { current: 0, init() {} };
  const SensorManager = {
    async init(video, stream) { initializedStream = stream; },
    start() {},
    stop() { sensorsStopped = true; },
  };
  const BrainManager = {
    init() {}, start() {}, stop() {},
    endSession(result) { summary = result; },
  };
  await vm.runInNewContext(interview.slice(start, interview.indexOf('</script>', start)), {
    window: { AudioEngine, QuestionManager, SensorManager, BrainManager, addEventListener() {} },
    AudioEngine, QuestionManager, SensorManager, BrainManager, speakingPace, document,
    Bus: { on(event, listener) { listeners.set(event, listener); } },
    performance: { now: () => now },
    crypto: { randomUUID: () => 'practice-session' },
    navigator: { mediaDevices: {
      async getUserMedia(options) {
        mediaRequests.push(options);
        if (options.video) throw new Error('Camera unavailable');
        return audioOnly;
      },
    } },
  });
  await listeners.get('profile:selected')({ weaknesses: ['stuttering'] });
  assert.equal(mediaRequests.length, 2);
  assert.equal(mediaRequests[1].audio, true);
  assert.equal(mediaRequests[1].video, undefined);
  assert.equal(initializedStream, audioOnly);
  listeners.get('session:started')();
  assert.equal(speechStarted, true);
  now = 1000;
  speakingPace.speechStart();
  now = 2000;
  speakingPace.speechEnd();
  now = 143000;
  const end = document.getElementById('btn-end-session');
  await end.listeners.click({ currentTarget: end });
  assert.equal(sensorsStopped, true);
  assert.equal(end.disabled, false);
  assert.equal(summary.sessionId, 'practice-session');
  assert.equal(summary.recognition.recognizedWords, 289);
  assert.equal(summary.answers[0].answerLengthMs, 143000);
  assert.equal(summary.overallWpm, 121);
  assert.equal(summary.status, 'not enough data');
  assert.equal(summary.findings[0].kind, 'possible_restart');
  assert.equal(summary.findings[0].startMs, 1000);
  assert.equal(summary.findings[0].endMs, 2000);
  assert.match(summary.findings[0].message, /may have restarted a sentence/);
  assert.doesNotMatch(JSON.stringify(summary), /Sample answer text/);
});
