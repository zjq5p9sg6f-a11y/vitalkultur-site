/* beweisfoto.js — Beweisfoto je Reha-Intervention mit Siegel „carlon-beweisfoto/2“ (09.12.2026, Jan 13:12:
   „Beweisfoto vom Pferd zum Beispiel im Aquatrainer für die Session … mit einem fälschungssicheren Zeit- und Datumsstempel“).
   /2 nach Zweitlesung A1209-144857-21ca (Fable, Opus, Astra): eindeutige Kodierung, Kette je Sitzung, Zuordnung und
   Sitzungsbeginn geprüft, Geräteschlaf beschuldigt nicht, Zukunft und ungültige Zeiten fallen auf. /1 war nie live.

   Was das Siegel leistet und was nicht (so steht es auch in Akte und Bericht, Text GRENZE):
   · Eine spätere Änderung an Foto, Zeit, Sitzung, Pferd oder Sitzungsbeginn, ohne neu zu versiegeln, zeigt „verändert“.
   · Fotos einer Sitzung bilden eine Kette (Nr. und voriges Siegel versiegelt). Fehlt ein Foto am Anfang oder in der
     Mitte, fällt das am Nachfolger auf. Ein entferntes LETZTES Foto ist auf dem Gerät allein nicht erkennbar.
   · GRENZE: Das Siegel wird auf dem Gerät ohne Geheimnis berechnet. Wer Zugriff auf den Gerätespeicher hat, kann Foto und
     Siegel gemeinsam neu berechnen. Fälschungssicher wird es erst mit einem unabhängigen Zeitstempeldienst (nicht eingebaut).
   · Die Zeit kommt von der Uhr des Geräts. Hinweise, keine Beweise: (1) Dateizeit weicht ab (z. B. Foto aus der Galerie),
     (2) Wanduhr seit dem Öffnen zurückgestellt (vorgestellt ist von Geräteschlaf nicht zu unterscheiden, darum still),
     (3) früher als das vorige Foto, in der Zukunft, außerhalb des Sitzungsfensters (30 min davor bis 2 h danach).
   Kein Server, kein Netz nötig. Browser und Node (globalThis.crypto.subtle). */
