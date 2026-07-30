 /*
 * KITT voice client: WebSocket to our backend, which relays to Gemini Live.
 *
 * Audio goes through our server rather than straight to Google because the MCP
 * tools execute there. Binary frames are audio, text frames are control JSON.
 *
 * Only connection logic lives here. The visualiser is driven purely through
 * Visualizer.setState() / attachAnalyser(), so the two never depend on each
 * other's internals.
 *
 * Exposes window.Kitt.
 */

(function () {
  "use strict";

  // Mute the microphone while KITT speaks. On a laptop the speakers feed
  // straight back into the mic, he answers himself and the replies pile up.
  // Set to false to test real barge-in once the car's echo cancellation is
  // known to be good enough.
  var HALF_DUPLEX = true;

  var ws = null;
  var running = false;
  var statusEl = null;
  var onStatus = null;


  function setStatus(text, state) {
    if (statusEl) statusEl.textContent = text;
    if (state && window.Visualizer) window.Visualizer.setState(state);
    if (onStatus) onStatus(text, state);
  }

  function wsUrl() {
    var proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    return proto + "//" + window.location.host + "/ws/voice";
  }

  function handleControl(msg) {
    switch (msg.type) {
      case "ready":
        setStatus("POSLOUCHAM", "listening");
        break;

      case "speaking":
        // Pass the server-reported sample rate through. Any still-queued audio
        // from the previous turn keeps playing - the new turn queues behind it.
        // Flushing here chopped speech mid-word (Gemini sends replies faster
        // than realtime); only "interrupted" may drop the queue.
        window.KittAudio.beginTurn(msg.sample_rate);

        // Half duplex while he talks: without this he hears himself through the
        // speakers, replies to himself, and the answers stack up. Barge-in is
        // sacrificed for intelligibility until the car's echo cancellation is
        // measured - see HALF_DUPLEX below.
        if (HALF_DUPLEX) window.KittAudio.setMicMuted(true);
        window.Visualizer.attachAnalyser(window.KittAudio.getOutputAnalyser());
        setStatus("KITT MLUVI", "speaking");
        break;

      case "listening":
        if (HALF_DUPLEX) window.KittAudio.setMicMuted(false);
        setStatus("POSLOUCHAM", "listening");
        break;

      case "interrupted":
        // Barge-in: the driver started talking, so drop the queued audio
        // immediately instead of letting KITT finish over them.
        window.KittAudio.flush();
        if (HALF_DUPLEX) window.KittAudio.setMicMuted(false);
        setStatus("POSLOUCHAM", "listening");
        break;


      case "transcript":
        if (onStatus) onStatus(null, null, msg);
        break;

      case "tool":
        setStatus("ZJISTUJI...", "speaking");
        if (onStatus) onStatus(null, null, msg);
        break;

      case "error":
        setStatus("CHYBA: " + (msg.message || "neznama"), "error");
        stop();
        break;
    }
  }

  function start() {
    if (running) return Promise.resolve();
    running = true;
    setStatus("PRIPOJUJI...", "idle");

    // Must be inside the click handler chain for the autoplay policy to allow
    // audio at all.
    return window.KittAudio.resume()
      .then(function () {
        return window.KittAudio.startCapture(function (chunk) {
          if (ws && ws.readyState === WebSocket.OPEN) {
            ws.send(chunk);
          }
        });
      })
      .then(function () {
        ws = new WebSocket(wsUrl());
        ws.binaryType = "arraybuffer";

        ws.onopen = function () {
          setStatus("SPOJENO", "listening");
        };

        ws.onmessage = function (event) {
          if (typeof event.data === "string") {
            try {
              handleControl(JSON.parse(event.data));
            } catch (e) {
              /* ignore malformed control frame */
            }
          } else {
            window.KittAudio.play(event.data);
          }
        };

        ws.onerror = function () {
          setStatus("CHYBA SPOJENI", "error");
        };

        ws.onclose = function () {
          if (running) setStatus("ODPOJENO", "error");
          running = false;
        };
      })
      .catch(function (err) {
        running = false;
        var name = err && err.name ? err.name : "Error";
        if (name === "NotAllowedError") {
          setStatus("MIKROFON ZAMITNUT", "error");
        } else {
          setStatus("CHYBA: " + name, "error");
        }
        throw err;
      });
  }

  function stop() {
    running = false;
    window.KittAudio.stopCapture();
    window.KittAudio.flush();
    window.Visualizer.detachAnalyser();
    if (ws) {
      try {
        ws.close();
      } catch (e) {
        /* already closing */
      }
      ws = null;
    }
    setStatus("ODPOJENO", "idle");
  }

  function isRunning() {
    return running;
  }

  function setHalfDuplex(value) {
    HALF_DUPLEX = !!value;
    // Leaving half duplex while KITT is silent must not keep the mic muted.
    if (!HALF_DUPLEX) window.KittAudio.setMicMuted(false);
  }

  function getHalfDuplex() {
    return HALF_DUPLEX;
  }

  function init(opts) {
    statusEl = (opts && opts.statusEl) || null;
    onStatus = (opts && opts.onStatus) || null;
  }

  window.Kitt = {
    init: init,
    start: start,
    stop: stop,
    isRunning: isRunning,
    setHalfDuplex: setHalfDuplex,
    getHalfDuplex: getHalfDuplex,
  };
})();
