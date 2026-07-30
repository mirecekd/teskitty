/*
 * Voice debugging harness for /voicetest.
 *
 * Deliberately does not use kitt.js: this page is what you use to find out why
 * kitt.js misbehaves, so it talks to the WebSocket directly and shows every
 * control frame instead of acting on it silently.
 *
 * Text input means the whole chain can be exercised without a microphone, which
 * is how the overlapping-audio bug was reproduced away from the car.
 */

(function () {
  "use strict";

  // Updated from the server's "speaking" message; 24 kHz is the documented
  // Gemini Live output rate and matches what the ear confirms.
  var rate = 24000;


  var ws = null;
  var micOn = false;
  var halfDuplex = true;

  var turns = 0;
  var chunks = 0;
  var audioBytes = 0;
  var firstChunkAt = 0;
  var lastChunkAt = 0;

  var logEl = document.getElementById("log");
  var statusEl = document.getElementById("status");

  function log(msg, kind) {
    var line = document.createElement("div");
    var t = (performance.now() / 1000).toFixed(2);
    line.textContent = "[" + t + "s] " + msg;
    if (kind === "bad") line.style.color = "#ff5555";
    if (kind === "good") line.style.color = "#55dd55";
    if (kind === "info") line.style.color = "#dddddd";
    logEl.insertBefore(line, logEl.firstChild);
  }

  function setStatus(text, state) {
    statusEl.textContent = text;
    window.Visualizer.setState(state || "idle");
  }

  function set(id, value) {
    document.getElementById(id).textContent = value;
  }

  function resetTurnStats() {
    chunks = 0;
    audioBytes = 0;
    firstChunkAt = 0;
    lastChunkAt = 0;
  }

  /* Report how the turn's audio arrived. A ratio far above 1 means a whole
   * sentence landed in a burst, which is what makes bad queueing audible. */
  function reportTurn() {
    if (!chunks) return;
    var audioSec = audioBytes / (rate * 2);

    var wallSec = (lastChunkAt - firstChunkAt) / 1000;
    var ratio = wallSec > 0.001 ? audioSec / wallSec : 0;

    set("s-chunks", chunks);
    set("s-audio", audioSec.toFixed(1));
    set("s-wall", wallSec.toFixed(1));
    set("s-ratio", ratio ? ratio.toFixed(1) + "x" : "-");

    log(
      "tah " + turns + ": " + chunks + " chunku, zvuk " + audioSec.toFixed(1) +
        "s, prijem " + wallSec.toFixed(1) + "s, pomer " + ratio.toFixed(1) + "x",
      ratio > 1.5 ? "bad" : "good"
    );
  }

  function handleControl(msg) {
    switch (msg.type) {
      case "ready":
        log("ready - session bezi", "good");
        setStatus("POSLOUCHAM", "listening");
        break;

      case "speaking":
        // A new turn while the previous audio is still queued is normal now:
        // Gemini sends replies faster than realtime and the player queues turns
        // back to back instead of flushing (the flush was the "overlap" bug).
        if (chunks) {
          log("novy tah zacal, predchozi jeste hraje - radi se za nej", "info");
          reportTurn();
        }
        turns = msg.turn || turns + 1;
        set("s-turns", turns);
        resetTurnStats();
        // The server tells us the stream's rate; apply it before playing.
        window.KittAudio.beginTurn(msg.sample_rate);
        if (msg.sample_rate) {
          rate = msg.sample_rate;
          log("sample rate ze serveru: " + rate + " Hz", "good");
        }

        if (halfDuplex && micOn) window.KittAudio.setMicMuted(true);
        window.Visualizer.attachAnalyser(window.KittAudio.getOutputAnalyser());
        setStatus("KITT MLUVI", "speaking");
        log("speaking (tah " + turns + ")", "info");
        break;

      case "listening":
        reportTurn();
        resetTurnStats();
        if (halfDuplex && micOn) window.KittAudio.setMicMuted(false);
        setStatus("POSLOUCHAM", "listening");
        log("listening - tah dokoncen", "info");
        break;

      case "interrupted":
        window.KittAudio.flush();
        resetTurnStats();
        if (halfDuplex && micOn) window.KittAudio.setMicMuted(false);
        setStatus("POSLOUCHAM", "listening");
        log("interrupted - barge-in", "good");
        break;

      case "transcript":
        log(msg.role + ": " + msg.text);
        break;

      case "tool":
        log("tool: " + msg.name, "good");
        break;

      case "error":
        log("CHYBA: " + msg.message, "bad");
        setStatus("CHYBA", "error");
        break;

      default:
        log("neznama zprava: " + JSON.stringify(msg));
    }
  }

  function connect() {
    var proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    ws = new WebSocket(proto + "//" + window.location.host + "/ws/voice");
    ws.binaryType = "arraybuffer";

    ws.onopen = function () {
      log("WS otevren", "good");
    };

    ws.onmessage = function (event) {
      if (typeof event.data === "string") {
        // Parsing and handling are caught separately. Wrapping both in one
        // try/catch reported a perfectly valid frame as "nevalidni JSON" and hid
        // the real error, which cost a debugging round - never merge them again.
        var msg;
        try {
          msg = JSON.parse(event.data);
        } catch (e) {
          log("nevalidni JSON: " + event.data, "bad");
          return;
        }
        try {
          handleControl(msg);
        } catch (e) {
          log("chyba pri zpracovani " + msg.type + ": " + e.message, "bad");
        }
        return;
      }


      chunks++;
      audioBytes += event.data.byteLength;
      if (!firstChunkAt) firstChunkAt = performance.now();
      lastChunkAt = performance.now();

      // Shows the queue state per chunk. Field names MUST match what
      // KittPlayer.push() actually returns (queued, aheadSec, playedSec,
      // starved) - a leftover reference to the old scheduler's startedAt/live
      // threw a TypeError on every chunk after the first and made the buffer
      // look dead in this log while audio played on regardless.
      // NOTE: ctxRate != rate is NOT an error. Each AudioBuffer carries the
      // stream's own sample rate and the context resamples it - the working
      // sonic2life player runs the identical 24k-in-48k setup. A warning here
      // previously flooded the log and read as "still broken" when it wasn't.
      var s = window.KittAudio.play(event.data);
      if (s) {
        if (s.buffered) {
          log(
            "chunk " + chunks + ": v prebufferu (" +
              s.pendingSec.toFixed(2) + "s)"
          );
        } else if (s.released) {
          log(
            "chunk " + chunks + ": prebuffer uvolnen, zasoba " +
              s.aheadSec.toFixed(2) + "s, ve fronte " + s.queued,
            "good"
          );
        } else {
          var line =
            "chunk " + chunks + ": delka " + s.duration.toFixed(3) + "s" +
            " zasoba " + s.aheadSec.toFixed(2) + "s" +
            " ve fronte " + s.queued +
            " prehrano " + s.playedSec.toFixed(1) + "s";
          if (s.starved) line += " vyschnuti:" + s.starved;
          if (chunks % 5 === 0) log(line);
        }
      }


    };

    ws.onerror = function () {
      log("WS chyba", "bad");
      setStatus("CHYBA SPOJENI", "error");
    };

    ws.onclose = function (e) {
      log("WS zavren (code " + e.code + ")", e.code === 1008 ? "bad" : "info");
      if (e.code === 1008) log("nejsi prihlasen - otevri /login", "bad");
      setStatus("ODPOJENO", "idle");
    };
  }

  document.getElementById("btn-connect").addEventListener("click", function () {
    if (ws) {
      ws.close();
      ws = null;
      this.textContent = "PRIPOJIT";
      return;
    }
    // Autoplay policy: the audio context has to be resumed from a click.
    window.KittAudio.resume().then(connect);
    this.textContent = "ODPOJIT";
  });

  document.getElementById("btn-mic").addEventListener("click", function () {
    var btn = this;
    if (micOn) {
      window.KittAudio.stopCapture();
      micOn = false;
      btn.textContent = "MIKROFON: VYP";
      log("mikrofon vypnut", "info");
      return;
    }
    window.KittAudio.startCapture(function (chunk) {
      if (ws && ws.readyState === WebSocket.OPEN) ws.send(chunk);
    })
      .then(function (info) {
        micOn = true;
        btn.textContent = "MIKROFON: ZAP";
        log(
          "mikrofon zapnut, ctx " + info.sampleRate + " Hz, echoCancellation=" +
            info.settings.echoCancellation,
          "good"
        );
      })
      .catch(function (err) {
        log("mikrofon selhal: " + err.name, "bad");
      });
  });

  document.getElementById("btn-halfduplex").addEventListener("click", function () {
    halfDuplex = !halfDuplex;
    this.textContent = "HALF-DUPLEX: " + (halfDuplex ? "ZAP" : "VYP");
    log(
      halfDuplex
        ? "half-duplex zapnut - mikrofon se muti, kdyz KITT mluvi"
        : "half-duplex vypnut - test barge-in, hrozi self-echo",
      "info"
    );
  });

  document.getElementById("text-in").addEventListener("keydown", function (e) {
    if (e.key !== "Enter" || !this.value.trim()) return;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      log("nejdriv se pripoj", "bad");
      return;
    }
    log("ja: " + this.value);
    ws.send(JSON.stringify({ type: "text", text: this.value }));
    this.value = "";
  });

  // The real end of playback, straight from the audio thread. Transcript and
  // control-frame timestamps only say when data ARRIVED (faster than realtime);
  // this line is the only one that says when the speaker went quiet.
  window.KittPlayer.setOnDrain(function (playedSec) {
    log(
      "audio dohrano - reproduktor ztichl, celkem prehrano " +
        playedSec.toFixed(1) + "s",
      "good"
    );
  });

  window.Visualizer.init(document.getElementById("logo-box"));
  log("pripraveno - klikni PRIPOJIT, pak pis nebo zapni mikrofon", "info");
})();
