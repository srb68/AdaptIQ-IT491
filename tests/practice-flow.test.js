const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const createSpeakingPace = require('../speaking-pace.js');
const createTelemetryBatcher = require('../telemetry-batches.js');

const readPage = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
const homepage = readPage('index.html');
const interview = readPage('app.html');

test('in-session coaching authenticates through Flask and handles streaming and rate limits', async () => {
  const events = [];
  const requests = [];
  const authEvents = [];
  const responses = [
    new Response('data: {"type":"content_block_delta","delta":{"text":"Use a specific example."}}\n\n'),
    new Response(null, { status: 429, headers: { 'Retry-After': '8' } }),
    new Response(null, { status: 503 }),
    Response.json({ sign_in_required: true, error: { code: 'SESSION_ACCESS_DENIED' } }, { status: 401 }),
  ];
  const window = { dispatchEvent(event) { authEvents.push(event); } };
  const start = interview.indexOf('const ClaudeClient =');
  const end = interview.indexOf('window.ClaudeClient = ClaudeClient;', start);
  const context = vm.createContext({
    window, AbortController, CustomEvent, TextDecoder, setTimeout, clearTimeout, console,
    Bus: { emit(type, feedback) { events.push({ type, ...feedback }); } },
    async fetch(url, options) {
      requests.push({ url, ...options });
      return responses.shift();
    },
  });
  vm.runInContext(readPage('api-client.js'), context);
  vm.runInContext(interview.slice(start, end) + 'window.ClaudeClient = ClaudeClient;', context);
  const help = { requestType: 'help', questionText: 'Tell me about a project.', message: 'Built-in tip.' };
  await window.ClaudeClient.generate(help);
  assert.equal(requests.length, 0);
  assert.equal(events.pop().message, 'Built-in tip.');

  window.AdaptIQ_Auth = { session: { async getToken() { return 'clerk-session-token'; } } };
  await window.ClaudeClient.generate(help);
  assert.equal(requests[0].url, '/api/v1/coaching');
  assert.equal(requests[0].headers.Authorization, 'Bearer clerk-session-token');
  assert.equal(JSON.parse(requests[0].body).questionText, help.questionText);
  assert.equal(events[0].chunk, 'Use a specific example.');
  assert.equal(events[1].done, true);

  await window.ClaudeClient.generate(help);
  assert.match(events[2].message, /coaching limit.*8 seconds/);
  await window.ClaudeClient.generate(help);
  assert.match(events[3].message, /temporarily unavailable/);
  await window.ClaudeClient.generate(help);
  assert.equal(authEvents[0].type, 'adaptiq:sign-in-required');
  assert.equal(authEvents[0].detail.code, 'SESSION_ACCESS_DENIED');
  assert.equal(events[4].message, 'Built-in tip.');
});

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

