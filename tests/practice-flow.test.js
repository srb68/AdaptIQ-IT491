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
const onboardingDashboard = readPage('onboarding-dashboard.html');

const interviewSessionId = '00000000-0000-4000-8000-000000000001';
const help = { requestType: 'help', questionText: 'Tell me about a project.', message: 'Built-in tip.' };

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

function loadCoachingClient(respond) {
  const events = [];
  const requests = [];
  const authEvents = [];
  const waitTimers = new Map();
  let nextRequest = 0;
  const window = { dispatchEvent(event) { authEvents.push(event); } };
  const start = interview.indexOf('const ClaudeClient =');
  const end = interview.indexOf('window.ClaudeClient = ClaudeClient;', start);
  const context = vm.createContext({
    window, AbortController, AbortSignal, CustomEvent,
    console: { error() {} },
    setTimeout(callback, delay) {
      if (delay === 1500) {
        const timer = Symbol();
        waitTimers.set(timer, callback);
        return timer;
      }
      return setTimeout(callback, delay <= 2000 ? 0 : delay);
    },
    clearTimeout(timer) {
      if (typeof timer === 'symbol') waitTimers.delete(timer);
      else clearTimeout(timer);
    },
    crypto: { randomUUID: () => `10000000-0000-4000-8000-${String(++nextRequest).padStart(12, '0')}` },
    Bus: { emit(type, feedback) { events.push({ type, ...feedback }); } },
    async fetch(url, options) {
      const request = { url, ...options, method: options.method || 'GET' };
      requests.push(request);
      return respond(request);
    },
  });
  vm.runInContext(readPage('api-client.js'), context);
  vm.runInContext(interview.slice(start, end) + 'window.ClaudeClient = ClaudeClient;', context);
  const client = window.ClaudeClient;
  client.startSession(interviewSessionId, 0);
  return {
    client, events, requests, authEvents, window,
    reachWaitingLimit() {
      const callbacks = [...waitTimers.values()];
      waitTimers.clear();
      callbacks.forEach(callback => callback());
      return callbacks.length;
    },
    signIn() {
      window.AdaptIQ_Auth = { session: { id: 'clerk-session', async getToken() { return 'clerk-session-token'; } } };
    },
  };
}

function pendingResponse(body) {
  return Response.json({
    interviewSessionId: body.interviewSessionId, requestId: body.requestId,
    status: 'pending', expiresInMs: 45000,
  }, { status: 202, headers: { 'Retry-After': '2' } });
}

test('coaching shows a pending status after 1.5 seconds and continues polling the job', async () => {
  const pollStarted = deferred();
  const pollResult = deferred();
  let payload;
  const { client, events, requests, signIn, reachWaitingLimit } = loadCoachingClient(request => {
    if (request.method === 'POST') {
      payload = JSON.parse(request.body);
      return pendingResponse(payload);
    }
    pollStarted.resolve();
    return pollResult.promise;
  });
  await client.generate(help);
  assert.equal(requests.length, 0);
  assert.equal(events.pop().message, 'Built-in tip.');

  signIn();
  const work = client.generate(help);
  await pollStarted.promise;
  assert.equal(requests[0].url, '/api/v1/coaching');
  assert.equal(requests[0].headers.Authorization, 'Bearer clerk-session-token');
  assert.equal(payload.interviewSessionId, interviewSessionId);
  assert.equal(payload.questionText, help.questionText);
  assert.equal(requests[1].headers.Authorization, 'Bearer clerk-session-token');
  assert.equal(requests[1].url, `/api/v1/coaching/${interviewSessionId}/${payload.requestId}`);
  assert.match(events[0].message, /Preparing feedback.*keep practicing/);
  assert.equal(reachWaitingLimit(), 1);
  assert.equal(events[1].message, 'Feedback is taking a little longer. You can keep practicing.');
  assert.equal(requests[1].signal.aborted, false);
  await client.generate(help);
  assert.equal(requests.length, 2);
  assert.equal(events.length, 2);

  pollResult.resolve(Response.json({
    interviewSessionId, requestId: payload.requestId, status: 'completed', text: 'Use a specific example.',
  }));
  await work;
  assert.equal(events[2].message, 'Use a specific example.');
  assert.equal(requests.length, 2);
});

