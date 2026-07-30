/*
 * Drives the Tesla logo as an audio level meter, KITT style.
 *
 * Frequency bands map onto the parts of the mark:
 *   stem     -> overall level, lit bottom-to-top (the main meter)
 *   crossbar -> bass and mid, lit outwards from the centre
 *   arc      -> treble
 *
 * States: idle (dark and still), listening (orange), speaking (red), error.
 * The mark only moves when there is audio, so movement means something.

 *
 * Exposes window.Visualizer.
 */

(function () {
  "use strict";

  var STATE = {
    IDLE: "idle",
    LISTENING: "listening",
    SPEAKING: "speaking",
    ERROR: "error",
  };

  var leds = null;
  var container = null;
  var analyser = null;
  var freqData = null;
  var state = STATE.IDLE;
  var rafId = null;

  // Idle clears the mark once instead of every frame; without this latch the
  // LEDs would be rewritten 60 times a second to say the same thing.
  var idleCleared = false;


  function init(containerEl) {
    container = containerEl;
    leds = window.TeslaLed.render(containerEl);
    setState(STATE.IDLE);
    loop();
    return leds;
  }

  /* Attach an AnalyserNode whose output drives the meter. */
  function attachAnalyser(node) {
    analyser = node;
    if (analyser) {
      analyser.fftSize = 128;
      freqData = new Uint8Array(analyser.frequencyBinCount);
    }
  }

  function detachAnalyser() {
    analyser = null;
    freqData = null;
  }

  function setState(next) {
    state = next;
    // Force one more clear, so the last lit frame of speech does not stay on.
    idleCleared = false;
    if (container) {
      container.setAttribute("data-state", next);
    }
  }


  function getState() {
    return state;
  }

  /* Average a slice of the frequency bins, returned as 0..1. */
  function bandLevel(from, to) {
    if (!freqData || freqData.length === 0) return 0;
    var lo = Math.floor(freqData.length * from);
    var hi = Math.floor(freqData.length * to);
    if (hi <= lo) hi = lo + 1;
    var sum = 0;
    for (var i = lo; i < hi; i++) {
      sum += freqData[i];
    }
    return sum / (hi - lo) / 255;
  }

  /* Light the first n LEDs of a group. */
  function lightCount(group, n) {
    for (var i = 0; i < group.length; i++) {
      if (i < n) {
        group[i].classList.add("on");
      } else {
        group[i].classList.remove("on");
      }
    }
  }

  /* Light the crossbar symmet  rically, growing outwards from the middle. */
  function lightFromCentre(group, level) {
    var mid = (group.length - 1) / 2;
    var reach = level * (mid + 1);
    for (var i = 0; i < group.length; i++) {
      if (Math.abs(i - mid) <= reach) {
        group[i].classList.add("on");
      } else {
        group[i].classList.remove("on");
      }
    }
  }

  /* Idle: the mark stays still.
   *
   * It used to run a KITT sweep plus a breathing crossbar, but a permanently
   * animated logo on the car screen is a distraction while driving and reads as
   * "something is happening" when nothing is. The mark now only moves when there
   * is actually audio, so movement carries information.
   */
  function renderIdle() {
    if (!idleCleared) {
      clearAll();
      idleCleared = true;
    }
  }


  function renderLevels() {
    analyser.getByteFrequencyData(freqData);

    var bass = bandLevel(0.0, 0.15);
    var mid = bandLevel(0.15, 0.5);
    var treble = bandLevel(0.5, 1.0);
    var overall = (bass + mid + treble) / 3;

    // Boost a little - speech rarely fills the whole range.
    var boost = 1.9;
    lightCount(leds.stem, Math.round(Math.min(1, overall * boost) * leds.stem.length));
    lightFromCentre(leds.crossbar, Math.min(1, (bass * 0.6 + mid * 0.4) * boost));
    lightCount(leds.arc, Math.round(Math.min(1, treble * boost) * leds.arc.length));
  }

  function clearAll() {
    leds.all.forEach(function (el) {
      el.classList.remove("on", "dim");
    });
  }

  function loop() {
    rafId = requestAnimationFrame(loop);
    if (!leds) return;

    if (state === STATE.ERROR) {
      clearAll();
      return;
    }
    if (analyser && (state === STATE.SPEAKING || state === STATE.LISTENING)) {
      renderLevels();
    } else {
      renderIdle();
    }
  }

  function stop() {
    if (rafId) cancelAnimationFrame(rafId);
    rafId = null;
  }

  window.Visualizer = {
    STATE: STATE,
    init: init,
    attachAnalyser: attachAnalyser,
    detachAnalyser: detachAnalyser,
    setState: setState,
    getState: getState,
    stop: stop,
  };
})();
