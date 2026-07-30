/*
 * Audio player: every chunk is scheduled to start exactly when the previous one
 * ends, on a monotonic playhead. Sample-accurate, executed on the audio thread.
 *
 * This replaces a ScriptProcessor+queue design. That one was sequential on
 * paper, but ScriptProcessor renders audio on the MAIN thread - and when the
 * main thread stalls (DOM updates, logging), Chromium recycles output buffers
 * with stale contents, so old fragments of speech replay over the stream. It
 * sounded exactly like "chunks playing on top of each other" while every queue
 * counter looked healthy, because the corruption happened after the queue.
 *
 * With AudioBufferSourceNodes the schedule lives on the audio thread: chunk N
 * starts at the exact sample chunk N-1 ends, whatever the main thread is doing.
 * The playhead NEVER rewinds (an earlier scheduler reset it per turn - that
 * reset was an overlap bug); it only moves forward, so overlap is impossible.
 *
 * Other hard-won points:
 * - The stream is 24 kHz as documented. Each AudioBuffer carries the stream's
 *   own rate and the context resamples if it runs at 44.1/48 kHz, so a rate
 *   change never requires rebuilding the context.
 * - New turns queue up behind the previous one; flush() is for barge-in only.
 *   Flushing at turn start chopped speech mid-word (Gemini sends audio faster
 *   than realtime, so seconds of it are still scheduled when a turn arrives).
 *
 * Exposes window.KittPlayer.
 */

(function () {
  "use strict";

  var DEFAULT_RATE = 24000; // documented Gemini Live output rate
  var REBASE_MARGIN = 0.12; // headroom when the playhead fell behind the clock

  var rate = DEFAULT_RATE;

  var ctx = null;
  var gain = null;
  var analyser = null;

  var playhead = 0; // ctx time at which the last scheduled chunk ends
  var active = []; // sources scheduled and not yet ended (for barge-in stop)
  var scheduledSec = 0; // total audio handed to the schedule since stop()
  var onDrain = null; // called when the last scheduled source finishes

  function getContext() {
    if (!ctx) {
      var Ctor = window.AudioContext || window.webkitAudioContext;
      ctx = new Ctor();
    }
    return ctx;
  }

  /* The stream's real rate, reported by the server with each turn. Buffers
   * carry this rate themselves, so no context rebuild is needed. */
  function setRate(newRate) {
    if (newRate) rate = newRate;
  }

  function setContext(replacement) {
    ctx = replacement;
    gain = null;
    analyser = null;
    playhead = 0;
    active = [];
  }

  function chain() {
    var audioCtx = getContext();
    if (!gain) {
      gain = audioCtx.createGain();
      analyser = audioCtx.createAnalyser();
      gain.connect(analyser);
      analyser.connect(audioCtx.destination);
    }
    return gain;
  }

  /* Schedule one chunk of mono Int16 audio directly after whatever is already
   * scheduled. Returns queue diagnostics for /voicetest. */
  function push(arrayBuffer) {
    var audioCtx = getContext();
    var pcm = new Int16Array(arrayBuffer);
    if (pcm.length === 0) return null;

    var buffer = audioCtx.createBuffer(1, pcm.length, rate);
    var data = buffer.getChannelData(0);
    for (var i = 0; i < pcm.length; i++) {
      data[i] = pcm[i] / (pcm[i] < 0 ? 0x8000 : 0x7fff);
    }

    // Start at the end of what is already scheduled. If the playhead fell
    // behind the clock (fresh start, or the main thread stalled while the log
    // rendered), rebase it AHEAD of now instead of scheduling in the past:
    // start(t) with t < currentTime does NOT skip - the spec says it plays
    // immediately from the beginning, so the chunk ends later than the
    // playhead assumed and the next chunk overlaps its tail. That mistimed
    // tail on every main-thread stall is the overlap that survived all the
    // queue-side fixes.
    var now = audioCtx.currentTime;
    var fresh = playhead <= now;
    if (fresh) playhead = now + REBASE_MARGIN;
    var startedAt = playhead;
    var src = audioCtx.createBufferSource();
    src.buffer = buffer;
    src.connect(chain());
    src.start(startedAt);
    playhead = startedAt + buffer.duration;
    scheduledSec += buffer.duration;

    active.push(src);
    src.onended = function () {
      var idx = active.indexOf(src);
      if (idx !== -1) active.splice(idx, 1);
      if (active.length === 0 && onDrain) onDrain(scheduledSec);
    };

    return {
      startedAt: startedAt,
      duration: buffer.duration,
      rate: rate,
      ctxRate: audioCtx.sampleRate,
      queued: active.length,
      aheadSec: Math.max(0, playhead - audioCtx.currentTime),
      playedSec: Math.max(0, scheduledSec - (playhead - audioCtx.currentTime)),
      released: fresh,
      starved: 0,
      late: false,
    };
  }

  /* Silence the line NOW and forget the schedule. Barge-in (interrupted) and
   * stop() only - never a plain turn start. */
  function flush() {
    var stopping = active;
    active = [];
    playhead = 0;
    for (var i = 0; i < stopping.length; i++) {
      try {
        stopping[i].onended = null;
        stopping[i].stop();
      } catch (e) {
        /* already ended */
      }
    }
  }

  function stop() {
    flush();
    scheduledSec = 0;
  }

  function getAnalyser() {
    chain();
    return analyser;
  }

  /* Autoplay policy: must be called from a real user gesture. */
  function resume() {
    var audioCtx = getContext();
    if (audioCtx.state === "suspended") return audioCtx.resume();
    return Promise.resolve();
  }

  window.KittPlayer = {
    push: push,
    flush: flush,
    stop: stop,
    resume: resume,
    setRate: setRate,
    getRate: function () {
      return rate;
    },
    getAnalyser: getAnalyser,
    setContext: setContext,
    setOnDrain: function (cb) {
      onDrain = cb;
    },
  };
})();