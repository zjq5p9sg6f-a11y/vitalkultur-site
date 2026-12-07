/*
 * Herzlabor — echte Ruheaufnahme eines Pferds, Schlag für Schlag (vitalkultur, 07.12.2026).
 * Datenkunst-Band aus echten Daten: /carlon-equine/app/belege/poincare-ruhe.json
 * (Polar H10 aus dem Gurtspeicher, 24.06.2026, 325 Schläge, Etiketten nach Lipponen & Tarvainen 2019).
 * Gezeichnet: Tachogramm (RR in ms über der Zeit) und Poincaré-Wolke (RRn gegen RRn+1),
 * Kennzahlen aus normalen Schlägen (N) bis zum Reglerstand. Etikettierte Schläge (S, LS, X)
 * stehen sichtbar als Ring im Bild und gehen nicht in die Kennzahlen ein.
 * Bedienung: Regler ziehen (Spulen), Zeiger/Finger über dem Tachogramm = Fadenkreuz,
 * Abspielknopf. Beim ersten Erscheinen läuft die Aufnahme einmal ab; jede Berührung hält an.
 */
(function () {
  var wurzel = document.querySelector('[data-herzlabor]'); if (!wurzel) return;
  var de = document.documentElement.lang === 'de';
  var CYAN = 'rgb(62,207,178)', BERN = 'rgb(245,197,66)', RASTER = 'rgba(235,230,220,.09)', ACHSE = 'rgba(235,230,220,.45)';
  var SCHRIFT = '500 12px Jost, system-ui, sans-serif';
  var tacho = wurzel.querySelector('canvas.hl-tacho'), poin = wurzel.querySelector('canvas.hl-poin');
  var regler = wurzel.querySelector('.hl-regler'), knopf = wurzel.querySelector('.hl-knopf'), zeit = wurzel.querySelector('.hl-zeit');
  var tipp = wurzel.querySelector('.hl-tipp');
  var feld = {}; [].forEach.call(wurzel.querySelectorAll('[data-wert]'), function (e) { feld[e.getAttribute('data-wert')] = e; });
  var rr = [], et = [], t = [], n = 0, stand = 0, laeuft = false, gestartet = false, rq = 0, maus = -1;
  var ruhig = matchMedia('(prefers-reduced-motion: reduce)').matches;

  function zahl(x, s) { return x == null || isNaN(x) ? '–' : x.toLocaleString(de ? 'de-DE' : 'en-GB', { minimumFractionDigits: s, maximumFractionDigits: s }); }
  function mmss(ms) { var s = Math.round(ms / 1000); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); }

  function kennzahlen(bis) {
    var nn = [], d2 = 0, nd = 0, p1 = 0, p2 = 0, np = 0, xs = [], ys = [];
    for (var i = 0; i < bis; i++) if (et[i] === 'N') nn.push(rr[i]);
    for (i = 1; i < bis; i++) if (et[i] === 'N' && et[i - 1] === 'N') { var d = rr[i] - rr[i - 1]; d2 += d * d; nd++; xs.push(rr[i - 1]); ys.push(rr[i]); }
    if (nn.length < 2) return {};
    var m = nn.reduce(function (a, b) { return a + b; }, 0) / nn.length;
    var v = nn.reduce(function (a, b) { return a + (b - m) * (b - m); }, 0) / (nn.length - 1);
    var sd1 = 0, sd2 = 0;
    if (xs.length > 2) {
      var a1 = [], a2 = [];
      for (i = 0; i < xs.length; i++) { a1.push((ys[i] - xs[i]) / Math.SQRT2); a2.push((ys[i] + xs[i]) / Math.SQRT2); }
      var sa = function (a) { var mm = a.reduce(function (p, q) { return p + q; }, 0) / a.length; return Math.sqrt(a.reduce(function (p, q) { return p + (q - mm) * (q - mm); }, 0) / (a.length - 1)); };
      sd1 = sa(a1); sd2 = sa(a2);
    }
    return { hf: 60000 / m, rmssd: nd ? Math.sqrt(d2 / nd) : null, sdnn: Math.sqrt(v), sd1: sd1, sd2: sd2, mitte: m };
  }

  function vorbereiten(c) {
    var r = c.getBoundingClientRect(), d = Math.min(window.devicePixelRatio || 1, 2);
    if (c.width !== Math.round(r.width * d) || c.height !== Math.round(r.height * d)) { c.width = Math.round(r.width * d); c.height = Math.round(r.height * d); }
    var g = c.getContext('2d'); g.setTransform(d, 0, 0, d, 0, 0); g.clearRect(0, 0, r.width, r.height); return { g: g, w: r.width, h: r.height };
  }

  var LO = 1400, HI = 2100;   // ms, aus den Daten gesetzt (s. laden)
  function skala(lo, hi, schritt) { var a = []; for (var v = Math.ceil(lo / schritt) * schritt; v <= hi; v += schritt) a.push(v); return a; }

  function zeichneTacho(km) {
    var z = vorbereiten(tacho), g = z.g, L = 46, R = 10, O = 12, U = 26, W = z.w - L - R, H = z.h - O - U, T = t[n - 1];
    var X = function (ms) { return L + ms / T * W; }, Y = function (v) { return O + (HI - v) / (HI - LO) * H; };
    g.font = SCHRIFT; g.textBaseline = 'middle';
    skala(LO, HI, 100).forEach(function (v) { g.strokeStyle = RASTER; g.beginPath(); g.moveTo(L, Y(v)); g.lineTo(L + W, Y(v)); g.stroke(); g.fillStyle = ACHSE; g.textAlign = 'right'; g.fillText(zahl(v, 0), L - 8, Y(v)); });
    g.textAlign = 'center'; g.textBaseline = 'top';
    var eng = W < 520; for (var mi = 0; mi * 60000 <= T; mi++) { var x = X(mi * 60000); g.strokeStyle = RASTER; g.beginPath(); g.moveTo(x, O); g.lineTo(x, O + H); g.stroke(); if (eng && mi % 2) continue; g.fillStyle = ACHSE; g.fillText(eng ? (mi ? String(mi) : '0 min') : mi + ' min', x, O + H + 8); }
    if (km.mitte) { g.strokeStyle = 'rgba(62,207,178,.35)'; g.setLineDash([4, 5]); g.beginPath(); g.moveTo(L, Y(km.mitte)); g.lineTo(L + W, Y(km.mitte)); g.stroke(); g.setLineDash([]); }
    var grad = g.createLinearGradient(0, O, 0, O + H); grad.addColorStop(0, 'rgba(62,207,178,.28)'); grad.addColorStop(1, 'rgba(62,207,178,0)');
    g.beginPath(); g.moveTo(X(t[0]), O + H);
    for (var i = 0; i < stand; i++) g.lineTo(X(t[i]), Y(Math.max(LO, Math.min(HI, rr[i]))));
    g.lineTo(X(t[Math.max(0, stand - 1)]), O + H); g.closePath(); g.fillStyle = grad; g.fill();
    g.beginPath(); for (i = 0; i < stand; i++) { var px = X(t[i]), py = Y(Math.max(LO, Math.min(HI, rr[i]))); if (i) g.lineTo(px, py); else g.moveTo(px, py); }
    g.strokeStyle = CYAN; g.lineWidth = 1.6; g.lineJoin = 'round'; g.stroke(); g.lineWidth = 1;
    for (i = 0; i < stand; i++) if (et[i] !== 'N') { g.beginPath(); g.arc(X(t[i]), Y(Math.max(LO, Math.min(HI, rr[i]))), 3.6, 0, 7); g.strokeStyle = BERN; g.stroke(); }
    if (stand > 0 && stand < n) { var kx = X(t[stand - 1]), ky = Y(Math.max(LO, Math.min(HI, rr[stand - 1]))); g.beginPath(); g.arc(kx, ky, 5, 0, 7); g.fillStyle = '#fff'; g.shadowColor = CYAN; g.shadowBlur = 18; g.fill(); g.shadowBlur = 0; }
    if (maus >= 0 && maus < stand) {
      var mx = X(t[maus]), my = Y(Math.max(LO, Math.min(HI, rr[maus])));
      g.strokeStyle = 'rgba(255,255,255,.4)'; g.beginPath(); g.moveTo(mx, O); g.lineTo(mx, O + H); g.stroke();
      g.beginPath(); g.arc(mx, my, 5, 0, 7); g.fillStyle = et[maus] === 'N' ? CYAN : BERN; g.fill();
      var art = { N: de ? 'normal' : 'normal', S: de ? 'früh (S)' : 'early (S)', LS: de ? 'lang-kurz (LS)' : 'long-short (LS)', X: de ? 'Zusatzerkennung (X)' : 'extra detection (X)' }[et[maus]] || et[maus];
      tipp.innerHTML = '<b>' + (de ? 'Schlag ' : 'Beat ') + (maus + 1) + '</b> · ' + mmss(t[maus]) + '<br>' + zahl(rr[maus], 0) + ' ms · ' + zahl(60000 / rr[maus], 1) + ' bpm · ' + art;
      tipp.style.left = Math.max(18, Math.min(82, mx / z.w * 100)) + '%'; tipp.style.top = my + 'px'; tipp.classList.add('an');
    } else tipp.classList.remove('an');
  }

  function zeichnePoin(km) {
    var z = vorbereiten(poin), g = z.g, L = 46, R = 10, O = 12, U = 30, S = Math.min(z.w - L - R, z.h - O - U);
    var X = function (v) { return L + (v - LO) / (HI - LO) * S; }, Y = function (v) { return O + (HI - v) / (HI - LO) * S; };
    g.font = SCHRIFT;
    skala(LO, HI, 100).forEach(function (v) {
      g.strokeStyle = RASTER; g.beginPath(); g.moveTo(L, Y(v)); g.lineTo(L + S, Y(v)); g.moveTo(X(v), O); g.lineTo(X(v), O + S); g.stroke();
      if (v % 200 === 0) { g.fillStyle = ACHSE; g.textAlign = 'right'; g.textBaseline = 'middle'; g.fillText(zahl(v, 0), L - 8, Y(v)); g.textAlign = 'center'; g.textBaseline = 'top'; g.fillText(zahl(v, 0), X(v), O + S + 8); }
    });
    g.strokeStyle = 'rgba(235,230,220,.18)'; g.setLineDash([3, 5]); g.beginPath(); g.moveTo(X(LO), Y(LO)); g.lineTo(X(HI), Y(HI)); g.stroke(); g.setLineDash([]);
    g.fillStyle = ACHSE; g.textAlign = 'center'; g.textBaseline = 'bottom'; g.fillText('RRn (ms) → RRn+1 (ms)', L + S / 2, z.h);
    if (km.sd1 && stand > 20) {
      g.save(); g.translate(X(km.mitte), Y(km.mitte)); g.rotate(-Math.PI / 4);
      var sx = S / (HI - LO); g.beginPath(); g.ellipse(0, 0, km.sd2 * 2 * sx, km.sd1 * 2 * sx, 0, 0, 7);
      g.strokeStyle = 'rgba(62,207,178,.55)'; g.lineWidth = 1.2; g.stroke(); g.fillStyle = 'rgba(62,207,178,.06)'; g.fill(); g.restore(); g.lineWidth = 1;
    }
    for (var i = 1; i < stand; i++) {
      var a = rr[i - 1], b = rr[i]; if (a < LO || a > HI || b < LO || b > HI) continue;
      var ok = et[i] === 'N' && et[i - 1] === 'N', neu = stand < n && stand - i < 6;
      g.beginPath(); g.arc(X(a), Y(b), neu ? 4.2 : 2.8, 0, 7);
      if (ok) { g.fillStyle = neu ? '#fff' : 'rgba(62,207,178,.78)'; g.fill(); } else { g.strokeStyle = BERN; g.stroke(); }
    }
  }

  function anzeigen() {
    var km = kennzahlen(stand);
    feld.hf.textContent = zahl(km.hf, 1); feld.rmssd.textContent = zahl(km.rmssd, 1); feld.sdnn.textContent = zahl(km.sdnn, 1);
    feld.n.textContent = zahl(stand, 0); feld.sd.textContent = km.sd1 ? zahl(km.sd1, 1) + ' / ' + zahl(km.sd2, 1) : '–';
    zeit.textContent = mmss(stand ? t[stand - 1] : 0) + ' / ' + mmss(t[n - 1]);
    regler.value = stand; regler.setAttribute('aria-valuetext', (de ? 'Schlag ' : 'beat ') + stand + ', ' + mmss(stand ? t[stand - 1] : 0));
    zeichneTacho(km); zeichnePoin(km);
  }

  var t0 = 0, s0 = 0, DAUER = 16000;
  function schritt(jetzt) {
    if (!laeuft) return;
    stand = Math.min(n, s0 + Math.round((jetzt - t0) / DAUER * n)); anzeigen();
    if (stand >= n) { laeuft = false; knopf.classList.remove('spielt'); knopf.setAttribute('aria-label', de ? 'Erneut abspielen' : 'Play again'); return; }
    rq = requestAnimationFrame(schritt);
  }
  function spielen() { if (stand >= n) stand = 1; laeuft = true; s0 = stand; t0 = performance.now(); knopf.classList.add('spielt'); knopf.setAttribute('aria-label', de ? 'Anhalten' : 'Pause'); cancelAnimationFrame(rq); rq = requestAnimationFrame(schritt); }
  function halten() { laeuft = false; cancelAnimationFrame(rq); knopf.classList.remove('spielt'); knopf.setAttribute('aria-label', de ? 'Abspielen' : 'Play'); }

  knopf.addEventListener('click', function () { laeuft ? halten() : spielen(); });
  regler.addEventListener('input', function () { halten(); stand = +regler.value; anzeigen(); });
  function zeiger(e) {
    var r = tacho.getBoundingClientRect(), x = (e.touches ? e.touches[0].clientX : e.clientX) - r.left, L = 46, W = r.width - 56;
    var ms = (x - L) / W * t[n - 1], best = -1, bd = 1e9;
    for (var i = 0; i < stand; i++) { var d = Math.abs(t[i] - ms); if (d < bd) { bd = d; best = i; } }
    maus = best; if (laeuft) halten(); anzeigen();
  }
  tacho.addEventListener('pointermove', zeiger); tacho.addEventListener('pointerdown', zeiger);
  tacho.addEventListener('pointerleave', function () { maus = -1; anzeigen(); });
  window.addEventListener('resize', function () { if (n) anzeigen(); });

  fetch(wurzel.getAttribute('data-herzlabor')).then(function (r) { return r.json(); }).then(function (d) {
    rr = d.rrMs; n = rr.length; var lab = d.etiketten || {}; var s = 0;
    for (var i = 0; i < n; i++) { et.push(lab[String(i)] || 'N'); s += rr[i]; t.push(s); }
    var nn = rr.filter(function (v, j) { return et[j] === 'N'; }).slice().sort(function (a, b) { return a - b; });
    LO = Math.floor((nn[Math.floor(nn.length * .005)] - 60) / 100) * 100; HI = Math.ceil((nn[Math.ceil(nn.length * .995) - 1] + 60) / 100) * 100;
    regler.max = n; stand = ruhig ? n : 1; anzeigen();
    if (ruhig || !('IntersectionObserver' in window)) { stand = n; anzeigen(); return; }
    var io = new IntersectionObserver(function (ein) { ein.forEach(function (e) { if (e.isIntersecting && !gestartet) { gestartet = true; spielen(); io.disconnect(); } }); }, { threshold: .45 });
    io.observe(wurzel);
  }).catch(function () { wurzel.classList.add('hl-fehlt'); });
})();
