/* global document, localStorage */
/* DownLock HUD — Pre-Paint Theme Initializer (Strict CSP script-src 'self') */
"use strict";
(function () {
  var theme = "dark";
  try {
    var stored = localStorage.getItem("wngman_theme_v2");
    if (stored === "light" || stored === "red" || stored === "dark") {
      theme = stored;
    }
  } catch {
    // Ignore storage access restrictions
  }

  var root = document.documentElement;
  if (root) {
    root.setAttribute("data-theme", theme);
  }

  var metaColor =
    theme === "light" ? "#eef2f7" : theme === "red" ? "#000000" : "#0b111a";
  var metaEl = document.querySelector('meta[name="theme-color"]');
  if (metaEl) {
    metaEl.setAttribute("content", metaColor);
  }

  if (document.body) {
    document.body.setAttribute("data-theme", theme);
  } else {
    document.addEventListener(
      "DOMContentLoaded",
      function () {
        if (document.body) {
          document.body.setAttribute(
            "data-theme",
            root.getAttribute("data-theme") || theme
          );
        }
      },
      { once: true }
    );
  }
})();
