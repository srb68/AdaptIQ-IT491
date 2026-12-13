# AdaptIQ interview analytics data contract

Version 1 is proposed for team review. this is based off of research on personal speech pace and local processing.

## Live audio and gaze batches

The following field selection is proposed for Perception and telemetry review. The interview page groups the existing sensor scores into a local `signal:batch` event. Each session uses the same random ID and monotonic time origin as the interview analytics. The event contains `sessionId`, session-relative `startMs` and `endMs`, `partial`, and the two summaries below. Windows are 500 ms, start-inclusive and end-exclusive. A missing stream is `null`. Empty windows produce no event.

| Summary | Fields and aggregation |
| --- | --- |
| Gaze | `samples` is the number of gaze updates. `gds` and `osr` are the mean gaze drift score and off-screen ratio. The latest available `x` and `y` are optional and support the technical dashboard’s gaze dot. |
| Audio | `samples` is the number of audio updates. `ves` is the peak vocal energy spike score. `pvs`, `silr`, and `sr` are the latest pitch variability, silence ratio, and speaking-rate deviation scores. |

Audio retains its existing sampling cadence, so some windows contain only gaze. The batch contains numeric metadata only. Transcript, recordings, landmarks, and per-frame history stay out of the event. The local detector and dashboard consume the summaries. AI coaching remains driven by sustained flags with the existing cooldown, Help requests, and coding results.

On **End Session**, close the window at the button-click time and deliver any pending nonempty window of positive duration once for local scoring. A shortened window has `partial: true`. The detector stops checking for new flags before this final update. On page exit or session replacement, discard the pending window, cancel its timer, and ignore late updates from that session. The batcher retains only one window of running summaries and releases it after delivery or discard.

## Input

Pass one JSON object per completed answer from the interview controller to the browser analytics module. Use the same shape whether or not transcription or speech measurements are available.

| Field | Required | Type and meaning |
| --- | --- | --- |
| `sessionId` | Yes | string identifying the interview session. |
| `questionId` | Yes | string identifying the prompt occurrence within the session. |
| `answerId` | Yes |  string identifying the answer attempt within the session. Each retake gets a new ID. |
| `startMs`, `endMs` | Yes | Answer start and end in session-relative milliseconds. |
| `transcriptSegments` | Yes | Array of finalized candidate transcript segments in chronological order. Use `[]` if unavailable. |
| `transcriptSegments[].startMs`, `endMs` | Yes per segment | Segment bounds on the session timeline. |
| `transcriptSegments[].text` | Yes per segment | Nonempty transcript text for that segment. |
| `transcriptSegments[].confidence` | No | Recognizer-reported confidence from 0 to 1, if available and meaningful. |
| `speechWindows` | No | Chronologically ordered, nonoverlapping measurement windows within the answer. |
| `speechWindows[].startMs`, `endMs` | Yes per window | Measurement bounds on the session timeline. |
| `speechWindows[].wordCount` | No | Nonnegative integer count of candidate words in the window. |
| `speechWindows[].speakingMs` | No | Total detected candidate speech duration within the window, in milliseconds. |
| `speechWindows[].pauseCount`, `pauseMs` | No | Detected within-answer pause count and total pause duration, using the producer's agreed pause definition. |
| `speechWindows[].fillerCount` | No | Nonnegative integer count of detected filler events in the window. |

The interview controller establishes `0` when the session starts and supplies a shared monotonic clock to producers. All offsets are nonnegative integers. Intervals are start-inclusive and end-exclusive with `startMs < endMs`. Segment and window bounds must lie within the answer. Durations cannot exceed their window. Omit unavailable measurements and use zero for a measured zero. Each supplied window must carry at least one measurement. Reject unsupported versions and fields outside this contract, including media bytes, recordings, blobs, encoded media, media URLs, and storage references.

```json
{
  "sessionId": "sess_8c31",
  "questionId": "q_02",
  "answerId": "a_02_01",
  "startMs": 42000,
  "endMs": 46000,
  "transcriptSegments": [
    {
      "startMs": 42500,
      "endMs": 45500,
      "text": "I helped the team finish the project."
    }
  ],
  "speechWindows": [
    {
      "startMs": 42000,
      "endMs": 46000,
      "wordCount": 7,
      "speakingMs": 3000
    }
  ]
}
```

## Processing and results

Compute feedback in the candidate's browser. Use approximately 15-second windows anchored at the answer start and calculate pace as `wordCount * 60000 / (endMs - startMs)`. This includes pauses within the window. Keep the existing speaking-time WPM metric distinct. Suppress pace findings when there are too few usable windows or the transcript is unreliable. PY&DS and Perception still need to agree on eligibility and confidence rules, including how to handle short final windows. Use a personal median when enough eligible observations exist. Describe measured speech pace as coaching feedback.

