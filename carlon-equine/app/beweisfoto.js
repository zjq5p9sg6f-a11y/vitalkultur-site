/* beweisfoto.js — Beweisfoto je Reha-Intervention mit Siegel „carlon-beweisfoto/1“ (09.12.2026, Jan 13:12:
   „Beweisfoto vom Pferd zum Beispiel im Aquatrainer für die Session … mit einem fälschungssicheren Zeit- und Datumsstempel“).

   Was das Siegel leistet und was nicht (so steht es auch in Akte und Bericht):
   · Jede spätere Änderung am gespeicherten Foto, an Zeit, Sitzung oder Pferd bricht das Siegel → „verändert“.
   · Fotos eines Geräts bilden eine Kette (jedes Siegel enthält das vorige). Ein entferntes oder eingeschobenes Foto
     bricht die Kette des Nachfolgers.
   · Die Zeit kommt von der Uhr des Geräts. Verstellt jemand die Uhr VOR der Aufnahme, kann das Gerät allein das nicht
     beweisen. Darum drei Proben, die ein verstelltes oder nachgereichtes Foto sichtbar machen:
       (1) frisch: Dateizeit der Kamera ≈ Aufnahmezeit (Foto aus der Galerie fällt auf),
       (2) Uhrsprung: Wanduhr gegen die monotone Uhr der Seite (Uhr seit dem Öffnen verstellt fällt auf),
       (3) Reihenfolge: nicht früher als das vorige Foto der Kette, und innerhalb der Sitzung.
     Eine unabhängige Zeitbestätigung (Zeitstempeldienst) ist NICHT eingebaut; der Bericht sagt „Zeit vom Gerät“.
   Kein Server, kein Netz nötig. Browser und Node (globalThis.crypto.subtle). */
