// The download buttons offer the installer for the visitor's system; the links under the first have them all.
(function () {
  var agent = navigator.userAgent;
  var system = /Windows/.test(agent) ? "Windows" : /Android/.test(agent) ? "Android" : /Linux/.test(agent) ? "Linux" : null;
  if (!system) return;
  document.querySelectorAll(".download").forEach(function (button) {
    button.href = button.getAttribute("data-" + system.toLowerCase());
    button.textContent = "Download for " + system;
  });
})();
