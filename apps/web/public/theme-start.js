// Resolves a "system" theme before the first paint: the styles know only "light" and "dark", and the app's own script
// (state/theme.ts, which takes over once it runs) is read only after the page is first drawn. Loaded in the head, so it
// blocks that paint; kept in old syntax and outside the bundle, as browser-check.js is.
(function () {
  var root = document.documentElement;
  if (root.getAttribute("data-theme") !== "system") return;
  root.setAttribute("data-theme-choice", "system");
  root.setAttribute("data-theme", window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
})();