(function (root) {
  'use strict';
  const VERFAHREN = 'carlon-beweisfoto/1';
  const FRISCH_SEK = 120;          // Kamera schreibt die Datei beim Auslösen; Galerie-Fotos sind älter
  const UHRSPRUNG_SEK = 60;        // Wanduhr gegen monotone Uhr der Seite
  const VOR_SITZUNG_SEK = 2 * 3600, NACH_SITZUNG_SEK = 24 * 3600;
  const hex = (buf) => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
  const sha256 = async (u8) => hex(await root.crypto.subtle.digest('SHA-256', u8));
  const text = (s) => new TextEncoder().encode(s);

  /** Kanonische Form: feste Feldfolge, eine Zeile je Feld. Jede Änderung an einem Feld ändert das Siegel. */
  function kanon(f) {
    return [VERFAHREN, f.id, f.sitzungId, f.pferdId, f.aufgenommenAm, f.dateiZeit || '', f.uhrSprungSek == null ? '' : String(f.uhrSprungSek),
      f.mime, String(f.bytes), f.fotoSha256, f.vorgaenger || ''].join('\n');
  }
  async function siegelVon(f) { return sha256(text(kanon(f))); }

  function base64ZuBytes(b64) {
    if (typeof atob === 'function') { const s = atob(b64), u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; }
    return new Uint8Array(Buffer.from(b64, 'base64'));
  }
  function bytesAusDataUrl(d) { const i = String(d || '').indexOf(','); return i < 0 ? new Uint8Array(0) : base64ZuBytes(d.slice(i + 1)); }

  /** Monotone Uhr der Seite gegen Wanduhr: > 60 s Abstand = Uhr wurde seit dem Öffnen der Seite verstellt. */
  function uhrSprungSek() {
    try { if (root.performance && root.performance.timeOrigin) return Math.round((Date.now() - (root.performance.timeOrigin + root.performance.now())) / 1000); } catch (_) { }
    return null;
  }

  /** Neues Beweisfoto versiegeln. bytes = die gespeicherten Bilddaten (genau die, die später geprüft werden). */
  async function versiegeln({ bytes, mime = 'image/jpeg', sitzungId, pferdId, dateiZeit = null, vorgaenger = null, jetzt = new Date(), id = null, uhrSprung }) {
    const f = {
      verfahren: VERFAHREN, id: id || ('bf_' + jetzt.getTime().toString(36) + '_' + Math.random().toString(36).slice(2, 8)),
      sitzungId: String(sitzungId), pferdId: String(pferdId), aufgenommenAm: jetzt.toISOString(),
      dateiZeit: dateiZeit ? new Date(dateiZeit).toISOString() : null, uhrSprungSek: uhrSprung === undefined ? uhrSprungSek() : uhrSprung,
      mime, bytes: bytes.length, fotoSha256: await sha256(bytes), vorgaenger: vorgaenger || null
    };
    f.siegel = await siegelVon(f);
    return f;
  }

  /** Prüfen. foto = gespeicherte Angaben, bytes = gespeicherte Bilddaten, vorher = voriges Foto der Kette (oder null),
      sitzung = {startTapAt|startedAt, endedAt, durationSec}. Ergebnis: status 'unverändert' | 'verändert' | 'unversiegelt',
      zeit 'plausibel' | 'auffällig', gruende = Liste in Klartext (DE). */
  async function pruefen(foto, bytes, { vorher = null, sitzung = null } = {}) {
    const gruende = [];
    if (!foto || foto.verfahren !== VERFAHREN || !foto.siegel) return { status: 'unversiegelt', zeit: 'auffällig', gruende: ['ohne Siegel'] };
    let status = 'unverändert';
    if (!bytes || bytes.length !== foto.bytes || await sha256(bytes) !== foto.fotoSha256) { status = 'verändert'; gruende.push('Bilddaten verändert'); }
    if (await siegelVon(foto) !== foto.siegel) { status = 'verändert'; gruende.push('Angaben (Zeit, Sitzung oder Pferd) verändert'); }
    if (vorher && foto.vorgaenger !== vorher.siegel) { status = 'verändert'; gruende.push('Kette gebrochen: voriges Foto fehlt oder wurde verändert'); }
    let zeit = 'plausibel';
    const t = Date.parse(foto.aufgenommenAm);
    if (foto.dateiZeit && Math.abs(t - Date.parse(foto.dateiZeit)) / 1000 > FRISCH_SEK) { zeit = 'auffällig'; gruende.push('Foto nicht frisch aufgenommen (Dateizeit ' + foto.dateiZeit + ')'); }
    if (!foto.dateiZeit) { zeit = 'auffällig'; gruende.push('keine Dateizeit der Kamera'); }
    if (foto.uhrSprungSek != null && Math.abs(foto.uhrSprungSek) > UHRSPRUNG_SEK) { zeit = 'auffällig'; gruende.push('Geräteuhr seit dem Öffnen um ' + foto.uhrSprungSek + ' s verstellt'); }
    if (vorher && Date.parse(vorher.aufgenommenAm) > t) { zeit = 'auffällig'; gruende.push('früher als das vorige Foto (Uhr zurückgestellt?)'); }
    if (sitzung) {
      const a = Date.parse(sitzung.startTapAt || sitzung.startedAt);
      const e = sitzung.endedAt ? Date.parse(sitzung.endedAt) : a + 1000 * (sitzung.durationSec || 0);
      if (isFinite(a) && (t < a - VOR_SITZUNG_SEK * 1000 || t > e + NACH_SITZUNG_SEK * 1000)) { zeit = 'auffällig'; gruende.push('Zeit liegt außerhalb der Sitzung'); }
    }
    return { status, zeit, gruende };
  }

  /** Browser: Kameradatei verkleinern (lange Kante 1600 px, JPEG 0,85). Versiegelt werden genau diese Bytes. */
  async function verkleinern(datei, kante = 1600) {
    const bild = await createImageBitmap(datei);
    const s = Math.min(1, kante / Math.max(bild.width, bild.height)), w = Math.round(bild.width * s), h = Math.round(bild.height * s);
    const c = document.createElement('canvas'); c.width = w; c.height = h; c.getContext('2d').drawImage(bild, 0, 0, w, h);
    const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.85));
    return new Uint8Array(await blob.arrayBuffer());
  }
  function alsDataUrl(bytes, mime = 'image/jpeg') {
    let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return 'data:' + mime + ';base64,' + (typeof btoa === 'function' ? btoa(s) : Buffer.from(bytes).toString('base64'));
  }

  root.Beweisfoto = { VERFAHREN, FRISCH_SEK, UHRSPRUNG_SEK, kanon, versiegeln, pruefen, verkleinern, alsDataUrl, bytesAusDataUrl, sha256 };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.Beweisfoto;
})(typeof globalThis !== 'undefined' ? globalThis : this);
