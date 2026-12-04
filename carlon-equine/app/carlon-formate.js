/* ═══════════════════════════════════════════════════════════════════════════
   carlon-formate.js — jede Datei der CARLON-Equine-App öffnet in Visite (05.11.2026)
   ───────────────────────────────────────────────────────────────────────────
   ANLASS: Prüfstand Chrome, 05.11.2026. Die App (iPhone/iPad) schrieb über ihre
   eigenen Knöpfe 8 Exportarten einer echten Aufnahme; Visite öffnete davon 2.
   Roh-JSON, beide CSV, der Forschungs-Zip und die .carlon-Übergabe kamen nicht an —
   die CSV wurde sogar für ein Adressbuch gehalten und das Fenster schloss sich still.

   WAS DIESE DATEI TUT: Sie übersetzt jedes App-Format in die Form, die der
   Importer schon kennt ({subject, session, rrIntervalsMs, metrics}), und rechnet
   fehlende Kennzahlen mit DEMSELBEN Weg wie die Messstation (HRVVorstufe.analysiere,
   in der Testkette gegen EquineFilterPipeline.swift bis zur letzten Stelle geprüft).
   Sie rechnet NIE aus der ungefilterten Reihe — dieser Rückfall lag beim Pferd
   130–177 % über dem korrigierten Wert (AV-Block, Bewegung).

   Formate (Erzeuger in Klammern, alle in CarlonEquine/):
     .carlon            Übergabe: Pferd + Protokoll + Aufnahmen (EquineUebergabePaket,
                        JSON, Raw-Deflate — NSData .zlib)
     *_raw.json         Roh-RR (EquineExportEngine, schema carlon_equine_raw_v1)
     *.csv  (RR-Reihe)  Forschungs-CSV und Roh-CSV (EquineWorldClassExporter /
                        EquineExportEngine) — erkannt an der Kopfzeile
     *_research.zip     Forschungspaket (EquineGoldStandardExporter): *_rr_kubios.csv
   Der App-JSON-Export mit Kennzahlen und FHIR laufen wie bisher direkt im Importer.
   Reines JavaScript, Browser und Node (Testkette: LogicTests/visite_formate.js).
   ═══════════════════════════════════════════════════════════════════════════ */