test('coaching releases the visible wait even when the initial submission is slow', async () => {
  const postStarted = deferred();
  const postResult = deferred();
  let payload;
  const { client, events, requests, signIn, reachWaitingLimit } = loadCoachingClient(request => {
    if (request.method === 'POST') {
      payload = JSON.parse(request.body);
      postStarted.resolve();
      return postResult.promise;
    }
    return Response.json({
      interviewSessionId, requestId: payload.requestId, status: 'completed', text: 'Try a concrete example.',
    });
  });
  signIn();
  const work = client.generate(help);
  await postStarted.promise;
  assert.equal(events.length, 1);
  assert.equal(reachWaitingLimit(), 1);
  assert.equal(events.at(-1).message, 'Feedback is taking a little longer. You can keep practicing.');
  assert.equal(requests[0].signal.aborted, false);

  postResult.resolve(pendingResponse(payload));
  await work;
  assert.deepEqual(requests.map(request => request.method), ['POST', 'GET']);
  assert.equal(events.length, 3);
  assert.equal(events[2].message, 'Try a concrete example.');
});

test('coaching handles quota, queue capacity, expiration, provider failure and sign-in interruption', async () => {
  const responses = [
    () => new Response(null, { status: 429, headers: { 'Retry-After': '8' } }),
    () => Response.json({ error: { code: 'COACHING_QUEUE_FULL' } }, { status: 503 }),
    () => new Response(null, { status: 503 }),
    request => pendingResponse(JSON.parse(request.body)),
    () => new Response(null, { status: 410 }),
    request => pendingResponse(JSON.parse(request.body)),
    () => Response.json({ status: 'unavailable', error: { code: 'COACHING_PROVIDER_UNAVAILABLE' } }, { status: 502 }),
    () => Response.json({ sign_in_required: true, error: { code: 'SESSION_ACCESS_DENIED' } }, { status: 401 }),
  ];
  const { client, events, authEvents, signIn, reachWaitingLimit } = loadCoachingClient(request => responses.shift()(request));
  signIn();
  await client.generate(help);
  assert.match(events.pop().message, /coaching limit.*8 seconds/);
  await client.generate(help);
  assert.match(events.pop().message, /coaching is busy/i);
  await client.generate(help);
  assert.match(events.pop().message, /temporarily unavailable/);
  await client.generate(help);
  assert.match(events.pop().message, /feedback expired/);
  await client.generate(help);
  assert.equal(events.pop().message, 'Coaching feedback is temporarily unavailable. You can keep practicing.');
  assert.equal(reachWaitingLimit(), 0);
  await client.generate(help);
  assert.equal(authEvents[0].type, 'adaptiq:sign-in-required');
  assert.equal(authEvents[0].detail.code, 'SESSION_ACCESS_DENIED');
  assert.equal(events.pop().message, 'Built-in tip.');
});

test('coaching retries with the same ID and cancels a job when the question changes', async () => {
  const pollStarted = deferred();
  const lateResult = deferred();
  const cancelled = deferred();
  let payload;
  const { client, events, requests, signIn, reachWaitingLimit } = loadCoachingClient(request => {
    if (request.method === 'DELETE') {
      cancelled.resolve();
      return new Response(null, { status: 204 });
    }
    if (request.method === 'POST') {
      if (!payload) {
        payload = JSON.parse(request.body);
        throw new TypeError('Connection interrupted after submit');
      }
      return pendingResponse(payload);
    }
    pollStarted.resolve();
    return lateResult.promise;
  });
  signIn();
  const work = client.generate(help);
  await pollStarted.promise;
  assert.equal(requests[0].body, requests[1].body);
  client.changeQuestion(1);
  assert.equal(requests[2].signal.aborted, true);
  lateResult.resolve(Response.json({
    interviewSessionId, requestId: payload.requestId, status: 'completed', text: 'Stale feedback',
  }));
  await work;
  await cancelled.promise;
  assert.equal(reachWaitingLimit(), 0);
  assert.deepEqual(requests.map(request => request.method), ['POST', 'POST', 'GET', 'DELETE']);
  assert.equal(requests[3].url, requests[2].url);
  assert.equal(events.at(-1).message, 'Ask for a tip on this question.');
  assert.ok(!events.some(event => event.message === 'Stale feedback'));
});

