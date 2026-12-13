const TELEMETRY_BATCH_MS = 500;

function createTelemetryBatcher(sessionId, startedAt, onBatch, {
  now = () => performance.now(),
  schedule = setTimeout,
  cancel = clearTimeout,
} = {}) {
  let pending = null;
  let timer = null;
  let closed = false;

  function discardPending() {
    if (timer !== null) cancel(timer);
    timer = null;
    pending = null;
  }

  function publish(endMs) {
    const batch = pending;
    discardPending();
    if (!batch || endMs <= batch.startMs) return;

    const gaze = batch.gaze && {
      samples: batch.gaze.samples,
      gds: batch.gaze.gdsSum / batch.gaze.samples,
      osr: batch.gaze.osrSum / batch.gaze.samples,
      ...batch.gaze.position,
    };
    onBatch({
      sessionId,
      startMs: batch.startMs,
      endMs,
      partial: endMs - batch.startMs < TELEMETRY_BATCH_MS,
      audio: batch.audio,
      gaze,
    });
  }

  function getWindow() {
    if (closed) return null;
    const elapsed = now() - startedAt;
    const startMs = Math.floor(elapsed / TELEMETRY_BATCH_MS) * TELEMETRY_BATCH_MS;
    if (pending?.startMs === startMs) return pending;
    if (pending) publish(pending.startMs + TELEMETRY_BATCH_MS);
    if (closed) return null;

    const endMs = startMs + TELEMETRY_BATCH_MS;
    const batch = { startMs, audio: null, gaze: null };
    pending = batch;
    timer = schedule(() => {
      if (pending === batch) publish(endMs);
    }, Math.ceil(endMs - elapsed));
    return batch;
  }

  function addAudio({ ves, pvs, silr, sr }) {
    if (![ves, pvs, silr, sr].every(Number.isFinite)) return;
    const batch = getWindow();
    if (!batch) return;

    const previous = batch.audio;
    batch.audio = {
      samples: (previous?.samples ?? 0) + 1,
      ves: Math.max(previous?.ves ?? ves, ves),
      pvs,
      silr,
      sr,
    };
  }

  function addGaze({ gds, osr, x, y }) {
    if (![gds, osr].every(Number.isFinite)) return;
    const batch = getWindow();
    if (!batch) return;

    batch.gaze ??= { samples: 0, gdsSum: 0, osrSum: 0 };
    batch.gaze.samples++;
    batch.gaze.gdsSum += gds;
    batch.gaze.osrSum += osr;
    if (Number.isFinite(x) && Number.isFinite(y)) batch.gaze.position = { x, y };
  }

  function finish(endedAt = now()) {
    if (closed) return;
    closed = true;
    if (pending) {
      publish(Math.min(Math.floor(endedAt - startedAt), pending.startMs + TELEMETRY_BATCH_MS));
    }
  }

  function discard() {
    closed = true;
    discardPending();
  }

  return { addAudio, addGaze, finish, discard };
}

if (typeof module !== 'undefined') module.exports = createTelemetryBatcher;