Return a versioned summary to the frontend with `sessionId`, and a required `findings` array that can be empty. Each finding carries `questionId`, `answerId`, `startMs`, `endMs`, and `kind`. A `pace` finding also carries numeric `wpm` and may carry numeric `baselineWpm`. Finding offsets use the same clock as inputs so the UI can place feedback on the interview timeline. Optional self-reported stress is outside this version of the analytics input and result.

The Python implementation, `backend.sentiment_tracker.analyze_pace`, accepts the same data as `prepare_sessions` and returns summaries keyed by session ID. Its provisional defaults are 15-second full windows, a 25% relative deviation from the median within the student's session, three usable windows, and a minimum confidence of 0.6 when supplied. Each default can be configured. A measured word count can span multiple adjacent intervals that cover the entire window. Otherwise, the implementation counts words from nonoverlapping transcript segments wholly within the window. An empty transcript or a low-confidence segment overlapping the window makes the window ineligible. A summary has status `not enough data` when too few windows qualify or the median is zero, and `ok` when a comparison was made. Pace findings describe measured changes for coaching.

The interview page computes and shows this feedback in the browser. Set `window.AdaptIQPaceConfig` in `config.js` to override `windowMs`, `threshold`, `minWindows`, or `minConfidence`. The browser implementation uses the existing recognizer's speech start, speech end, and final transcript events. It skips windows with missing, uncertain, or boundary-crossing speech timing. It retains only word counts and timing during the current answer, then only per-window pace observations until the review. The browser's existing speech recognition service provides the transcript. The pace calculation and its findings stay in the tab.

`backend.sentiment_tracker.analyze_answer_moments` accepts the same inputs as `prepare_sessions` and returns version 1 summaries keyed by session ID. Its `pause_threshold_ms` defaults to 3000 ms. It flags gaps at or above that threshold between timed transcript segments from the same answer and accounts for overlapping segments. Leading and trailing gaps and time between answers are excluded. Each answer's `pauseTimingByAnswer` entry is `unavailable` when fewer than two timed segments are supplied. Producers should supply `[]` when segment timing is unavailable. Aggregate speech windows do not locate individual pauses.

A possible restart is a moment when someone appears to begin a sentence again. The detector looks within a timed transcript result for at least two opening words repeated after an interruption marker (a dash or ellipsis), or three opening words repeated without punctuation and followed by more speech. Standalone start-over phrases such as “Let me start again” also count as evidence. A phrase followed by additional words in the same clause, such as “Let me start again was the phrase I practiced,” is excluded. The finding covers the containing segment because word-level timing is unavailable. Both `pause` and `possible_restart` findings include a `reason` and use the shared finding IDs and time bounds.

The browser applies the same cue rule and restarts recognition after each utterance to obtain more speech boundaries. It can compare speech before and after a clean restart when the browser reports that audio capture resumed within 250 ms. An unmeasured or longer interruption, network failure, mute, or question change breaks continuity for pause detection. The interview review shows the speech feedback when the candidate ends the session. Set `window.AdaptIQPaceConfig.pauseThresholdMs` in `config.js` to change the browser's default of 3000 ms.

## Dashboard response

The browser passes the response object as `paceSummary` on the `session:end` event. For Python callers, `backend.sentiment_tracker.analyze_session(data)` returns a dictionary keyed by session ID. Serialize the value for the requested session to get the same response shape. Empty input yields an empty dictionary.

