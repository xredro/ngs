/* X-Redro Telegram (browser side)
   1) xrTelegramNotify(event, orderId, refId)  - the hook the order pages already call. Fire and forget.
   2) The "Telegram order alerts" card on the Settings page (connect, test, pause, disconnect).

   The bot token never touches the browser. Everything goes through your Appwrite Function (appwrite-functions/telegram-alerts).
   Put the Function's domain below (no slash at the end), as shown in Appwrite -> Functions -> telegram-alerts -> Domains. */
(function () {
  "use strict";
  var FUNCTION_URL = "https://telegram-alerts.nyc.appwrite.run";        // <-- PASTE YOUR FUNCTION DOMAIN HERE, e.g. https://xxxxxxxx.fra.appwrite.run

  /* ---------- 1. the hook used by form.js, order.js, orders.js, orders-updates.js ---------- */
  window.xrTelegramNotify = function (event, orderId, refId) {
    if (!FUNCTION_URL || !event || !orderId) return;
    try {
      fetch(FUNCTION_URL + "/notify", {
        method: "POST",
        headers: { "Content-Type": "text/plain" },            // plain text: no CORS preflight, so it can never slow the order down
        body: JSON.stringify({ event: event, orderId: orderId, refId: refId || "" }),
        keepalive: true
      }).catch(function () { /* the order must never fail because of Telegram */ });
    } catch (e) { /* ignore */ }
  };

  /* ---------- 2. Settings card ---------- */
  var body, poll = null, pollUntil = 0, jwt = "", jwtAt = 0, lastLink = null;

  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }
  function toast(msg, type) { if (typeof showToast === "function") showToast(msg, type || "info"); }
  var ICON = '<svg class="tg-icon" width="22" height="22" viewBox="0 0 24 24" aria-hidden="true"><path fill="#229ED9" d="M21.9 4.3 18.7 19.4c-.2 1.1-.9 1.4-1.8.9l-5-3.7-2.4 2.3c-.3.3-.5.5-1 .5l.4-5.1 9.3-8.4c.4-.4-.1-.6-.6-.2L6.1 13 1.2 11.5c-1.1-.3-1.1-1 .2-1.6L20.6 2.5c.9-.3 1.7.2 1.3 1.8z"/></svg>';

  async function token() {
    if (jwt && Date.now() - jwtAt < 10 * 60 * 1000) return jwt;      // Appwrite tokens last 15 minutes
    if (typeof account === "undefined") throw new Error("Please log in again.");
    var r = await account.createJWT();
    jwt = r.jwt; jwtAt = Date.now();
    return jwt;
  }
  async function call(path, payload) {
    if (!FUNCTION_URL) throw new Error("Telegram is not switched on yet. The Function address is missing in js/telegram.js.");
    var res = await fetch(FUNCTION_URL + path, {
      method: "POST",
      headers: { "Content-Type": "text/plain" },               // plain text: no CORS preflight. The login token travels in the body.
      body: JSON.stringify(Object.assign({}, payload || {}, { jwt: await token() }))
    });
    var data = await res.json().catch(function () { return {}; });
    if (!res.ok || data.ok === false) throw new Error(data.message || "Something went wrong. Try again.");
    return data;
  }

  function stopPolling() { if (poll) { clearInterval(poll); poll = null; } }

  function renderLoading() { body.innerHTML = '<p class="tg-note">Checking…</p>'; }
  function renderError(msg) {
    body.innerHTML = '<div class="tg-status">' + ICON + '<span class="tg-dot tg-dot--err"></span><strong>Could not check Telegram</strong></div>' +
      '<p class="tg-note">' + esc(msg) + '</p><div class="tg-actions"><button type="button" class="xr-btn xr-btn--secondary" id="tgRetry">Try again</button></div>';
    document.getElementById("tgRetry").onclick = load;
  }

  function renderNotConnected() {
    stopPolling();
    body.innerHTML =
      '<div class="tg-status">' + ICON + '<span class="tg-dot"></span><strong>Not connected</strong></div>' +
      '<p class="tg-note">Get a Telegram message the moment a customer orders, changes an order or cancels. It takes about 20 seconds.</p>' +
      '<ol class="tg-steps"><li>Tap <b>Connect Telegram</b> below.</li><li>Telegram opens. Tap <b>START</b>.</li><li>Come back here. This card turns green.</li></ol>' +
      '<div class="tg-actions"><button type="button" class="xr-btn xr-btn--primary" id="tgConnect">Connect Telegram</button></div>' +
      '<p class="tg-note">You need the free Telegram app on this phone. If you do not have it yet, install it first and sign up with your phone number.</p>';
    document.getElementById("tgConnect").onclick = connect;
  }

  function renderWaiting(info) {
    var expires = info.expiresAt ? new Date(info.expiresAt) : null;
    body.innerHTML =
      '<div class="tg-status">' + ICON + '<span class="tg-dot tg-dot--wait"></span><strong>Waiting for you in Telegram…</strong></div>' +
      '<ol class="tg-steps"><li>Tap <b>Open Telegram</b>.</li><li>In the chat, tap <b>START</b>.</li><li>Come back here. It connects by itself.</li></ol>' +
      '<div class="tg-actions"><a class="xr-btn xr-btn--primary" id="tgOpen" href="' + esc(info.deepLink) + '" target="_blank" rel="noopener">Open Telegram</a></div>' +
      '<p class="tg-note">Link did not open? Open Telegram, search for <b>@' + esc(info.botUsername) + '</b>, press Start, then send this code:</p>' +
      '<div class="tg-code" id="tgCode">' + esc(info.code) + '</div>' +
      '<div class="tg-actions"><button type="button" class="xr-btn xr-btn--secondary" id="tgCopy">Copy code</button>' +
      '<button type="button" class="xr-btn xr-btn--secondary" id="tgNew">Get a new code</button></div>' +
      '<p class="tg-note">The code works for 15 minutes' + (expires ? ' (until ' + expires.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) + ')' : '') + ' and only once.</p>';
    document.getElementById("tgCopy").onclick = function () {
      try { navigator.clipboard.writeText(info.code).then(function () { toast("Code copied", "success"); }); } catch (e) { toast("Long-press the code to copy it", "info"); }
    };
    document.getElementById("tgNew").onclick = connect;
    stopPolling();
    pollUntil = Date.now() + 15 * 60 * 1000;
    poll = setInterval(async function () {
      if (!document.body.contains(body) || Date.now() > pollUntil) { stopPolling(); if (document.body.contains(body)) renderNotConnected(); return; }
      if (document.hidden) return;
      try {
        var s = await call("/link/status");
        if (s.link && s.link.status === "connected") { stopPolling(); lastLink = s.link; renderConnected(s.link); toast("Telegram connected 🎉", "success"); }
      } catch (e) { /* keep waiting */ }
    }, 3000);
  }

  function renderConnected(link) {
    body.innerHTML =
      '<div class="tg-status">' + ICON + '<span class="tg-dot ' + (link.enabled ? "tg-dot--on" : "") + '"></span><strong>' + (link.enabled ? "Connected" : "Connected, alerts paused") + '</strong></div>' +
      '<p class="tg-note">' + (link.telegramName ? 'Sending to <b>' + esc(link.telegramName) + '</b>. ' : '') + 'You get a message for new orders, customer changes and cancellations.</p>' +
      '<label class="xr-switch set-switch" for="tgEnabled"><input id="tgEnabled" type="checkbox"' + (link.enabled ? " checked" : "") + '><span class="xr-switch-track"></span><span>Send me alerts</span></label>' +
      '<div class="tg-actions"><button type="button" class="xr-btn xr-btn--primary" id="tgTest">Send test message</button>' +
      '<button type="button" class="xr-btn xr-btn--secondary" id="tgOff">Disconnect</button></div>';
    document.getElementById("tgTest").onclick = async function (e) {
      var b = e.currentTarget; b.disabled = true;
      try { await call("/link/test"); toast("Test message sent. Check Telegram.", "success"); }
      catch (err) { toast(err.message, "error"); }
      b.disabled = false;
    };
    document.getElementById("tgEnabled").onchange = async function (e) {
      var box = e.currentTarget, want = box.checked; box.disabled = true;
      try { var r = await call("/link/settings", { enabled: want }); lastLink = r.link; renderConnected(r.link); toast(want ? "Alerts on" : "Alerts paused", "success"); }
      catch (err) { box.checked = !want; box.disabled = false; toast(err.message, "error"); }
    };
    document.getElementById("tgOff").onclick = async function (e) {
      if (!confirm("Disconnect Telegram? You will stop getting order alerts.")) return;
      var b = e.currentTarget; b.disabled = true;
      try { await call("/link/disconnect"); lastLink = null; renderNotConnected(); toast("Telegram disconnected", "success"); }
      catch (err) { b.disabled = false; toast(err.message, "error"); }
    };
  }

  async function connect(e) {
    var b = e && e.currentTarget; if (b) b.disabled = true;
    try {
      var r = await call("/link/start");
      if (r.link && r.link.status === "connected") { renderConnected(r.link); return; }
      renderWaiting(r);
    } catch (err) { if (b) b.disabled = false; toast(err.message, "error"); }
  }

  async function load() {
    renderLoading();
    try {
      var s = await call("/link/status");
      lastLink = s.link;
      if (s.link && s.link.status === "connected") renderConnected(s.link);
      else renderNotConnected();
    } catch (err) { renderError(err.message); }
  }

  function init() {
    body = document.getElementById("tgBody");
    if (!body) return;                                        // not the Settings page
    // wait until settings.js has confirmed the seller is logged in
    var tries = 0, t = setInterval(function () {
      tries++;
      if (typeof user !== "undefined" && user && user.$id) { clearInterval(t); load(); }
      else if (tries > 40) { clearInterval(t); renderError("Please log in again."); }
    }, 250);
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init); else init();
})();