test('the guest setup generates built-in questions and starts the dashboard without an API key', async () => {
  const bank = interview.indexOf('const FALLBACK_BANK');
  assert.notEqual(bank, -1);
  const begin = interview.lastIndexOf('<script>', bank) + '<script>'.length;
  const document = pageElements();
  const makeSteps = () => [1, 2, 3].map(step => {
    const classes = new Set(step === 1 ? ['active'] : []);
    return {
      dataset: { step: String(step) },
      classList: {
        contains: name => classes.has(name),
        toggle(name, enabled) {
          if (enabled) classes.add(name);
          else classes.delete(name);
        },
      },
    };
  });
  const panels = makeSteps();
  const progress = makeSteps();
  let selectedTypes = [{ value: 'Behavioral' }];
  document.querySelectorAll = selector => ({
    '.setup-step': panels,
    '.setup-prog-step': progress,
    '.setup-type-chip input:checked': selectedTypes,
  })[selector] || [];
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
    window: {
      AdaptIQ_UI: {
        showScreen: screen => actions.push(screen),
        startSession: () => actions.push('start'),
      },
      QuestionManager: { setQuestions(list) { questions = list; } },
    },
  });
  const click = id => document.getElementById(id).listeners.click();
  const activeSteps = elements => elements.filter(element => element.classList.contains('active')).map(element => element.dataset.step);
  const validation = document.getElementById('setup-step-error');
  click('weakness-continue-btn');
  assert.deepEqual(activeSteps(panels), ['1']);
  click('setup-next-step');
  assert.deepEqual(activeSteps(panels), ['2']);
  assert.deepEqual(activeSteps(progress), ['2']);
  assert.equal(progress[0].classList.contains('done'), true);
  assert.equal(document.getElementById('setup-prev-step').style.visibility, 'visible');
  selectedTypes = [];
  click('setup-next-step');
  assert.deepEqual(activeSteps(panels), ['2']);
  assert.equal(validation.style.display, 'block');
  click('setup-prev-step');
  assert.deepEqual(activeSteps(panels), ['1']);
  assert.equal(validation.style.display, 'none');
  selectedTypes = [{ value: 'Behavioral' }];
  click('setup-next-step');
  click('setup-next-step');
  assert.deepEqual(activeSteps(panels), ['3']);
  assert.equal(document.getElementById('setup-next-step').style.display, 'none');
  await click('setup-generate-btn');
  click('setup-start-btn');
  assert.ok(questions.length > 0);
  assert.equal(renderedQuestions.length, questions.length);
  assert.deepEqual(actions, ['dashboard', 'start']);
  click('weakness-continue-btn');
  assert.deepEqual(activeSteps(panels), ['1']);
  assert.equal(document.getElementById('setup-next-step').style.display, '');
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
  const pageEvents = new Map();
  const mediaRequests = [];
  const audioOnly = { getVideoTracks: () => [], getAudioTracks: () => [{}] };
  let now = 0;
  const speakingPace = createSpeakingPace({ now: () => now });
  let speechStarted = false;
  let summary;
  let initializedStream;
  let sensorsStopped = false;
  let brainResets = 0;
  const batches = [];
  const sandbox = {
    interviewTelemetry: null,
    createTelemetryBatcher(sessionId, startedAt, publish) {
      return createTelemetryBatcher(sessionId, startedAt, publish, {
        now: () => now,
        schedule: () => 1,
        cancel() {},
      });
    },
  };
  const AudioEngine = {
    reset() {},
    getSpeechDiagnostics() { return { supported: true, recognizedWords: 289, speechStarts: 1, speechEnds: 1, error: null }; },
    startSpeech() { speechStarted = true; },
    async flushSpeech() {
      assert.equal(sandbox.interviewTelemetry, null);
      assert.equal(batches.length, 1);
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
    reset() { brainResets++; },
    endSession(result) { summary = result; },
  };
  Object.assign(sandbox, {
    window: { AudioEngine, QuestionManager, SensorManager, BrainManager,
      addEventListener(name, listener) { pageEvents.set(name, listener); } },
    AudioEngine, QuestionManager, SensorManager, BrainManager, speakingPace, document,
    Bus: {
      on(event, listener) { listeners.set(event, listener); },
      emit(event, batch) { if (event === 'signal:batch') batches.push(batch); },
    },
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
  await vm.runInNewContext(interview.slice(start, interview.indexOf('</script>', start)), sandbox);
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
  now = 143100;
  const activeTelemetry = sandbox.interviewTelemetry;
  activeTelemetry.addAudio({ ves: 2, pvs: 3, silr: 4, sr: 5 });
  now = 143200;
  const end = document.getElementById('btn-end-session');
  await end.listeners.click({ currentTarget: end });
  assert.equal(sensorsStopped, true);
  assert.equal(brainResets, 1);
  assert.equal(end.disabled, false);
  assert.equal(summary.sessionId, 'practice-session');
  assert.equal(summary.recognition.recognizedWords, 289);
  assert.equal(summary.answers[0].answerLengthMs, 143200);
  assert.equal(summary.overallWpm, 121);
  assert.equal(summary.status, 'not enough data');
  assert.equal(summary.findings[0].kind, 'possible_restart');
  assert.equal(summary.findings[0].startMs, 1000);
  assert.equal(summary.findings[0].endMs, 2000);
  assert.match(summary.findings[0].message, /may have restarted a sentence/);
  assert.doesNotMatch(JSON.stringify(summary), /Sample answer text/);
  assert.equal(batches[0].sessionId, summary.sessionId);
  assert.equal(batches[0].startMs, 143000);
  assert.equal(batches[0].endMs, 143200);
  assert.equal(batches[0].partial, true);

  listeners.get('session:started')();
  const abandonedTelemetry = sandbox.interviewTelemetry;
  abandonedTelemetry.addGaze({ gds: 5, osr: 20 });
  pageEvents.get('pagehide')();
  assert.equal(sandbox.interviewTelemetry, null);
  assert.equal(brainResets, 2);
  now += 200;
  abandonedTelemetry.finish();
  assert.equal(batches.length, 1);
});