| Field | Meaning |
| --- | --- |
| `version`, `sessionId` | Schema version and the interview session identifier. |
| `analysisStatus` | `ok` when all answer checks ran, `partial` when some ran, or `not enough data` when none ran. |
| `status` | Existing session-level pace comparison status. `ok` means a usable baseline exists. |
| `answers` | Answer records in interview order, including answers with no speech evidence. Use `answerId` to join measurements and findings. `questionId` identifies the prompt. |
| `answers[].answerLengthMs` | Elapsed answer time, calculated as `endMs - startMs`. It includes silence within the answer interval. In the browser, the interval runs from when the prompt becomes active to the next prompt or session end. |
| `answers[].paceStatus`, `pauseStatus`, `restartStatus` | Each is `ok` when the check had usable evidence and `not enough data` otherwise. Pace needs a session baseline and at least one measured window in that answer. Pause needs a timed speech pair. Restart needs timed transcript evidence. |
| `baselineWpm` | Median session pace across eligible windows, or `null` when unavailable. |
| `paceMeasurements` | All eligible pace windows, including those within the threshold. `wpm` is words per minute of elapsed window time. `relativeChange` is `(wpm - baselineWpm) / baselineWpm`, or `null` when the baseline is unavailable. A value of `0.6` means 60% above baseline. |
| `paceBasis` | Browser-only field set to `answer_duration` when too few full windows qualify and at least three answers of at least 15 seconds (or the configured thresholds) have complete speech timing and usable word counts. In that case, all pace measurements and the baseline use whole-answer elapsed time. |
| `recognition` | Browser-only diagnostics on the completed review. Contains recognition support, recognized word count, speech-start and speech-end event counts, and the last recognition error code if present. The browser retries network interruptions up to three consecutive times and retains the error code even if recognition resumes. It contains no transcript text. |
| `overallWpm` | Browser-only overall rate. Recognized words divided by total elapsed interview minutes, rounded to a whole number. Includes pauses and time between answers. It can be available without a pace comparison. `null` means no words were recognized or no interview time elapsed. |
| `findings` | Timeline highlights ordered by start time. `kind` is `pace`, `pause`, or `possible_restart`. Pace highlights include their comparison. The other highlights include a short `reason`. |
| `findings[].message`, `findings[].suggestion` | Draft student-facing observation and optional reflection prompt. See the wording review below before displaying these fields. |
| `pauseTimingByAnswer` | Existing lookup retained for the interview review. Values are `available` or `unavailable`. |

All `startMs` and `endMs` values are offsets from session start. To display an empty state, filter `findings` by answer and kind. An evaluated check with an empty list can display “No moments detected.” A check with `not enough data` can display “Not enough data.” For example, the second answer below can show its length even though its speech checks lack evidence. The response contains derived measurements, timings, and coaching reasons. Audio, video, and transcript text are excluded.

```json
{
  "version": 1,
  "sessionId": "sess_8c31",
  "analysisStatus": "partial",
  "status": "ok",
  "answers": [
    {
      "questionId": "0", "answerId": "1",
      "startMs": 0, "endMs": 45000, "answerLengthMs": 45000,
      "paceStatus": "ok", "pauseStatus": "ok", "restartStatus": "ok"
    },
    {
      "questionId": "1", "answerId": "2",
      "startMs": 45000, "endMs": 51000, "answerLengthMs": 6000,
      "paceStatus": "not enough data", "pauseStatus": "not enough data",
      "restartStatus": "not enough data"
    }
  ],
  "baselineWpm": 100,
  "paceMeasurements": [
    {"questionId": "0", "answerId": "1", "startMs": 0, "endMs": 15000, "wpm": 100, "relativeChange": 0},
    {"questionId": "0", "answerId": "1", "startMs": 15000, "endMs": 30000, "wpm": 100, "relativeChange": 0},
    {"questionId": "0", "answerId": "1", "startMs": 30000, "endMs": 45000, "wpm": 160, "relativeChange": 0.6}
  ],
  "pauseTimingByAnswer": {"1": "available", "2": "unavailable"},
  "findings": [
    {
      "kind": "pause", "questionId": "0", "answerId": "1", "startMs": 5000, "endMs": 8500,
      "reason": "Gap between timed speech segments reached the pause threshold.",
      "message": "There was a pause between parts of your answer.",
      "suggestion": "If you’d like, think about whether the pause gave you time to gather your thoughts."
    },
    {
      "kind": "possible_restart", "questionId": "0", "answerId": "1", "startMs": 8500, "endMs": 14000,
      "reason": "Transcript contains an explicit start-over phrase.",
      "message": "You may have restarted a sentence here.",
      "suggestion": "If you’d like, reflect on whether beginning the sentence again helped you express your point."
    },
    {
      "kind": "pace", "questionId": "0", "answerId": "1", "startMs": 30000, "endMs": 45000,
      "wpm": 160, "baselineWpm": 100, "relativeChange": 0.6,
      "message": "You spoke faster in this part of your answer than your typical pace in this interview.",
      "suggestion": "If you’d like to try a different pace, you could take a brief pause between your main points."
    }
  ]
}
```

## Student reflection wording for team review

The wording below is pending team review. Check that each observation matches the evidence, the suggestion feels optional, and the wording leaves room for different communication styles. Once the team approves, set `window.ADAPTIQ_CONFIG.showReviewedReflectionMessages` to `true` in `config.js` to display the JSON messages and suggestions in the coaching panel. The student can use the observation on its own.

