(function () {
  try {
    var key = "two-brothers.theme";
    var saved = window.localStorage.getItem(key);
    if (saved === "light" || saved === "dark" || saved === "system") {
      if (saved === "system") document.documentElement.removeAttribute("data-theme");
      else document.documentElement.setAttribute("data-theme", saved);
    }
  } catch (error) {
    /* storage can be unavailable (private mode / blocked storage) */
  }
  try {
    // Pre-paint density: the same key and values as src/density.ts, so a
    // Compact workspace never flashes Comfortable spacing on load.
    var density = window.localStorage.getItem("two-brothers.density.v1");
    if (density === "compact" || density === "comfortable") {
      document.documentElement.setAttribute("data-density", density);
    }
  } catch (error) {
    /* storage can be unavailable (private mode / blocked storage) */
  }
})();
