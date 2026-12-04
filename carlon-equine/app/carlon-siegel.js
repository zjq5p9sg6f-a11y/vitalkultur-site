/* carlon-siegel.js — Rohsiegel „carlon-rohsiegel/1“ der CARLON-Equine-App in JavaScript (04.12.2026, Rundlauf .carlon 1/4).
   Quelle (nur gelesen, nicht geändert): CarlonCore/Sources/CarlonCore/EquineSession.swift, EquineRohSchichten.hashes/gesamt.
   Kanonische Form, nicht JSON-Text: Int als Int64 little-endian, Double als IEEE-754-Bitmuster little-endian (NaN einheitlich
   0x7FF8000000000000), Reihe = Anzahl + Werte. Gesamtsiegel = SHA-256 über die nach Schichtnamen sortierten Zeilen „schicht=hash\n“.
   Abgedeckt: Schicht rrIntervalsMs (die Visite hat keine Rohdaten-, Lücken- oder PMD-Schicht; fehlt eine Schicht, fehlt sie auch hier).
   Browser und Node (globalThis.crypto.subtle). */
(function (root) {
  'use strict';
  const VERFAHREN = 'carlon-rohsiegel/1';
  const hex = (buf) => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
  const sha256 = async (u8) => hex(await root.crypto.subtle.digest('SHA-256', u8));
  function reihe(rr) {
    const b = new ArrayBuffer(8 + 8 * rr.length), v = new DataView(b);
    v.setBigInt64(0, BigInt(rr.length), true);
    rr.forEach((x, i) => { if (Number.isNaN(x)) v.setBigUint64(8 + 8 * i, 0x7FF8000000000000n, true); else v.setFloat64(8 + 8 * i, x, true); });
    return new Uint8Array(b);
  }
  async function schichten(rr) { return { rrIntervalsMs: await sha256(reihe(rr)) }; }
  async function gesamt(h) { return sha256(new TextEncoder().encode(Object.keys(h).sort().map(k => `${k}=${h[k]}\n`).join(''))); }
  /** Siegel wie die App beim ersten Speichern („first-save“). erstelltAm als ISO-Text (Format der App: ms + Z). */
  async function siegel(rr, { anlass = 'first-save', erstelltAm = new Date().toISOString() } = {}) {
    const h = await schichten(rr);
    return { sha256: await gesamt(h), erstelltAm, schichten: Object.keys(h).sort(), schichtSha256: h, anlass, verfahren: VERFAHREN };
  }
  /** Prüfen: 'verified' | 'modified' | 'unsealed(legacy)' (Exportwerte der App). Nur die Schicht rrIntervalsMs ist prüfbar. */
  async function pruefen(rr, s) {
    if (!s || s.verfahren !== VERFAHREN) return 'unsealed(legacy)';
    const h = await schichten(rr);
    return s.schichtSha256 && s.schichtSha256.rrIntervalsMs === h.rrIntervalsMs ? 'verified' : 'modified';
  }
  const api = { VERFAHREN, siegel, pruefen, schichten, gesamt };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.CarlonSiegel = api;
})(typeof window !== 'undefined' ? window : globalThis);
