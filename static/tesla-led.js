/*
 * Builds the Tesla "T" mark out of individually addressable LED segments.
 *
 * The logo is drawn as SVG rects (not an image) so it stays sharp on any Tesla
 * screen resolution and so each LED can be lit on its own via classList.
 *
 * Layout, in a 160 x 150 viewBox:
 *
 *            ________               cap      -> detached top piece (treble)
 *   \____________________/          crossbar -> bass / mid, ends swept down
 *            |  |                   stem     -> main level meter, bottom to top
 *            |  |
 *            |  |
 *
 * Exposes window.TeslaLed with the LED element groups.
 */

(function () {
  "use strict";

  var SVG_NS = "http://www.w3.org/2000/svg";

  var VIEW_W = 160;
  var VIEW_H = 150;
  var CX = VIEW_W / 2;

  // Crossbar: wide, with the ends swept down like the real mark.
  // Keep BAR_DROP moderate - too much and the T reads as a V.
  var BAR_COUNT = 17;
  var BAR_Y = 40;
  var BAR_X = 10;
  var BAR_W = VIEW_W - BAR_X * 2;
  var BAR_H = 11;
  var BAR_DROP = 8; // how far the outermost cells sink

  // Stem: narrow blade, tapering slightly towards the bottom.
  var STEM_COUNT = 12;
  var STEM_TOP = 58;
  var STEM_BOTTOM = 146;
  var STEM_W_TOP = 21;
  var STEM_W_BOTTOM = 9;

  // Cap: the small detached piece above the crossbar - roughly as wide as the
  // stem's shoulders, sitting right above the centre. Not a wide rainbow.
  var CAP_COUNT = 5;
  var CAP_RX = 17;
  var CAP_RY = 4;
  var CAP_Y = 30;

  function rect(x, y, w, h, rx) {
    var el = document.createElementNS(SVG_NS, "rect");
    el.setAttribute("x", x);
    el.setAttribute("y", y);
    el.setAttribute("width", w);
    el.setAttribute("height", h);
    el.setAttribute("rx", rx === undefined ? 1.5 : rx);
    el.setAttribute("class", "led");
    return el;
  }

  /* Horizontal crossbar - the ends sweep down and shrink, forming the wings. */
  function buildCrossbar(parent) {
    var leds = [];
    var gap = 1.5;
    var cellW = (BAR_W - gap * (BAR_COUNT - 1)) / BAR_COUNT;
    var mid = (BAR_COUNT - 1) / 2;

    for (var i = 0; i < BAR_COUNT; i++) {
      var dist = Math.abs(i - mid) / mid; // 0 at centre, 1 at the ends
      var x = BAR_X + i * (cellW + gap);
      // Quadratic sink so the middle stays flat and only the tips curve down.
      var drop = dist * dist * BAR_DROP;
      var h = BAR_H * (1 - dist * 0.35);
      var led = rect(x, BAR_Y + drop, cellW, h);
      parent.appendChild(led);
      leds.push(led);
    }
    return leds;
  }

  /* Vertical stem, ordered bottom-to-top so index 0 is the lowest LED. */
  function buildStem(parent) {
    var leds = [];
    var gap = 1.6;
    var totalH = STEM_BOTTOM - STEM_TOP;
    var cellH = (totalH - gap * (STEM_COUNT - 1)) / STEM_COUNT;

    for (var i = 0; i < STEM_COUNT; i++) {
      // i = 0 is the bottom LED.
      var y = STEM_BOTTOM - cellH - i * (cellH + gap);
      var t = i / (STEM_COUNT - 1); // 0 bottom, 1 top
      var w = STEM_W_BOTTOM + (STEM_W_TOP - STEM_W_BOTTOM) * t;
      var led = rect(CX - w / 2, y, w, cellH);
      parent.appendChild(led);
      leds.push(led);
    }
    return leds;
  }

  /* Small shallow cap above the crossbar. */
  function buildCap(parent) {
    var leds = [];

    for (var i = 0; i < CAP_COUNT; i++) {
      var t = i / (CAP_COUNT - 1); // 0 -> 1 left to right
      // Parametric shallow ellipse arch.
      var ang = Math.PI * t;
      var x = CX - Math.cos(ang) * CAP_RX;
      var y = CAP_Y - Math.sin(ang) * CAP_RY;
      var led = rect(x - 3.2, y - 2.2, 6.4, 4.4, 1.2);
      // Tilt each segment to follow the curve.
      var slope = (Math.cos(ang) * CAP_RY) / CAP_RX;
      var deg = (Math.atan(slope) * 180) / Math.PI;
      led.setAttribute("transform", "rotate(" + deg + " " + x + " " + y + ")");
      parent.appendChild(led);
      leds.push(led);
    }
    return leds;
  }

  /**
   * Render the logo into a container element.
   * Returns { arc, crossbar, stem, all } arrays of LED elements.
   * ('arc' is kept as the name of the cap group for the visualiser API.)
   */
  function render(container) {
    var svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 " + VIEW_W + " " + VIEW_H);
    svg.setAttribute("class", "tesla-mark");
    svg.setAttribute("preserveAspectRatio", "xMidYMid meet");

    var g = document.createElementNS(SVG_NS, "g");
    svg.appendChild(g);

    var arc = buildCap(g);
    var crossbar = buildCrossbar(g);
    var stem = buildStem(g);

    container.appendChild(svg);

    return {
      svg: svg,
      arc: arc,
      crossbar: crossbar,
      stem: stem,
      all: [].concat(arc, crossbar, stem),
    };
  }

  window.TeslaLed = { render: render };
})();
