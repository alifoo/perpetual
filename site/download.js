// The main button offers the installer for the visitor's system; the links under it have them all.
(function () {
  var button = document.querySelector(".download");
  var agent = navigator.userAgent;
  var system = /Windows/.test(agent) ? "Windows" : /Android/.test(agent) ? "Android" : /Linux/.test(agent) ? "Linux" : null;
  if (!button || !system) return;
  button.href = button.getAttribute("data-" + system.toLowerCase());
  button.textContent = "Download for " + system;
})();
