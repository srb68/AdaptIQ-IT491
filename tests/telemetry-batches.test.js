const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const createTelemetryBatcher = require('../telemetry-batches.js');

function clock(startedAt) {
  let time = startedAt;
  const timers = new Map();
  return {
    timers,
    at(ms) { time = ms; },
    options: {
      now: () => time,
      schedule(callback, delay) {
        const id = Symbol();
        timers.set(id, { callback, due: time + delay });
        return id;
      },
      cancel(id) { timers.delete(id); },
    },
  };
}

test('groups updates in 500 ms windows and publishes the selected fields', () => {
  const time = clock(100);
  const output = [];
  const telemetry = createTelemetryBatcher('first', 100, batch => output.push(batch), time.options);
  telemetry.addGaze({ gds: 10, osr: 40, x: 12, y: 23 });
  time.at(365);
  telemetry.addGaze({ gds: 20, osr: 50, x: 21, y: 32, landmarks: [12] });
  telemetry.addAudio({ ves: 10, pvs: 5, silr: 10, sr: 15, transcript: 'excluded' });
  time.at(599);
  telemetry.addAudio({ ves: 4, pvs: 8, silr: 13, sr: 20 });
  assert.equal(output.length, 0);
  assert.equal(time.timers.size, 1);
  const [timer] = time.timers.values();
  assert.equal(timer.due, 600);
  time.at(600);
  timer.callback();

  assert.deepEqual(output[0], {
    sessionId: 'first', startMs: 0, endMs: 500, partial: false,
    audio: { samples: 2, ves: 10, pvs: 8, silr: 13, sr: 20 },
    gaze: { samples: 2, gds: 15, osr: 45, x: 21, y: 32 },
  });
  assert.equal(time.timers.size, 0);
  time.at(3100);
  telemetry.finish();
  assert.equal(output.length, 1);
});

test('keeps sessions separate when a timer is delayed, a session ends, or a tab closes', () => {
  const time = clock(0);
  const output = [];
  const first = createTelemetryBatcher('first', 0, batch => output.push(batch), time.options);
  first.addGaze({ gds: 4, osr: 10 });
  const [delayedTimer] = time.timers.values();
  time.at(500);
  first.addGaze({ gds: 6, osr: 20 });
  delayedTimer.callback();
  assert.equal(output.length, 1);
  time.at(720);
  const second = createTelemetryBatcher('second', 720, batch => output.push(batch), time.options);
  second.addAudio({ ves: 1, pvs: 2, silr: 3, sr: 4 });
  first.finish();
  first.addGaze({ gds: 50, osr: 50 });
  first.finish();
  time.at(1000);
  second.finish();

  assert.deepEqual(output.map(({ sessionId, startMs, endMs, partial }) =>
    [sessionId, startMs, endMs, partial]), [
    ['first', 0, 500, false], ['first', 500, 720, true], ['second', 0, 280, true],
  ]);
  assert.equal(output[1].audio, null);
  assert.equal(output[1].gaze.gds, 6);
  assert.equal(output[2].gaze, null);
  assert.equal(output[2].audio.samples, 1);

  const abandoned = createTelemetryBatcher('abandoned', 1000, batch => output.push(batch), time.options);
  abandoned.addGaze({ gds: 1, osr: 2 });
  const [abandonedTimer] = time.timers.values();
  abandoned.discard();
  time.at(1500);
  abandonedTimer.callback();
  abandoned.finish();
  assert.equal(output.length, 3);
  assert.equal(time.timers.size, 0);
});

test('keeps audio and gaze batches separate for eight simultaneous interviews', () => {
  const time = clock(100);
  const output = [];
  const sessions = Array.from({ length: 8 }, (_, index) => {
    const sessionId = `interview-${index + 1}`;
    const startedAt = index * 10;
    const value = (index + 1) * 10;
    const telemetry = createTelemetryBatcher(sessionId, startedAt, batch => output.push(batch), time.options);
    return { sessionId, startedAt, value, telemetry };
  });

  for (const { value, telemetry } of sessions) {
    telemetry.addAudio({ ves: value + 4, pvs: value + 1, silr: value + 2, sr: value + 3 });
    telemetry.addGaze({ gds: value, osr: value + 2 });
  }
  time.at(450);
  for (const { value, telemetry } of [...sessions].reverse()) {
    telemetry.addAudio({ ves: value, pvs: value + 5, silr: value + 6, sr: value + 7 });
    telemetry.addGaze({ gds: value + 4, osr: value + 6, x: value, y: value + 1 });
  }
  assert.deepEqual(output, []);
  const timers = [...time.timers.values()].sort((a, b) => a.due - b.due);
  assert.deepEqual(timers.map(({ due }) => due), sessions.map(({ startedAt }) => startedAt + 500));
  for (const timer of timers) {
    time.at(timer.due);
    timer.callback();
  }

  assert.deepEqual(output, sessions.map(({ sessionId, value }) => ({
    sessionId, startMs: 0, endMs: 500, partial: false,
    audio: { samples: 2, ves: value + 4, pvs: value + 5, silr: value + 6, sr: value + 7 },
    gaze: { samples: 2, gds: value + 2, osr: value + 4, x: value, y: value + 1 },
  })));
  assert.equal(time.timers.size, 0);
});

test('the live detector updates from batches and requests coaching only for a sustained flag', () => {
  const interview = fs.readFileSync(path.join(__dirname, '..', 'app.html'), 'utf8');
  const detectorStart = interview.indexOf('const AnomalyDetector =');
  const dispatcherEnd = interview.indexOf('window.InterventionDispatcher = InterventionDispatcher;');
  const signalBufferStart = interview.indexOf('class SignalBuffer');
  const signalBufferEnd = interview.indexOf('window.SignalBuffer = SignalBuffer;');
  const subscribers = new Map();
  const requests = [];
  let now = 1000;
  let detect;
  const Bus = {
    on(event, handler) { subscribers.set(event, [...(subscribers.get(event) || []), handler]); },
    emit(event, data) { for (const handler of subscribers.get(event) || []) handler(data); },
  };
  const window = { ClaudeClient: { generate(request) { requests.push(request); } } };
  const context = vm.createContext({
    window, Bus, TELEMETRY_BATCH_MS: 500, Date: { now: () => 1_000_000 + now },
    setInterval(callback, delay) { assert.equal(delay, 500); detect = callback; return 1; },
    clearInterval() {},
  });
  vm.runInContext(interview.slice(signalBufferStart, signalBufferEnd), context);
  vm.runInContext(interview.slice(detectorStart, dispatcherEnd) + 'window.InterventionDispatcher = InterventionDispatcher;', context);
  Bus.emit('profile:selected', { config: {
    cooldown_seconds: 30,
    interventions: { GAZE_LOST: { action: 'claude_response', message: 'Gaze tip' } },
  } });
  window.AnomalyDetector.start();
  for (now = 1500; now <= 12500; now += 500) {
    Bus.emit('signal:batch', { gaze: { gds: 3, osr: 95 } });
    detect();
    assert.equal(requests.length, 0);
  }
  Bus.emit('signal:batch', { gaze: { gds: 3, osr: 95 } });
  detect();
  assert.equal(requests.length, 0);
  now = 14000;
  Bus.emit('signal:batch', { gaze: { gds: 3, osr: 95 } });
  detect();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].flagType, 'GAZE_LOST');
  for (now = 14500; now <= 24500; now += 500) {
    Bus.emit('signal:batch', { gaze: { gds: 3, osr: 95 } });
    detect();
  }
  assert.equal(requests.length, 1);
});
