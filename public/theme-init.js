/* global document, localStorage */
/* DownLock HUD — Pre-Paint Theme Initializer (Strict CSP script-src 'self') */
"use strict";
(function () {
  var theme = "dark";
  try {
    var stored = localStorage.getItem("downlock_theme_v1");
    if (stored === "red") {
      theme = "stealth";
      localStorage.setItem("downlock_theme_v1", "stealth");
    } else if (
      stored === "light" ||
      stored === "stealth" ||
      stored === "dark"
    ) {
      theme = stored;
    }
  } catch {
    // Ignore storage access restrictions
  }

  var root = document.documentElement;
  var scheme = theme === "light" ? "only light" : "only dark";
  if (root) {
    root.setAttribute("data-theme", theme);
    root.style.colorScheme = scheme;
  }

  var schemeMeta = document.querySelector('meta[name="color-scheme"]');
  if (schemeMeta) {
    schemeMeta.setAttribute("content", scheme);
  }

  var metaColor =
    theme === "light" ? "#eef2f7" : theme === "stealth" ? "#000000" : "#0b111a";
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
