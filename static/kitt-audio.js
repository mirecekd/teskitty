/*
 * Microphone capture for the KITT voice client, plus a thin facade over the
 * player in kitt-player.js.
 *
 * Capture:  getUserMedia -> ScriptProcessor -> downsample to 16 kHz -> Int16
 * Playback: delegated to window.KittPlayer (one continuous node, see that file)
 *
 * Two deliberate choices here:
 *
 * 1. ScriptProcessor, not AudioWorklet. Deprecated, but noticeably more reliable
 *    in the Tesla browser, which is the only browser that has to work.
 * 2. Capture uses its OWN AudioContext. ScriptProcessor runs on the main thread
 *    and resamples every 2048 samples; sharing a context puts that work in the
 *    same graph that is playing KITT's voice.
 *
 * Resampling happens on this side because Chromium ignores the sampleRate hint
 * in getUserMedia constraints and hands us 48 kHz regardless.
 *
 * Exposes window.KittAudio.
 */

(function () {
  "use strict";

  var TARGET_IN_RATE = 16000; // fixed by the model's input format
  var CHUNK_SAMPLES = 2048;

  var micCtx = null;
  var micStream = null;
  var micSource = null;
  var processor = null;
  var onChunk = null;

  function getMicContext() {
    if (!micCtx) {
      var Ctor = window.AudioContext || window.webkitAudioContext;
      micCtx = new Ctor();
    }
    return micCtx;
  }

  /* Average groups of samples down to the target rate. Averaging rather than
   * picking every Nth sample avoids aliasing on consonants. */
  function downsample(input, fromRate) {
    if (fromRate === TARGET_IN_RATE) return input;
    var ratio = fromRate / TARGET_IN_RATE;
    var outLength = Math.floor(input.length / ratio);
    var out = new Float32Array(outLength);
    for (var i = 0; i < outLength; i++) {
      var start = Math.floor(i * ratio);
      var end = Math.min(Math.floor((i + 1) * ratio), input.length);
      var sum = 0;
      for (var j = start; j < end; j++) sum += input[j];
      out[i] = sum / (end - start || 1);
    }
    return out;
  }

  function floatToInt16(input) {
    var out = new Int16Array(input.length);
    for (var i = 0; i < input.length; i++) {
      var s = Math.max(-1, Math.min(1, input[i]));
      out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return out;
  }

  /* Start capturing. onChunkCb receives an ArrayBuffer of 16 kHz mono Int16. */
  function startCapture(onChunkCb) {
    onChunk = onChunkCb;
    var audioCtx = getMicContext();

    return navigator.mediaDevices
      .getUserMedia({
        audio: {
          // Let the car cancel the echo of KITT's own voice, otherwise he
          // interrupts himself through the speakers.
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: false,
      })
      .then(function (stream) {
        micStream = stream;
        micSource = audioCtx.createMediaStreamSource(stream);
        processor = audioCtx.createScriptProcessor(CHUNK_SAMPLES, 1, 1);

        processor.onaudioprocess = function (e) {
          if (!onChunk) return;
          var input = e.inputBuffer.getChannelData(0);
          var resampled = downsample(input, audioCtx.sampleRate);
          onChunk(floatToInt16(resampled).buffer);
        };

        micSource.connect(processor);
        // ScriptProcessor only fires while connected to a destination, but the
        // mic must not be audible, so it runs through a silent gain node.
        var mute = audioCtx.createGain();
        mute.gain.value = 0;
        processor.connect(mute);
        mute.connect(audioCtx.destination);

        return {
          sampleRate: audioCtx.sampleRate,
          settings: stream.getAudioTracks()[0].getSettings(),
        };
      });
  }

  function stopCapture() {
    onChunk = null;
    if (processor) {
      processor.disconnect();
      processor.onaudioprocess = null;
      processor = null;
    }
    if (micSource) {
      micSource.disconnect();
      micSource = null;
    }
    if (micStream) {
      micStream.getTracks().forEach(function (t) {
        t.stop();
      });
      micStream = null;
    }
    // Close the capture context: leaving it open keeps a live graph and its
    // main-thread callback around for nothing.
    if (micCtx) {
      try {
        micCtx.close();
      } catch (e) {
        /* already closed */
      }
      micCtx = null;
    }
  }

  /* Gate the microphone without tearing capture down.
   *
   * Needed because echoCancellation does not reliably remove KITT's own voice
   * from the speakers; without gating he hears himself and answers himself. The
   * cost is that barge-in only works where the car's echo cancellation is good
   * enough, which is why this is a switch rather than a hardcoded choice.
   */
  function setMicMuted(muted) {
    if (!micStream) return;
    micStream.getAudioTracks().forEach(function (t) {
      t.enabled = !muted;
    });
  }

  window.KittAudio = {
    startCapture: startCapture,
    stopCapture: stopCapture,
    setMicMuted: setMicMuted,

    // Playback facade, so callers have one entry point. The implementation is
    // in kitt-player.js.
    play: function (buf) {
      return window.KittPlayer.push(buf);
    },
    flush: function () {
      window.KittPlayer.flush();
    },
    beginTurn: function (sampleRate) {
      // The server reports the stream's sample rate with each turn, so a model
      // or SDK change cannot silently break playback (it is 24 kHz today, as
      // documented).
      if (sampleRate) window.KittPlayer.setRate(sampleRate);
      // Deliberately NO flush here. Gemini delivers a whole reply faster than
      // realtime, so seconds of the previous turn are usually still queued when
      // the next turn starts; flushing dropped that audible speech mid-word and
      // was the real cause of the "overlapping audio" symptom. Turns simply
      // queue up behind each other; flush() belongs to barge-in only.
    },

    stopPlayback: function () {
      window.KittPlayer.stop();
    },
    resume: function () {
      return window.KittPlayer.resume();
    },
    getOutputAnalyser: function () {
      return window.KittPlayer.getAnalyser();
    },
    useContext: function (ctx) {
      window.KittPlayer.setContext(ctx);
    },

    IN_RATE: TARGET_IN_RATE,
    // No OUT_RATE constant on purpose. The output rate comes from the server
    // with each turn and lives in KittPlayer.getRate(), so a model or SDK
    // change cannot silently desynchronise client and server.
    getOutputRate: function () {
      return window.KittPlayer.getRate();
    },
  };

})();
