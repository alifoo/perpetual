// Light or dark: the visitor's choice if they made one, otherwise the system's.
(function () {
  var root = document.documentElement;
  var media = window.matchMedia("(prefers-color-scheme: dark)");
  function saved() {
    try { return localStorage.getItem("theme"); } catch (e) { return null; }
  }
  function apply(theme) {
    root.dataset.theme = theme;
    var button = document.querySelector(".theme-toggle");
    if (button) button.setAttribute("aria-label", theme === "dark" ? "Switch to light mode" : "Switch to dark mode");
  }
  apply(saved() || (media.matches ? "dark" : "light"));
  media.addEventListener("change", function (e) {
    if (!saved()) apply(e.matches ? "dark" : "light");
  });
  document.addEventListener("DOMContentLoaded", function () {
    apply(root.dataset.theme);
    document.querySelector(".theme-toggle").addEventListener("click", function () {
      var next = root.dataset.theme === "dark" ? "light" : "dark";
      try { localStorage.setItem("theme", next); } catch (e) {}
      apply(next);
    });
  });
})();