(function (root) {
  'use strict';
  const V = root.HRVVorstufe || (typeof require === 'function' ? require('./hrv-vorstufe.js') : null);

  const text = (u8) => new TextDecoder('utf-8').decode(u8);
  const num = (x) => { const v = typeof x === 'string' ? parseFloat(x.replace(',', '.')) : x; return Number.isFinite(v) ? v : null; };

  async function inflateRaw(u8) {
    const s = new Blob([u8]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(s).arrayBuffer());
  }

  /* ── ZIP über das Zentralverzeichnis (gespeichert ODER deflate) ─────────── */
  async function zipEintraege(u8) {
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    let eocd = -1;
    for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) return null;
    const n = dv.getUint16(eocd + 10, true); let p = dv.getUint32(eocd + 16, true);
    const out = {};
    for (let k = 0; k < n; k++) {
      if (dv.getUint32(p, true) !== 0x02014b50) return null;
      const methode = dv.getUint16(p + 10, true), groesse = dv.getUint32(p + 20, true);
      const nl = dv.getUint16(p + 28, true), xl = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true);
      const lokal = dv.getUint32(p + 42, true);
      const name = text(u8.subarray(p + 46, p + 46 + nl));
      const start = lokal + 30 + dv.getUint16(lokal + 26, true) + dv.getUint16(lokal + 28, true);
      const roh = u8.subarray(start, start + groesse);
      out[name] = methode === 0 ? roh : methode === 8 ? await inflateRaw(roh) : null;
      p += 46 + nl + xl + cl;
    }
    return out;
  }

  /* ── Kopf „# schluessel: wert" + eine RR-Spalte ────────────────────────── */
  function carlonCSV(t) {
    const zeilen = t.split(/\r?\n/);
    const erste = (zeilen[0] || '').trim();
    const kennung = /^#\s*carlon_equine_(world_class|research_rr)/i.test(erste) ? 'forschung'
      : /^#\s*CARLON Equine\b.*Raw RR/i.test(erste) ? 'roh' : null;
    const kopf = {}; let kopfzeile = null, i = 0;
    for (; i < zeilen.length; i++) {
      const z = zeilen[i];
      if (z.startsWith('#')) { const m = /^#\s*([A-Za-z_]+):\s*(.*)$/.exec(z); if (m) kopf[m[1]] = m[2].trim(); continue; }
      if (z.trim()) { kopfzeile = z.split(',').map(s => s.trim().toLowerCase()); i++; break; }
    }
    if (!kopfzeile) return null;
    const spalte = ['rr_interval_ms', 'rr_ms', 'rr'].map(s => kopfzeile.indexOf(s)).find(x => x >= 0);
    if (spalte == null || (!kennung && kopfzeile.length > 3)) return null;   // keine RR-Spalte ⇒ kein CARLON-CSV
    const rr = [];
    for (; i < zeilen.length; i++) { const v = num((zeilen[i].split(',')[spalte] || '').trim()); if (v != null && v > 0) rr.push(v); }
    return rr.length ? { kennung, kopf, rr } : null;
  }

  /* ── Eine Aufnahme in der Form des Importers, Kennzahlen über die Messstation ── */
  function aufnahme(rr, m) {
    const v = V && rr.length >= 30 ? V.analysiere(rr) : null;
    const raw = {
      subject: { id: m.pferdId || null, nameAtTime: m.name || null, species: m.art || 'horse', breed: m.rasse || null },
      session: { id: m.id || null, startedAt: m.start || null, endedAt: m.ende || null,
                 durationSec: num(m.dauer) ?? rr.reduce((a, b) => a + b, 0) / 1000, beatCount: rr.length, intent: m.intent || null },
      rrIntervalsMs: rr,
      source: { app: m.quelle, file: m.datei },
      importHinweis: v ? null : (V && V.abbruchGrund ? V.abbruchGrund(rr) : 'zu kurz'),
    };
    if (v) {
      raw.metrics = {
        timeDomain: { rmssdMs: v.rmssdMs, sdnnMs: v.sdnnMs, meanHRBpm: v.meanHrBpm, pNN50Pct: v.pnn50Pct,
                      nnCleaningMethod: 'equine_filter_pipeline_hrv_vorstufe' },
        nonLinear: { dfaAlpha1: v.dfaAlpha1, sd1Ms: v.sd1Ms, sd2Ms: v.sd2Ms },
        frequencyDomain: { lfHfRatio: v.lfHfRatio },
        equineSpecific: { avBlockCount: v.avBlockCount },
      };
      raw.quality = { artifactRatePct: v.artefaktRatePct };
    }
    return raw;
  }

  const PDF_GRUND = 'PDF-Bericht zum Lesen — die Messdaten stecken in der .carlon- oder .json-Datei derselben Aufnahme';

  /**
   * Erkennt eine App-Datei und liefert die Aufnahmen in Importer-Form.
   * @returns {Promise<{erkannt:boolean, format?:string, raws?:object[], kontext?:object, grund?:string}>}
   */
  async function lesen(name, daten) {
    const u8 = daten instanceof Uint8Array ? daten : new Uint8Array(daten);
    const n = String(name || '').toLowerCase();
    try {
      if (n.endsWith('.pdf')) return { erkannt: false, grund: PDF_GRUND };
      if (n.endsWith('.carlon')) {
        let j; try { j = JSON.parse(text(await inflateRaw(u8))); } catch (e) { j = JSON.parse(text(u8)); }
        if (!j || j.format !== 'carlon-equine-uebergabe') return { erkannt: false, grund: 'Keine CARLON-Übergabe' };
        if (!j.pferd || !j.pferd.id || !Array.isArray(j.sitzungen)) return { erkannt: false, grund: 'CARLON-Übergabe unvollständig (Pferd oder Sitzungen fehlen)' };
        const p = j.pferd || {};
        /* Rundlauf 2/4 (04.12.2026): das Paket bleibt verlustfrei erhalten – je Sitzung die App-Felder, die die Visite noch
           nicht selbst auswertet (Stufen, Rohsiegel, Herzfrequenz-Proben, Notizen, Anhänge), je Pferd Einrichtung, Protokoll,
           Ereignisse und Pferdedaten. Additiv: bestehende Auswertung unverändert, die .carlon kann daraus wieder entstehen. */
        const paket = { format: j.format, version: j.version, erstellt: j.erstellt || null, einrichtung: j.einrichtung || null,
                        protokoll: j.protokoll || null, ereignisse: j.ereignisse || {}, pferd: j.pferd || null };
        const raws = (j.sitzungen || []).filter(s => Array.isArray(s.rrIntervalsMs) && s.rrIntervalsMs.length)
          .map(s => { const r = aufnahme(s.rrIntervalsMs, { pferdId: p.id || s.subjectId, name: p.name || s.subjectNameAtTime,
            art: p.species, rasse: p.breed, id: s.id, start: s.startedAt, ende: s.endedAt, intent: s.intent,
            quelle: 'CARLON Equine · Übergabe', datei: name });
            /* die ganze Sitzung wörtlich außer der Schlagfolge (die liegt bitgleich in rec.rr) – so entsteht sie beim Schreiben wieder */
            const c = Object.assign({}, s); delete c.rrIntervalsMs;
            r.carlon = c; r.carlonPaket = paket; return r; });
        return { erkannt: raws.length > 0, format: 'carlon', raws,
                 kontext: { einrichtung: (j.einrichtung || {}).name || null, protokoll: (j.protokoll || {}).title || null,
                            ereignisse: j.ereignisse || {} },
                 grund: raws.length ? null : 'Übergabe ohne Herzschläge' };
      }
      if (n.endsWith('.zip')) {
        const e = await zipEintraege(u8);
        if (!e) return { erkannt: false, grund: 'Zip-Datei nicht lesbar' };
        const rrName = Object.keys(e).find(k => /_rr_kubios\.csv$/i.test(k));
        if (!rrName || !e[rrName]) return { erkannt: false, grund: 'Kein CARLON-Forschungspaket (keine RR-Datei darin)' };
        const rr = text(e[rrName]).split(/\r?\n/).map(z => num(z.trim())).filter(v => v != null && v > 0);
        let meta = {}; const mName = Object.keys(e).find(k => /_metadata\.json$/i.test(k));
        try { meta = mName ? JSON.parse(text(e[mName])) : {}; } catch (x) {}
        const id = String(meta.persistentId || '').replace(/^urn:carlon:session:/, '') || null;
        return { erkannt: true, format: 'forschungspaket',
                 raws: [aufnahme(rr, { id, name: 'Forschungspaket (anonymisiert)', quelle: 'CARLON Equine · Forschungspaket', datei: name })] };
      }
      /* RR-Textdatei (16.11.2026): eine Zahl je Zeile in ms – Kubios „RR interval text file“, wie Visite sie exportiert. */
      if (n.endsWith('.txt')) {
        const z = text(u8).split(/\r?\n/).map(s => s.trim()).filter(Boolean);
        const rr = z.map(num);
        if (z.length < 20 || rr.some(v => v == null || v < 150 || v > 6000)) return { erkannt: false };
        return { erkannt: true, format: 'rr-text', raws: [aufnahme(rr, { name: String(name).replace(/_rr_ms\.txt$|\.txt$/i, '').replace(/^CARLON_/, '').replace(/_/g, ' '), quelle: 'RR-Textdatei', datei: name })] };
      }
      if (n.endsWith('.csv')) {
        const c = carlonCSV(text(u8));
        if (!c) return { erkannt: false };   // kein CARLON-CSV ⇒ der Importer prüft auf Kontakte
        const k = c.kopf;
        return { erkannt: true, format: c.kennung === 'roh' ? 'roh-csv' : 'forschung-csv',
                 raws: [aufnahme(c.rr, { id: k.session_id, name: k.subject_name || k.subject_label, art: k.subject_species || k.species,
                   rasse: k.subject_breed, start: k.session_started_at || k.started_at, dauer: k.session_duration_sec || k.duration_sec,
                   quelle: 'CARLON Equine · CSV', datei: name })] };
      }
      if (n.endsWith('.json')) {
        const j = JSON.parse(text(u8));
        if (j && j.schema === 'carlon_equine_raw_v1' && Array.isArray(j.rr_intervals_ms)) {
          return { erkannt: true, format: 'roh-json',
                   raws: [aufnahme(j.rr_intervals_ms, { pferdId: j.subject_id, name: j.subject_label, art: j.species, rasse: j.breed,
                     id: j.session_id, start: j.started_at, dauer: j.duration_sec, quelle: 'CARLON Equine · Roh-RR', datei: name })] };
        }
        // 19.11.2026 (Export-Kreis Equine, Format-Vertrag): Forschungs-JSON („Teilen / Export → JSON“).
        // Kennung: exportHead.format (ab 2.0.0) oder schema.name (bis 1.14). Rohreihe in rrData[].rrMs;
        // ersetzte Schläge zusätzlich in rrCorrectedMs – gerechnet wird wie bei CSV/Roh-JSON aus der Rohreihe.
        const kennungFj = (j && j.exportHead && j.exportHead.format) || (j && j.schema && (j.schema.name || j.schema));
        if (j && Array.isArray(j.rrData) && j.rrData.length && /^carlon_equine/.test(String(kennungFj)) && j.session) {
          const rr = j.rrData.map(b => num(b.rrMs)).filter(v => v != null && v > 0);
          const su = j.subject || {}, se = j.session;
          return { erkannt: rr.length > 0, format: 'forschung-json',
                   schemaVersion: (j.exportHead && j.exportHead.schemaVersion) || null,
                   raws: [aufnahme(rr, { pferdId: su.id, name: su.nameAtTime || su.name, art: su.species, rasse: su.breed,
                     id: se.id, start: se.startedAt, dauer: se.durationSec, quelle: 'CARLON Equine · Forschungs-JSON', datei: name })] };
        }
      }
    } catch (e) { return { erkannt: false, grund: 'Datei nicht lesbar' }; }
    return { erkannt: false };
  }

  /* ── .carlon SCHREIBEN (Rundlauf 3/4, 04.12.2026) ─────────────────────────────────────────────────────────────
     Baut das EquineUebergabePaket der App (EquineUebergabe.swift) aus dem, was die Visite gespeichert hat: Paketfelder aus
     horse.carlonPaket, Sitzungen aus rec.carlon (wörtlich) + rec.rr (bitgleich). Einheiten, die in der Visite entstanden sind,
     bekommen die Felder einer App-Sitzung; Gerätestufen aus dem Stufenprotokoll (reha.log) als aquaStages.
     Rückgabe: Uint8Array (JSON, raw deflate) wie die App sie schreibt. */
  function zeitIso(v) { if (v == null) return null; const d = new Date(v); return isNaN(d) ? null : d.toISOString(); }
  function uuid() { return (root.crypto && root.crypto.randomUUID) ? root.crypto.randomUUID().toUpperCase() : 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, () => (Math.random() * 16 | 0).toString(16)).toUpperCase(); }
  /* Wie EquineSessionImporter.stufen(aus:) der App: startSec → tRelativeSec, device → geraeteart (unbekannt → sonstiges +
     Bezeichnung), alle übrigen Schlüssel heißen in Visite-Log und AquaStageMarker gleich (EquineRehaKatalog.felder + note). */
  const GERAETE = ['keines', 'laufband', 'aquatrainer', 'vibration', 'fuehranlage', 'solarium', 'solekammer', 'handfuehren',
                   'longe', 'reiten', 'wasser', 'anwendung', 'paddock', 'sonstiges'];
  function stufenAusLog(log) {
    return (log || []).filter(x => x && typeof x.startSec === 'number' && isFinite(x.startSec) && x.startSec >= 0).map(x => {
      const m = { id: uuid(), tRelativeSec: x.startSec };
      if (typeof x.device === 'string') { if (GERAETE.includes(x.device)) m.geraeteart = x.device; else { m.geraeteart = 'sonstiges'; m.bezeichnung = x.device; } }
      /* Visite schreibt „reverse“, die App heißt das Feld „rueckwaerts“ (Rundlauf 4/4: sonst verlor die App die Richtung) */
      const NAME = { reverse: 'rueckwaerts' };
      for (const k of Object.keys(x)) if (k !== 'startSec' && k !== 'device' && x[k] != null && !((NAME[k] || k) in m)) m[NAME[k] || k] = x[k];
      return m;
    }).sort((a, b) => a.tRelativeSec - b.tRelativeSec);
  }
  function sitzungAusRec(rec, pferd) {
    if (rec.carlon && typeof rec.carlon === 'object') return Object.assign({}, rec.carlon, { rrIntervalsMs: rec.rr.slice() });
    const startMs = Date.parse(rec.startedAt), dauer = rec.durationSec ?? rec.rr.reduce((a, b) => a + b, 0) / 1000;
    /* Absichten der App (EquineFoundation.SessionIntent); Visite-eigene Werte → „other“, Originalwert in den Notizen */
    const ABSICHT = ['rest', 'warmup', 'training', 'competition', 'recovery', 'veterinary', 'nightObservation', 'other'];
    const absicht = ABSICHT.includes(rec.intent) ? rec.intent : (rec.reha ? 'training' : 'other');
    const s = { id: uuid(), subjectId: pferd.id, subjectNameAtTime: pferd.name, intent: absicht,
      startedAt: zeitIso(rec.startedAt), endedAt: isNaN(startMs) ? null : new Date(startMs + dauer * 1000).toISOString(),
      rrIntervalsMs: rec.rr.slice(), hrSamples: rec.rr.map(r => Math.round(60000 / r)),
      notes: 'CARLON Equine Visite' + (rec.erfasstVon && rec.erfasstVon.name ? ' · ' + rec.erfasstVon.name : '')
        + (rec.intent && !ABSICHT.includes(rec.intent) ? ' · Zweck: ' + rec.intent : ''), attachments: [] };
    if (rec.reha && Array.isArray(rec.reha.log) && rec.reha.log.length) s.aquaStages = stufenAusLog(rec.reha.log);
    return s;
  }
  /* Pflichtfelder der App-Typen (Swift-Decoder, Rundlauf 4/4): EquineSubject {id, name, species, createdAt, updatedAt,
     disciplines, chronicConditions, currentMedications}, EquineRehaProtocol {id, subjectId, title, startedAt, createdAt,
     updatedAt, sessionIds}. Fehlen sie, lehnt die App die Datei ab (Probe 04.12.: keyNotFound 'disciplines'). */
  function paketBauen(horse, recs) {
    const P = horse.carlonPaket || {}, jetzt = new Date().toISOString();
    const pferd = P.pferd || { id: uuid(), name: horse.name || 'Pferd', species: 'horse', breed: horse.breed || undefined,
      createdAt: zeitIso(horse.createdAt) || jetzt, updatedAt: jetzt, disciplines: [], chronicConditions: [], currentMedications: [] };
    const sitzungen = recs.filter(r => Array.isArray(r.rr) && r.rr.length).map(r => sitzungAusRec(r, pferd));
    const protokoll = P.protokoll || { id: uuid(), subjectId: pferd.id, title: 'Reha · CARLON Equine Visite',
      startedAt: sitzungen.map(s => s.startedAt).filter(Boolean).sort()[0] || jetzt, createdAt: jetzt, updatedAt: jetzt,
      sessionIds: sitzungen.map(s => s.id) };
    return { format: 'carlon-equine-uebergabe', version: P.version || 1, erstellt: jetzt,
      einrichtung: P.einrichtung || { name: '', zusatz: '', kontakt: '', partner: '', geraete: [] },
      pferd, protokoll, sitzungen, ereignisse: P.ereignisse || {} };
  }
  async function schreiben(horse, recs) {
    const json = new TextEncoder().encode(JSON.stringify(paketBauen(horse, recs)));
    const st = new Blob([json]).stream().pipeThrough(new CompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(st).arrayBuffer());
  }

  const api = { lesen, schreiben, paketBauen, carlonCSV, zipEintraege, VERSION: '2026-12-04' };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.CarlonFormate = api;
})(typeof window !== 'undefined' ? window : globalThis);
