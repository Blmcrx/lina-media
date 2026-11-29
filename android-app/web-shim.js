// Opens external http(s) links (target=_blank, instagram, github...) in the system browser.
// Capacitor routes navigation to non-app hosts to an external VIEW intent.
document.addEventListener("click", (e) => {
  const a = e.target && e.target.closest && e.target.closest("a[href]");
  if (!a) return;
  let u;
  try { u = new URL(a.href, location.href); } catch { return; }
  if (!/^https?:$/.test(u.protocol) || u.origin === location.origin) return;
  e.preventDefault();
  window.location.href = u.href; // Capacitor hands off-origin navigation to the system browser
}, true);