(function (root) {
  'use strict';
  const VERFAHREN = 'carlon-beweisfoto/2';
  const FRISCH_SEK = 120;          // Kamera schreibt die Datei beim Auslösen; Galerie-Fotos sind älter
  const UHRSPRUNG_SEK = 60;        // Wanduhr gegen monotone Uhr der Seite, nur ZURÜCK zählt (vor = auch Geräteschlaf)
  const VOR_SITZUNG_SEK = 30 * 60, NACH_SITZUNG_SEK = 2 * 3600, ZUKUNFT_SEK = 300;
  const GRENZE = 'Das Siegel wird auf dem Gerät ohne Geheimnis berechnet: Wer Zugriff auf den Gerätespeicher hat, kann Foto und Siegel gemeinsam neu berechnen. Die Zeit stammt von der Geräteuhr. Ein unabhängiger Zeitstempeldienst ist nicht eingebaut.';
  const GRENZE_EN = 'The seal is computed on the device without a secret: anyone with access to the device storage can recompute photo and seal together. The time comes from the device clock. No independent time-stamping service is built in.';
  const hex = (buf) => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
  const sha256 = async (u8) => hex(await root.crypto.subtle.digest('SHA-256', u8));
  const text = (s) => new TextEncoder().encode(s);

  /** Kanonische Form: JSON-Feld (Array mit fester Folge, typisiert) – eindeutig, auch bei Zeilenumbrüchen in IDs. */
  function kanon(f) {
    return JSON.stringify([VERFAHREN, f.id, f.sitzungId, f.pferdId, f.sitzungStart, f.nr, f.aufgenommenAm, f.dateiZeit || null,
      f.uhrSprungSek == null ? null : f.uhrSprungSek, f.mime, f.bytes, f.fotoSha256, f.vorgaenger || null]);
  }
  async function siegelVon(f) { return sha256(text(kanon(f))); }

  function base64ZuBytes(b64) {
    if (typeof atob === 'function') { const s = atob(b64), u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; }
    return new Uint8Array(Buffer.from(b64, 'base64'));
  }
  function bytesAusDataUrl(d) { const i = String(d || '').indexOf(','); return i < 0 ? new Uint8Array(0) : base64ZuBytes(d.slice(i + 1)); }

  /** Wanduhr minus monotone Uhr der Seite. Negativ = Wanduhr seit dem Öffnen zurückgestellt; positiv auch durch Geräteschlaf. */
  function uhrSprungSek() {
    try { if (root.performance && root.performance.timeOrigin) return Math.round((Date.now() - (root.performance.timeOrigin + root.performance.now())) / 1000); } catch (_) { }
    return null;
  }

  const leer = (x) => x == null || String(x).trim() === '' || String(x) === 'undefined';
  const iso = (x) => { if (x == null || x === '') return null; const t = typeof x === 'number' ? x : x instanceof Date ? x.getTime() : Date.parse(x); return isFinite(t) ? new Date(t).toISOString() : null; };

  /** Neues Beweisfoto versiegeln. bytes = die gespeicherten Bilddaten (genau die, die später geprüft werden).
      sitzungStart = Beginn der Sitzung zum Zeitpunkt des Fotos; vorgaenger/nr = letztes Foto DIESER Sitzung. */
  async function versiegeln({ bytes, mime = 'image/jpeg', sitzungId, pferdId, sitzungStart, dateiZeit = null, vorgaenger = null, nr = 1, jetzt = new Date(), id = null, uhrSprung }) {
    if (leer(sitzungId) || leer(pferdId)) throw new Error('Sitzung und Pferd fehlen');
    if (!iso(sitzungStart)) throw new Error('Sitzungsbeginn fehlt');
    if (!bytes || !bytes.length) throw new Error('keine Bilddaten');
    const f = {
      verfahren: VERFAHREN, id: id || ('bf_' + jetzt.getTime().toString(36) + '_' + Math.random().toString(36).slice(2, 8)),
      sitzungId: String(sitzungId), pferdId: String(pferdId), sitzungStart: iso(sitzungStart), nr: Number(nr) || 1, aufgenommenAm: jetzt.toISOString(),
      dateiZeit: dateiZeit ? iso(dateiZeit) : null, uhrSprungSek: uhrSprung === undefined ? uhrSprungSek() : uhrSprung,
      mime, bytes: bytes.length, fotoSha256: await sha256(bytes), vorgaenger: vorgaenger || null
    };
    f.siegel = await siegelVon(f);
    return f;
  }

  /** Prüfen. foto = gespeicherte Angaben, bytes = gespeicherte Bilddaten, vorher = voriges Foto DIESER Sitzung (oder null),
      vorherBytes = dessen Bilddaten (optional), sitzung = Sitzung, in deren Akte das Foto steht {id, horseId, startTapAt|startedAt,
      endedAt, durationSec}, jetzt = Prüfzeit. Ergebnis: status 'unverändert' | 'verändert' | 'unversiegelt',
      zeit 'plausibel' | 'auffällig', gruende = Liste in Klartext (DE). */
  async function pruefen(foto, bytes, { vorher = null, vorherBytes = null, sitzung = null, jetzt = new Date() } = {}) {
    const gruende = [];
    if (!foto || foto.verfahren !== VERFAHREN || !foto.siegel) return { status: 'unversiegelt', zeit: 'auffällig', gruende: ['ohne Siegel'] };
    let status = 'unverändert';
    const verändert = (g) => { status = 'verändert'; gruende.push(g); };
    if (!bytes || bytes.length !== foto.bytes || await sha256(bytes) !== foto.fotoSha256) verändert('Bilddaten verändert');
    if (await siegelVon(foto) !== foto.siegel) verändert('Angaben (Zeit, Sitzung oder Pferd) verändert');
    // Kette je Sitzung
    if (foto.vorgaenger && !vorher) verändert('Kette: voriges Foto dieser Sitzung fehlt');
    if (!foto.vorgaenger && foto.nr > 1) verändert('Kette: Verweis auf voriges Foto fehlt');
    if (vorher) {
      if (foto.vorgaenger !== vorher.siegel) verändert('Kette gebrochen: voriges Foto fehlt oder wurde ersetzt');
      else if (vorher.verfahren !== VERFAHREN || await siegelVon(vorher) !== vorher.siegel) verändert('Kette: Angaben des vorigen Fotos verändert');
      else if (vorherBytes && (vorherBytes.length !== vorher.bytes || await sha256(vorherBytes) !== vorher.fotoSha256)) verändert('Kette: Bilddaten des vorigen Fotos verändert');
      if (vorher.nr != null && foto.nr !== vorher.nr + 1) verändert('Kette: Nummer passt nicht zum vorigen Foto');
    }
    // Zuordnung zur Akte, in der das Foto steht
    if (sitzung) {
      if (sitzung.id != null && String(sitzung.id) !== foto.sitzungId) verändert('Zuordnung: Foto gehört zu einer anderen Sitzung');
      if (sitzung.horseId != null && String(sitzung.horseId) !== foto.pferdId) verändert('Zuordnung: Foto gehört zu einem anderen Pferd');
      const s0 = iso(sitzung.startTapAt || sitzung.startedAt);
      if (s0 && foto.sitzungStart && s0 !== foto.sitzungStart) verändert('Sitzungsbeginn seit dem Foto verändert');
    }
    let zeit = 'plausibel';
    const auffällig = (g) => { zeit = 'auffällig'; gruende.push(g); };
    const t = Date.parse(foto.aufgenommenAm), jt = (jetzt instanceof Date ? jetzt : new Date(jetzt)).getTime();
    if (!isFinite(t)) auffällig('Aufnahmezeit nicht prüfbar');
    if (foto.dateiZeit) { const d = Math.abs(t - Date.parse(foto.dateiZeit)) / 1000; if (!(d <= FRISCH_SEK)) auffällig('Dateizeit weicht um ' + Math.round(d / 60) + ' min von der Aufnahmezeit ab (z. B. Foto aus der Galerie)'); }
    else auffällig('keine Dateizeit der Kamera');
    if (foto.uhrSprungSek != null && foto.uhrSprungSek < -UHRSPRUNG_SEK) auffällig('Geräteuhr seit dem Öffnen der Seite um ' + (-foto.uhrSprungSek) + ' s zurückgestellt');
    if (isFinite(jt) && t > jt + ZUKUNFT_SEK * 1000) auffällig('Aufnahmezeit liegt in der Zukunft');
    if (vorher && Date.parse(vorher.aufgenommenAm) > t) auffällig('früher als das vorige Foto (Uhr zurückgestellt?)');
    if (sitzung) {
      const a = Date.parse(sitzung.startTapAt || sitzung.startedAt);
      const e = sitzung.endedAt ? Date.parse(sitzung.endedAt) : (sitzung.durationSec ? a + 1000 * sitzung.durationSec : NaN);
      if (!isFinite(a)) auffällig('Sitzungsbeginn nicht prüfbar');
      else if (t < a - VOR_SITZUNG_SEK * 1000) auffällig('Zeit liegt vor dem Sitzungsfenster (mehr als 30 min vor Beginn)');
      else if (sitzung.endedAt != null && !isFinite(e)) auffällig('Sitzungsende nicht prüfbar');
      else if (isFinite(e) && t > e + NACH_SITZUNG_SEK * 1000) auffällig('Zeit liegt nach dem Sitzungsfenster (mehr als 2 h nach Ende)');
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

  root.Beweisfoto = { VERFAHREN, GRENZE, GRENZE_EN, FRISCH_SEK, UHRSPRUNG_SEK, kanon, versiegeln, pruefen, verkleinern, alsDataUrl, bytesAusDataUrl, sha256 };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.Beweisfoto;
})(typeof globalThis !== 'undefined' ? globalThis : this);