| Pattern | Observation | Optional suggestion |
| --- | --- | --- |
| Pace above session baseline | You spoke faster in this part of your answer than your typical pace in this interview. | If you’d like to try a different pace, you could take a brief pause between your main points. |
| Pace below session baseline | You spoke more slowly in this part of your answer than your typical pace in this interview. | You could reflect on whether that pace gave you time to explain your point the way you wanted. |
| Pause between speech segments | There was a pause between parts of your answer. | If you’d like, think about whether the pause gave you time to gather your thoughts. |
| Possible restart | You may have restarted a sentence here. | If you’d like, reflect on whether beginning the sentence again helped you express your point. |

## Synthetic speech analytics validation

The Python `analyze_session` module was evaluated with its default settings against seven synthetic sessions and an empty input. The [validation suite](tests/test_speech_validation.py) contains the interview inputs and manual labels. The labels cover pace above and below the session median, pauses of at least 3 seconds, and plausible restarts. The fixture authors specified word counts, segment timing, and restart intent directly. No interview recordings or participant data were used.

### Matching rule

A detection matches a label when the session ID, answer ID, and pattern agree and each timestamp differs from the label by at most **250 ms**, inclusive. Pace direction must also agree. The tolerance accommodates small differences in manual boundary placement. The two approximate annotations in the mixed-pattern session differ by 100 ms at each edge. Each detection and label can match once. An unmatched label is a missed moment. An unmatched detection is a false alarm. Precision is correct detections divided by all detections. Recall is correct detections divided by all labels.

### Results

The **proposed screening target**, pending team agreement, is at least **90% precision and 90% recall for each pattern**, plus zero findings in the steady, short, empty, and missing-timing cases. The percentages below describe this fixture set.

| Pattern | Correct | Missed | False alarms | Precision | Recall | Meets proposed target |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| Faster pace | 1 | 0 | 0 | 100% | 100% | Yes |
| Slower pace | 1 | 0 | 0 | 100% | 100% | Yes |
| Longer pause | 2 | 0 | 0 | 100% | 100% | Yes |
| Possible restart | 3 | 0 | 0 | 100% | 100% | Yes |

- The steady answer had a constant pace and a 2.9-second gap. All checks ran and returned no findings.
- The short answer had enough evidence to check for a restart. Pace and pause checks returned `not enough data`, and the answer returned no findings.
- Empty input returned an empty session map. Missing transcript timing returned `not enough data` for all checks and no findings, even with aggregate word counts.
- The 3-second pause at the detection threshold matched. The revised restart rule detected the repeated sentence opening and skipped the start-over phrase discussed as an example. The earlier phrase-only rule missed the first case and flagged the second.

### Repeat the validation

From the repository root, run:

```powershell
python -B -m unittest discover -s tests -p test_speech_validation.py -v
```

The suite prints counts for each pattern and lists unmatched timestamps. The test assertions check the core fixtures and the empty and unavailable states. The proposed precision and recall targets are evaluated from the report, so a green test run can still show a target miss.

Run `node --test tests/speech-parity.test.js` to compare complete browser and Python summaries for equivalent timed inputs. The fixtures cover pace direction, pause timing, repeated sentence openings, a mentioned cue, and missing evidence.

The small sample gives a regression check for known cases. The revised restart rule was checked against the same fixtures that guided the change. Supplied timing and word counts bypass microphone capture and speech recognition, so the scores do not measure recognition errors, overlapping speakers, or real interview variation. The restart heuristic focuses on English openings within a single transcript result. It can miss restarts split across results or rephrased without repeated words, and it may flag deliberate repetition. Before adopting release targets, the team still needs to agree on the thresholds and evaluate a larger independently labeled set of synthetic or approved interviews.

## Access and deletion

- Capture and feature extraction happen upstream on the candidate's device. Release raw audio buffers and video frames after feature extraction and stop capture and clear remaining buffers at session end, cancellation, or error. The analytics module accepts transcript text and numeric measurements only.
- Keep analytics inputs in tab memory and restrict access to the local interview and analytics code. Release each answer's transcript and measurement windows after processing. Clear remaining inputs and interim state on session end, cancellation, error, or tab close. Keep only the derived feedback in memory while the candidate reviews it, then clear it when the review closes or the tab exits. Exclude inputs from logs, telemetry, browser storage, and network requests.
- History is off by default. If the signed-in candidate enables history and approves a summary, persist only the result fields above under that candidate's account. Enforce owner-only access in the database rules before enabling history. Keep an approved summary until the candidate deletes it or their account. Recruiters, teammates, and other users have no application access. Saved summaries contain no transcript, raw measurements, audio, or video.