test('coaching does not submit the previous interview context after a Clerk session change', async () => {
  const tokenRequested = deferred();
  const token = deferred();
  const { client, requests, window } = loadCoachingClient(() => {
    assert.fail('Coaching should not send a request after the Clerk session changes');
  });
  window.AdaptIQ_Auth = { session: {
    id: 'old-session', getToken() { tokenRequested.resolve(); return token.promise; },
  } };
  const work = client.generate(help);
  await tokenRequested.promise;
  window.AdaptIQ_Auth = { session: { id: 'new-session', async getToken() { return 'new-token'; } } };
  token.resolve('old-token');
  await work;
  assert.equal(requests.length, 0);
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

test('dashboard Settings attaches its controls after parsing and restores focus on close', () => {
  const start = interview.indexOf('// The dashboard and its Settings panel are below this script.');
  assert.notEqual(start, -1);
  const end = interview.indexOf("const dd  = document.getElementById('account-dropdown');", start);
  const document = pageElements();
  const listeners = new Map();
  const getElementById = document.getElementById;
  let parsed = false;
  document.getElementById = id => parsed ? getElementById(id) : null;
  document.addEventListener = (event, listener) => listeners.set(event, listener);
  vm.runInNewContext(interview.slice(start, end), { document, window: {} });
  parsed = true;
  const modal = document.getElementById('settings-modal');
  const opener = document.getElementById('open-settings-btn-session');
  const close = document.getElementById('settings-modal-close');
  let hidden = true;
  let focused;
  modal.classList = {
    contains: () => hidden,
    add() { hidden = true; },
    remove() { hidden = false; },
  };
  close.focus = () => { focused = close; };
  opener.focus = () => { focused = opener; };
  listeners.get('DOMContentLoaded')();
  opener.listeners.click({ currentTarget: opener });
  assert.equal(hidden, false);
  assert.equal(focused, close);
  close.listeners.click();
  assert.equal(hidden, true);
  assert.equal(focused, opener);
  opener.listeners.click({ currentTarget: opener });
  listeners.get('keydown')({ key: 'Escape' });
  assert.equal(hidden, true);
});

test('the first dashboard walkthrough is optional and its outcome is saved per account', () => {
  const marker = "const STORAGE_KEY = 'adaptiq-studio-walkthrough-complete'";
  const start = interview.indexOf(marker);
  assert.notEqual(start, -1);
  const begin = interview.lastIndexOf('<script>', start) + '<script>'.length;
  const document = pageElements();
  const modal = document.getElementById('walkthrough-modal');
  const modalClasses = new Set(['hidden']);
  modal.classList = {
    add: name => modalClasses.add(name),
    remove: name => modalClasses.delete(name),
    contains: name => modalClasses.has(name),
  };
  const actions = [];
  const storage = new Map();
  const window = {
    AdaptIQ_Auth: { user: { id: 'first-user' } },
    AdaptIQ_UI: {
      showScreen(screen) { actions.push(screen); },
      startSession() { actions.push('start'); },
    },
    dispatchEvent(event) { actions.push(event.detail.status); },
  };
  document.createElement = () => ({});
  document.addEventListener = () => {};
  document.getElementById('walkthrough-title').focus = () => {};
  document.getElementById('walkthrough-list').appendChild = () => {};
  document.getElementById('walkthrough-progress').appendChild = () => {};
  vm.runInNewContext(interview.slice(begin, interview.indexOf('</script>', start)), {
    document, window, CustomEvent,
    localStorage: {
      getItem: key => storage.get(key),
      setItem: (key, value) => storage.set(key, value),
    },
  });
  const click = id => document.getElementById(id).listeners.click();
  window.AdaptIQ_Walkthrough.startForPractice();
  assert.deepEqual(actions, ['dashboard']);
  assert.equal(modal.classList.contains('hidden'), false);
  click('walkthrough-exit-btn');
  assert.deepEqual(actions, ['dashboard', 'walkthrough_skipped', 'start']);
  assert.equal(modal.classList.contains('hidden'), true);
  window.AdaptIQ_Walkthrough.startForPractice();
  assert.deepEqual(actions.slice(-2), ['dashboard', 'start']);
  window.AdaptIQ_Walkthrough.open({ fromSettings: true });
  click('walkthrough-skip-btn');
  assert.deepEqual(actions.slice(-2), ['dashboard', 'start']);
  window.AdaptIQ_Auth.user = { id: 'second-user' };
  window.AdaptIQ_Walkthrough.startForPractice();
  assert.equal(actions.at(-1), 'dashboard');
  assert.equal(modal.classList.contains('hidden'), false);
  click('walkthrough-next-btn');
  click('walkthrough-next-btn');
  click('walkthrough-next-btn');
  assert.deepEqual(actions.slice(-2), ['walkthrough_completed', 'start']);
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
});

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
  const setupScript = interview.slice(begin, interview.indexOf('</script>', bank));
  for (const [, id] of setupScript.matchAll(/\$\('([^']+)'\)\.addEventListener/g)) {
    assert.ok(interview.includes(`id="${id}"`), `setup listener has no element: ${id}`);
  }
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
  const aiResponse = deferred();
  const stored = new Map();
  vm.runInNewContext(interview.slice(begin, interview.indexOf('</script>', bank)), {
    document,
    sessionStorage: {
      getItem: key => stored.get(key) ?? null,
      setItem: (key, value) => stored.set(key, value),
      removeItem: key => stored.delete(key),
    },
    AbortSignal,
    fetch: () => aiResponse.promise,
    console: { warn() {} },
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
  const priorQuestionCount = renderedQuestions.length;
  document.getElementById('api-key-input').value = 'test-key';
  const generation = click('setup-generate-btn');
  assert.ok(renderedQuestions.length > priorQuestionCount);
  assert.equal(document.getElementById('setup-generate-btn').disabled, true);
  aiResponse.resolve(new Response(null, { status: 503 }));
  await generation;
  assert.equal(document.getElementById('setup-generate-btn').disabled, false);
  assert.match(document.getElementById('setup-error').textContent, /questions shown below/);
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
  const coachingActions = [];
  const ClaudeClient = {
    startSession(id, index) { coachingActions.push(['start', id, index]); },
    changeQuestion(index) { coachingActions.push(['question', index]); },
    endSession() { coachingActions.push(['end']); },
  };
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
      assert.deepEqual(coachingActions.at(-1), ['end']);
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
    window: { AudioEngine, QuestionManager, SensorManager, BrainManager, ClaudeClient,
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
  assert.deepEqual(coachingActions, [['start', summary.sessionId, 0], ['end']]);
  assert.equal(batches[0].startMs, 143000);
  assert.equal(batches[0].endMs, 143200);
  assert.equal(batches[0].partial, true);

  listeners.get('session:started')();
  listeners.get('question:changed')({ index: 1 });
  assert.deepEqual(coachingActions.at(-1), ['question', 1]);
  const abandonedTelemetry = sandbox.interviewTelemetry;
  abandonedTelemetry.addGaze({ gds: 5, osr: 20 });
  pageEvents.get('pagehide')();
  assert.deepEqual(coachingActions.at(-1), ['end']);
  assert.equal(sandbox.interviewTelemetry, null);
  assert.equal(brainResets, 2);
  now += 200;
  abandonedTelemetry.finish();
  assert.equal(batches.length, 1);
});
