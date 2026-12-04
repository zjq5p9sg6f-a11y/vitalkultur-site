/* beleg.js — EMPFANGSBELEG gegen Rückdatierung (ENTWURF 04.12.2026, kein Deploy).
   Schließt die Grenze aus siegel.js: Eine gekündigte Praxis kann mit ihrer letzten Lizenz weiter siegeln, wenn sie die
   Exportzeit in deren Laufzeit zurückdatiert.

   ABLAUF
     1. Visite versiegelt wie bisher (siegel.js). Danach schickt sie dem Lizenzdienst NUR
        { h: SHA-256(Siegel-Signatur), lizenz }. Keine Pferdedaten, kein Inhalt, kein Inhalts-Hash.
     2. Der Lizenzdienst (zustandslos, keine Datenbank) prüft die Lizenz mit dem eigenen Schlüssel und stellt nur aus,
        solange die Lizenz samt Kulanz gilt: jetzt ≤ exp + KULANZ_S. Er signiert
        `carlon-beleg-v1.<h>.<pk>.<t>` mit t = Serverzeit.
     3. Der Beleg kommt als Feld `beleg` ins Siegel. Er ist NICHT Teil der Praxis-Signatur (er entsteht danach),
        bindet sich aber über h an genau diese Signatur.
     4. Der Empfänger prüft offline: Beleg echt (unser Schlüssel) · h passt zur Signatur · pk passt zur Lizenz.
        Dann zeigt er „bestätigt am <t> (Lizenzdienst)“ statt „laut Absender“.
   WAS DABEI HERAUSKOMMT
     · Rückdatiert nach Lizenzende: kein Beleg erhältlich → Anzeige bleibt „Exportdatum laut Absender, ohne Beleg“.
     · Beleg aus anderem Export kopiert: h passt nicht → Beleg wird ignoriert.
     · Absenderzeit weit vor der Belegzeit (> 24 h): Hinweis „Exportdatum laut Absender weicht vom Beleg ab“.
     · Offline exportiert: kein Beleg; Visite kann ihn nachholen, solange die Lizenz gilt (dann zeigt t den Nachholzeitpunkt).
   OFFEN (Vertrieb, Lizenzdienst-Teil): Endpunkt POST /beleg, Ratenbegrenzung je pk, gleicher Schlüssel wie Lizenzen
   oder eigener Belegschlüssel (Empfehlung: eigener, kid im Beleg). */
(function (wurzel) {
  'use strict';
  const V = 1, KULANZ_S = 14 * 86400, ABWEICHUNG_S = 86400;
  const enc = new TextEncoder();
  const b64u = b => { const u = new Uint8Array(b); let s = ''; for (let i = 0; i < u.length; i++) s += String.fromCharCode(u[i]); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
  const unb64u = s => { s = String(s).replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; const b = atob(s), u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; };
  const sha = async t => b64u(await crypto.subtle.digest('SHA-256', enc.encode(t)));
  const A = { name: 'ECDSA', namedCurve: 'P-256' }, H = { name: 'ECDSA', hash: 'SHA-256' };
  const nachricht = (h, pk, t) => enc.encode(`carlon-beleg-v${V}.${h}.${pk}.${t}`);
  const B64U = /^[A-Za-z0-9_-]{16,128}$/;

  async function lizenzLesen(key, pubJwk) {
    try {
      let k = String(key || '').trim(); if (k.startsWith('CARLON-')) k = k.slice(7);
      const [p, s] = k.split('.'); if (!p || !s) return null;
      const pub = await crypto.subtle.importKey('jwk', pubJwk, A, false, ['verify']);
      if (!await crypto.subtle.verify(H, pub, unb64u(s), enc.encode(p))) return null;
      const d = JSON.parse(new TextDecoder().decode(unb64u(p)));
      return d && d.iss === 'carlon-clinic' && d.typ === 'lic' && typeof d.exp === 'number' && typeof d.pk === 'string' ? d : null;
    } catch (_) { return null; }
  }

  /* LIZENZDIENST-SEITE (Vertrieb setzt sie im Worker um). Zustandslos: nur Eingabe, eigener Schlüssel, Uhr. */
  async function ausstellen({ h, lizenz }, { belegKey, lizenzPubJwk, jetzt }) {
    if (typeof h !== 'string' || !B64U.test(h)) return { ok: false, grund: 'h fehlt oder ungültig' };
    const l = await lizenzLesen(lizenz, lizenzPubJwk);
    if (!l) return { ok: false, grund: 'Lizenz ungültig' };
    const t = Math.floor(jetzt != null ? jetzt : Date.now() / 1000);
    if (t > l.exp + KULANZ_S) return { ok: false, grund: 'Lizenz abgelaufen' };
    const sig = await crypto.subtle.sign(H, belegKey, nachricht(h, l.pk, t));
    return { ok: true, beleg: { v: V, h, pk: l.pk, t, sig: b64u(sig) } };
  }

  /* VISITE-SEITE: Eingabe für den Dienst aus einem fertigen Siegel. */
  const anfrage = async siegel => ({ h: await sha(siegel.sig), lizenz: siegel.lizenz });

  /* EMPFÄNGER: Beleg zum Siegel prüfen. lizenz = bereits geprüfte Lizenz aus siegel.js (oder null).
     Ergebnis: { belegt: bool, zeit?, hinweis? } — ändert die Siegel-Stufe nie, nur die Zeitangabe. */
  async function pruefen(siegel, lizenz, belegPubJwk) {
    const b = siegel && siegel.beleg;
    if (!b) return { belegt: false, hinweis: 'Exportdatum laut Absender, ohne Beleg' };
    try {
      if (b.v !== V || typeof b.t !== 'number' || !b.sig || Object.keys(b).some(k => !['v', 'h', 'pk', 't', 'sig'].includes(k)))
        return { belegt: false, hinweis: 'Beleg unlesbar' };
      if (b.h !== await sha(siegel.sig)) return { belegt: false, hinweis: 'Beleg gehört nicht zu diesem Export' };
      if (!lizenz || b.pk !== lizenz.pk) return { belegt: false, hinweis: 'Beleg passt nicht zur Lizenz' };
      const pub = await crypto.subtle.importKey('jwk', belegPubJwk, A, false, ['verify']);
      if (!await crypto.subtle.verify(H, pub, unb64u(b.sig), nachricht(b.h, b.pk, b.t))) return { belegt: false, hinweis: 'Beleg-Signatur ungültig' };
      const r = { belegt: true, zeit: b.t };
      if (typeof siegel.zeit === 'number' && b.t - siegel.zeit > ABWEICHUNG_S) r.hinweis = 'Exportdatum laut Absender weicht vom Beleg ab';
      if (typeof siegel.zeit === 'number' && siegel.zeit - b.t > 3600) r.hinweis = 'Exportdatum laut Absender liegt nach dem Beleg';
      return r;
    } catch (_) { return { belegt: false, hinweis: 'Beleg unlesbar' }; }
  }

  const api = { V, KULANZ_S, ABWEICHUNG_S, ausstellen, anfrage, pruefen, lizenzLesen };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else wurzel.Beleg = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
