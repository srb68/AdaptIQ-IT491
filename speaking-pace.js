/* Browser-local speech feedback from recognition events. */
const RESTART_CUE = /(?:^|[.!?] ) *(?:(?:actually|sorry)[, ]+)?(?:let me (?:start (?:again|over)|restart)|i(?:['’]ll| will) start (?:again|over)) *(?:[.!?]|$)/iu;
const INTERRUPTED_OPENING = /(?:^|[.!?] ) *([a-z]+ [a-z]+)(?: [a-z]+)* *(?:—|–|--|…|\.{3}) *\1\b/iu;
const REPEATED_OPENING = /(?:^|[.!?] ) *([a-z]+ [a-z]+ [a-z]+)(?: [a-z]+)*? \1 [a-z]+/iu;

function restartReason(text) {
  const normalized = text.trim().replace(/\s+/gu, ' ');
  if (INTERRUPTED_OPENING.test(normalized) || REPEATED_OPENING.test(normalized)) {
    return 'The opening words of a sentence were repeated.';
  }
  if (RESTART_CUE.test(normalized)) return 'Transcript contains an explicit start-over phrase.';
  return null;
}

const REFLECTION_COPY = {
  faster: {
    message: 'You spoke faster in this part of your answer than your typical pace in this interview.',
    suggestion: 'If you’d like to try a different pace, you could take a brief pause between your main points.',
  },
  slower: {
    message: 'You spoke more slowly in this part of your answer than your typical pace in this interview.',
    suggestion: 'You could reflect on whether that pace gave you time to explain your point the way you wanted.',
  },
  pause: {
    message: 'There was a pause between parts of your answer.',
    suggestion: 'If you’d like, think about whether the pause gave you time to gather your thoughts.',
  },
  possible_restart: {
    message: 'You may have restarted a sentence here.',
    suggestion: 'If you’d like, reflect on whether beginning the sentence again helped you express your point.',
  },
};

function createSpeakingPace({
  windowMs = 15000, threshold = 0.25, minWindows = 3, minConfidence = 0.6,
  pauseThresholdMs = 3000,
  now = () => performance.now(),
} = {}) {
  if (!Number.isSafeInteger(windowMs) || windowMs <= 0 ||
      !Number.isFinite(threshold) || threshold <= 0 ||
      !Number.isSafeInteger(minWindows) || minWindows < 2 ||
      !Number.isFinite(minConfidence) || minConfidence < 0 || minConfidence > 1 ||
      !Number.isSafeInteger(pauseThresholdMs) || pauseThresholdMs <= 0) {
    throw new RangeError('Invalid speaking pace settings');
  }

  let sessionId, origin, answer, episode, observations, answerMeasurements, answers, attempt;
  let moments, pauseTimingByAnswer, previousSpeechEnd;
  let speaking = false;
  const offset = () => Math.max(0, Math.round(now() - origin));

  function saveEpisode(endMs) {
    if (!episode) return;
    answer.episodes.push({
      ...episode,
      endMs: episode.endMs ?? endMs,
      usable: episode.endMs != null && episode.words > 0 && episode.usable,
    });
    if (episode.words > 0 && episode.endMs != null && episode.endMs <= endMs) {
      answer.restartChecked = true;
    }
    if (episode.restartReason && episode.endMs != null && episode.endMs <= endMs) {
      moments.push({
        questionId: answer.questionId, answerId: answer.answerId,
        startMs: episode.startMs, endMs: episode.endMs, kind: 'possible_restart',
        reason: episode.restartReason,
      });
    }
    episode = null;
  }

  function closeAnswer(endMs) {
    if (!answer) return;
    saveEpisode(endMs);
    answers.push({
      questionId: answer.questionId, answerId: answer.answerId,
      startMs: answer.startMs, endMs, answerLengthMs: endMs - answer.startMs,
      pauseStatus: pauseTimingByAnswer[answer.answerId] === 'available' ? 'ok' : 'not enough data',
      restartStatus: answer.restartChecked ? 'ok' : 'not enough data',
    });
    if (!answer.invalid) {
      const windows = new Map();
      for (const segment of answer.episodes) {
        const first = Math.floor((segment.startMs - answer.startMs) / windowMs);
        const last = Math.max(first, Math.ceil((segment.endMs - answer.startMs) / windowMs) - 1);
        for (let index = first; index <= last; index++) {
          if (!segment.usable || first !== last) windows.set(index, null);
          else if (windows.get(index) !== null) {
            windows.set(index, (windows.get(index) ?? 0) + segment.words);
          }
        }
      }
      for (const [index, words] of windows) {
        const startMs = answer.startMs + index * windowMs;
        if (words === null || startMs + windowMs > endMs) continue;
        observations.push({
          questionId: answer.questionId, answerId: answer.answerId,
          startMs, endMs: startMs + windowMs, kind: 'pace',
          wpm: words * 60000 / windowMs,
        });
      }
      // When individual utterances cross window boundaries, the full answer
      // still supplies an elapsed-time rate if all of its speech was timed.
      const duration = endMs - answer.startMs;
      if (duration >= windowMs && answer.episodes.length &&
          answer.episodes.every(segment => segment.usable && segment.endMs <= endMs)) {
        const words = answer.episodes.reduce((total, segment) => total + segment.words, 0);
        answerMeasurements.push({
          questionId: answer.questionId, answerId: answer.answerId,
          startMs: answer.startMs, endMs, kind: 'pace',
          wpm: words * 60000 / duration,
        });
      }
    }
    answer = null;
  }

  function next(questionId, unavailable = false) {
    if (!observations) return;
    if (answer?.questionId === String(questionId)) return;
    const startMs = offset();
    const pending = episode && !episode.words;
    closeAnswer(startMs);
    answer = {
      questionId: String(questionId), answerId: String(++attempt), startMs,
      episodes: [], invalid: unavailable || speaking || Boolean(pending),
    };
    pauseTimingByAnswer[answer.answerId] = 'unavailable';
    previousSpeechEnd = null;
  }

  function interrupt() {
    if (answer) answer.invalid = true;
    if (episode?.endMs != null) saveEpisode(offset());
    episode = null;
    previousSpeechEnd = null;
    speaking = false;
  }

  function clear() {
    answer = episode = observations = answerMeasurements = answers = null;
    moments = pauseTimingByAnswer = previousSpeechEnd = null;
    speaking = false;
  }

  return {
    start(id, questionId, unavailable) {
      origin = now();
      sessionId = id;
      observations = [];
      answerMeasurements = [];
      answers = [];
      moments = [];
      pauseTimingByAnswer = {};
      attempt = 0;
      answer = episode = null;
      next(questionId, unavailable);
      return origin;
    },
    next,
    speechStart() {
      if (speaking) previousSpeechEnd = null;
      speaking = true;
      if (!answer) return;
      // An unresolved preceding episode makes subsequent final results ambiguous.
      const usable = !episode || (episode.endMs != null && episode.words > 0);
      if (!usable) answer.invalid = true;
      saveEpisode(offset());
      episode = { startMs: offset(), endMs: null, words: 0, usable };
    },
    speechEnd() {
      speaking = false;
      if (episode && episode.endMs === null) {
        const endMs = offset();
        if (endMs <= episode.startMs) {
          previousSpeechEnd = null;
          return;
        }
        episode.endMs = endMs;
        if (previousSpeechEnd != null && previousSpeechEnd <= episode.startMs) {
          pauseTimingByAnswer[answer.answerId] = 'available';
          if (episode.startMs - previousSpeechEnd >= pauseThresholdMs) {
            moments.push({
              questionId: answer.questionId, answerId: answer.answerId,
              startMs: previousSpeechEnd, endMs: episode.startMs, kind: 'pause',
              reason: 'Gap between timed speech segments reached the pause threshold.',
            });
          }
        }
        previousSpeechEnd = episode.endMs;
      } else {
        previousSpeechEnd = null;
      }
    },
    finalResult(text, confidence) {
      if (!episode) {
        if (answer) answer.invalid = true;
        return;
      }
      episode.words += text.split(/\s+/u).filter(token => /[\p{L}\p{N}]/u.test(token)).length;
      episode.restartReason ??= restartReason(text);
      if (Number.isFinite(confidence) && confidence < minConfidence) episode.usable = false;
    },
    breakPauseTiming() {
      previousSpeechEnd = null;
    },
    recognitionEnded(preservePauseTiming = false) {
      if (!preservePauseTiming) previousSpeechEnd = null;
      if (speaking) interrupt();
      else if (answer) saveEpisode(offset());
    },
    interrupt,
    finish(endTime = now()) {
      if (!observations) return null;
      const endMs = Math.max(answer?.startMs ?? 0, Math.round(endTime - origin));
      closeAnswer(endMs);
      const useAnswerPace = observations.length < minWindows && answerMeasurements.length >= minWindows;
      const measuredPace = useAnswerPace ? answerMeasurements : observations;
      const ordered = measuredPace.map(window => window.wpm).sort((a, b) => a - b);
      const middle = Math.floor(ordered.length / 2);
      const baselineWpm = ordered.length % 2 ? ordered[middle] :
        (ordered[middle - 1] + ordered[middle]) / 2;
      const reliable = ordered.length >= minWindows && baselineWpm > 0;
      const paceMeasurements = measuredPace.sort((a, b) => a.startMs - b.startMs)
        .map(({ kind, ...window }) => ({
          ...window,
          relativeChange: reliable ? (window.wpm - baselineWpm) / baselineWpm : null,
        }));
      const paceFindings = paceMeasurements
        .filter(window => window.relativeChange !== null && Math.abs(window.relativeChange) >= threshold)
        .map(window => ({ ...window, kind: 'pace', baselineWpm }));
      const measuredAnswers = new Set(paceMeasurements.map(window => window.answerId));
      for (const item of answers) {
        item.paceStatus = reliable && measuredAnswers.has(item.answerId) ? 'ok' : 'not enough data';
      }
      const checks = answers.flatMap(item => [item.paceStatus, item.pauseStatus, item.restartStatus]);
      const findings = [...paceFindings, ...moments.filter(moment => moment.endMs <= endMs)]
        .sort((a, b) => a.startMs - b.startMs)
        .map(finding => {
          const pattern = finding.kind === 'pace'
            ? (finding.relativeChange > 0 ? 'faster' : 'slower')
            : finding.kind;
          return { ...finding, ...REFLECTION_COPY[pattern] };
        });
      const summary = {
        version: 1, sessionId, status: reliable ? 'ok' : 'not enough data',
        analysisStatus: checks.every(check => check === 'ok') ? 'ok' :
          checks.includes('ok') ? 'partial' : 'not enough data',
        answers, baselineWpm: reliable ? baselineWpm : null, paceMeasurements,
        pauseTimingByAnswer, findings,
      };
      if (useAnswerPace) summary.paceBasis = 'answer_duration';
      clear();
      return summary;
    },
    clear,
  };
}

if (typeof module !== 'undefined' && module.exports) module.exports = createSpeakingPace;
