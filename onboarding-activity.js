/* Records a minimal, retry-safe sign-in and onboarding event trail. */
(() => {
  const QUEUE_PREFIX = 'adaptiq.onboarding.events.v1:';
  const STEP_IDS = new Set(['job_details', 'interview_type', 'customize']);
  let activeUserId = null;
  let flushing = false;

  function newEventId() {
    if (crypto.randomUUID) return crypto.randomUUID();
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, char => {
      const random = Math.floor(Math.random() * 16);
      return (char === 'x' ? random : (random & 0x3) | 0x8).toString(16);
    });
  }

  function queueKey() {
    return activeUserId ? `${QUEUE_PREFIX}${activeUserId}` : null;
  }

  function readQueue() {
    const key = queueKey();
    if (!key) return [];
    try {
      const value = JSON.parse(sessionStorage.getItem(key) || '[]');
      return Array.isArray(value) ? value : [];
    } catch {
      return [];
    }
  }

  function writeQueue(events) {
    const key = queueKey();
    if (!key) return;
    try {
      sessionStorage.setItem(key, JSON.stringify(events));
    } catch {
      // Progress recording must never prevent interview setup from working.
    }
  }

  function clearPendingEvents() {
    const key = queueKey();
    if (key) {
      try { sessionStorage.removeItem(key); } catch {}
    }
  }

  async function post(path, body) {
    if (!activeUserId || !window.AdaptIQ_API) return null;
    const response = await window.AdaptIQ_API.authenticatedFetch(path, {
      method: 'POST',
      expectedSessionId: window.AdaptIQ_Auth?.session?.id,
      headers: { 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!response.ok) throw new Error(`Activity request failed (${response.status})`);
    return response.json();
  }

  async function flush() {
    if (flushing || !activeUserId || !window.AdaptIQ_API) return;
    const userId = activeUserId;
    flushing = true;
    try {
      while (activeUserId === userId && readQueue().length) {
        const event = readQueue()[0];
        try {
          await post('/api/onboarding/events', event);
          if (activeUserId !== userId) break;
          writeQueue(readQueue().filter(item => item.event_id !== event.event_id));
        } catch {
          break;
        }
      }
    } finally {
      flushing = false;
      if (activeUserId && activeUserId !== userId) void flush();
    }
  }

  function enqueue(eventType, stepId = null) {
    if (!activeUserId) return;
    const event = {
      event_id: newEventId(),
      event_type: eventType,
      ...(stepId ? { step_id: stepId } : {}),
    };
    writeQueue([...readQueue(), event]);
    void flush();
  }

  async function setAuthState({ signedIn, userId }) {
    if (!signedIn || !userId) {
      activeUserId = null;
      return;
    }
    if (activeUserId && activeUserId !== userId) {
      clearPendingEvents();
    }
    activeUserId = userId;
    void post('/api/onboarding/sign-in').catch(() => {});
    void flush();
  }

  window.addEventListener('adaptiq:auth-state', event => {
    void setAuthState(event.detail || {});
  });
  window.addEventListener('online', () => { void flush(); });

  window.AdaptIQ_OnboardingActivity = {
    clearPendingEvents,
    recordStep(action, stepId) {
      if (!STEP_IDS.has(stepId) || !['completed', 'skipped'].includes(action)) return;
      enqueue(action === 'completed' ? 'step_completed' : 'step_skipped', stepId);
    },
    async start() {
      enqueue('onboarding_started');
      await flush();
      if (!activeUserId || !window.AdaptIQ_API) return null;
      try {
        const response = await window.AdaptIQ_API.authenticatedFetch('/api/onboarding/progress');
        if (!response.ok) return null;
        return await response.json();
      } catch {
        return null;
      }
    },
    complete() {
      enqueue('onboarding_completed');
    },
  };

  window.AdaptIQAuthReady?.then(() => {
    const user = window.AdaptIQ_Auth?.user;
    if (user?.id) void setAuthState({ signedIn: true, userId: user.id });
  }).catch(() => {});
})();
