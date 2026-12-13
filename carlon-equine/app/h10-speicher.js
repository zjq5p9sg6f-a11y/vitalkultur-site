/* ═══════════════════════════════════════════════════════════════════════════
   h10-speicher.js — Polar-H10-Gurtspeicher (PSFTP, Dienst 0xFEEE) im Browser
   ───────────────────────────────────────────────────────────────────────────
   1:1 nach dem kanonischen App-Client CarlonCore/Sources/CarlonSensor/PolarH10PSFTP.swift
   (hardware-verifiziert gegen H10 Firmware 5.0.0) und der Mac-Gegenprobe
   gurt-attrappe/quelle/psftp-probe.swift. Nichts erfunden, nur übersetzt:
     · Luftpaket RFC76: Kopf = (seq & 0x0F) << 4 | status << 1; status 2 = Zwischen-, 1 = letzter
       Rahmen, 0 = Ende/Fehler (Bytes 1..2 = Fehlercode LE). Große Dateien kommen in mehreren
       Fenstern, jedes endet mit status 1 → 2 s Gnadenfrist, dann fertig.
     · Anfrage = [Länge LE, Bit 15 = 0][PbPFtpOperation]  (GET = 0, REMOVE = 3)
     · Query   = [qid LE, Bit 15 = 1][Parameter]  (14 Start, 15 Stopp, 16 Status)
     · Start-Parameter: sample_type 16 (RR), recording_interval { seconds = 1 }, Kennung
     · SAMPLES.BPB: Feld 28 (Polar-Schema) oder 2 = PbExerciseRRIntervals { 1: RR in ms },
       Feld 1 = Meta (4 = Kennung). Grenzen wie der Kanon: nur < 200 oder > 12 000 ms ist absurd
       (nie 3000 — sonst verschwindet jeder AV-Block 2. Grades samt Zeit).
     · Fehler 106 = nicht gekoppelt → einmal die verschlüsselte MTU-Charakteristik lesen, das
       Betriebssystem koppelt; Fehler 103 = Datei fehlt.
     · Der H10 hat EINEN Aufnahmeplatz: alte Aufnahmen blockieren den Start. Darum zuerst ernten,
       sichern, gegenlesen — und erst dann löschen (Gurtspeicher = Funkloch-Netz, nie verlieren).
   RAHMEN: reines ES2020, keine Abhängigkeiten. Im Browser als <script>, in Node per require().
   ═══════════════════════════════════════════════════════════════════════════ */
(function (global) {
  'use strict';
  const UUID = {
    dienst: '0000feee-0000-1000-8000-00805f9b34fb',
    mtu: 'fb005c51-02e7-f387-1cad-8acd2d8df0c8',
    h2d: 'fb005c53-02e7-f387-1cad-8acd2d8df0c8',
  };
  const GRENZE = { untenMs: 200, obenMs: 12000 };
  const RR_TYP = 16;          // PbSampleType SAMPLE_TYPE_RR_INTERVAL
  const RAHMEN_NUTZ = 19;     // Rückfall: 20-Byte-Pakete, Folgepakete mit next-Bit (RFC76 Bit 0)
  /* EIN Paket wie PolarH10PSFTP.swift (maximumWriteValueLength .withResponse = 512 unter CoreBluetooth; Chrome am Mac nutzt
     denselben Stapel). Am echten H10 (18CE9C3D, 20.11.2026) lehnte der Gurt das zweite 20-Byte-Paket ohne next-Bit ab und trennte. */
  const RAHMEN_GROSS = 500;
  const VERSION = 'h10-speicher 1.1 (Port PolarH10PSFTP.swift + h10StartVersuch, Sync-Sitzung, ein Paket, 2026-11-20)';

  /* ── Protobuf, minimal ─────────────────────────────────────────────────── */
  function varint(v) { const o = []; v = Number(v); do { let b = v % 128; v = Math.floor(v / 128); if (v) b |= 0x80; o.push(b); } while (v); return o; }
  function liesVarint(d, i) { let v = 0, f = 1; while (i < d.length) { const b = d[i++]; v += (b & 0x7f) * f; if (!(b & 0x80)) return [v, i]; f *= 128; } return null; }
  /** [[feldnummer, drahttyp, wert]] — Tag als Varint (Feld 28 hat zwei Tag-Bytes 0xE2 0x01) */
  function felder(d) {
    const out = []; let i = 0;
    while (i < d.length) {
      const t = liesVarint(d, i); if (!t) break; i = t[1]; const nr = Math.floor(t[0] / 8), typ = t[0] & 7;
      if (typ === 0) { const v = liesVarint(d, i); if (!v) break; out.push([nr, 0, v[0]]); i = v[1]; }
      else if (typ === 2) { const n = liesVarint(d, i); if (!n) break; i = n[1]; if (i + n[0] > d.length) break; out.push([nr, 2, d.slice(i, i + n[0])]); i += n[0]; }
      else if (typ === 5) i += 4; else if (typ === 1) i += 8; else break;
    }
    return out;
  }
  const text = b => { try { return new TextDecoder().decode(b); } catch (_) { return String.fromCharCode.apply(null, b); } };
  const bytes = s => Array.from(new TextEncoder().encode(s));

  /* ── Anfragen ──────────────────────────────────────────────────────────── */
  function anfrage(befehl, pfad) { const p = bytes(pfad), proto = [0x08, befehl, 0x12, ...varint(p.length), ...p]; return [proto.length & 0xff, (proto.length >> 8) & 0x7f, ...proto]; }
  function query(qid, params) { return [qid & 0xff, ((qid >> 8) & 0x7f) | 0x80, ...(params || [])]; }
  function startParameter(kennung) { const k = bytes(kennung); return [0x08, ...varint(RR_TYP), 0x12, 0x02, 0x18, 0x01, 0x1a, ...varint(k.length), ...k]; }
  /** [Länge LE][Inhalt] abstreifen, wenn die Länge passt (wie stripPSFTPLengthPrefix) */
  function ohneLaenge(d) { if (d.length < 2) return d; const n = d[0] | ((d[1] & 0x7f) << 8); return (n === d.length - 2 || n === d.length) ? d.slice(2) : d; }

  /* ── Antworten lesen ───────────────────────────────────────────────────── */
  function liste(d) {
    return felder(ohneLaenge(d)).filter(f => f[0] === 1 && f[1] === 2).map(f => {
      const e = felder(f[2]), n = e.find(x => x[0] === 1 && x[1] === 2), g = e.find(x => x[0] === 2 && x[1] === 0);
      const name = n ? text(n[2]) : '?'; return { name, groesse: g ? g[2] : 0, ordner: name.endsWith('/') };
    });
  }
  function status(d) { const f = felder(ohneLaenge(d)); const on = f.find(x => x[0] === 1 && x[1] === 0), k = f.find(x => x[0] === 2 && x[1] === 2); return { laeuft: !!(on && on[2]), kennung: k ? text(k[2]) : null }; }
  function rrAusVerschachtelt(n) { const rr = []; for (const [nr, typ, v] of felder(n)) { if (nr !== 1) continue; if (typ === 2) { let i = 0; while (i < v.length) { const x = liesVarint(v, i); if (!x) break; rr.push(x[0]); i = x[1]; } } else if (typ === 0) rr.push(v); } return rr; }
  /** SAMPLES.BPB → { rr, hf, kennung, verworfen } (Kanon parseSamplesBPB) */
  function bpb(roh) {
    // ABWEICHUNG vom Kanon (bewusst, 20.11.2026): Feld 2 gilt NUR dann als RR-Quelle, wenn Feld 28 fehlt.
    // Feld 2 trägt beim H10 die Puls-Sekundenwerte als gepackte Varints. Der Kanon erkennt sie an „alle Bytes
    // 30–220“ – ein ruhendes Pferd liegt aber bei 25–29 bpm, dann würden Pulswerte als RR gelesen.
    const d = ohneLaenge(roh); let rr = [], hf = [], kennung = null, verworfen = 0; const feld2 = [];
    const gut = x => isFinite(x) && x >= GRENZE.untenMs && x <= GRENZE.obenMs; let hat28 = false;
    for (const [nr, typ, v] of felder(d)) {
      if (typ !== 2) continue;
      if (nr === 28) { hat28 = true; const r = rrAusVerschachtelt(v); const g = r.filter(gut); verworfen += r.length - g.length; rr = rr.concat(g); }
      else if (nr === 2) feld2.push(v);
      else if (nr === 1) { const m = felder(v).find(x => x[0] === 4 && x[1] === 2); if (m) kennung = text(m[2]); }
    }
    for (const v of feld2) {
      if (hat28 || (v.length >= 5 && v.every(b => b >= 20 && b <= 220))) { let i = 0; while (i < v.length) { const x = liesVarint(v, i); if (!x) break; hf.push(x[0]); i = x[1]; } }
      else { const r = rrAusVerschachtelt(v); const g = r.filter(gut); verworfen += r.length - g.length; rr = rr.concat(g); }
    }
    return { rr, hf, kennung, verworfen };
  }

  class Fehler extends Error { constructor(code, text) { super(text || ('PSFTP-Fehler ' + code)); this.code = code; } }
  const FEHLERTEXT = { 103: 'Datei im Gurt nicht vorhanden', 106: 'Gurt ist nicht gekoppelt' };

  /* ── Client über eine Web-Bluetooth-Verbindung ─────────────────────────── */
  class Client {
    constructor(server, opt) { this.server = server; this.gross = !(opt && opt.gross === false); this.gnadeMs = (opt && opt.gnadeMs) || 2000; this._kette = Promise.resolve(); this._w = null; this.protokoll = (opt && opt.protokoll) || (() => {}); }
    async init() {
      const svc = await this.server.getPrimaryService(UUID.dienst);
      this.mtu = await svc.getCharacteristic(UUID.mtu);
      try { this.h2d = await svc.getCharacteristic(UUID.h2d); } catch (_) { this.h2d = null; }
      this._ein = e => { const v = e.target.value; this._empfang(new Uint8Array(v.buffer, v.byteOffset, v.byteLength)); };
      this.mtu.addEventListener('characteristicvaluechanged', this._ein);
      await this.mtu.startNotifications();
      return this;
    }
    trennen() { this._zu = true; try { this.mtu && this.mtu.removeEventListener('characteristicvaluechanged', this._ein); } catch (_) { } this._abbruch(new Fehler(-1, 'Verbindung getrennt')); }
    _empfang(d) {
      const w = this._w; if (!w || !d.length) { if (d.length) this._spaet = Date.now(); return; } // nichts erwartet → verspätete Rahmen verwerfen (Zeit merken für die Ruhephase)
      const st = (d[0] & 0x06) >> 1;
      if (st === 0) return this._fertig(d.length >= 3 ? d[1] | (d[2] << 8) : 0);
      /* 09.12.2026 (Equine-Befund 2): Rahmenfolge mitzählen. Kopf seq 0..15; nach einem Fensterende (status 1) zählt die Folge neu,
         weil am echten H10 nicht gemessen ist, ob sie weiterläuft. Eine Lücke markiert die Datei als unvollständig. */
      const seq = (d[0] >> 4) & 0x0F; if (w.seq != null && seq !== ((w.seq + 1) & 0x0F)) w.luecken++; w.seq = st === 1 ? null : seq;
      w.teile.push(d.slice(1)); w.n += d.length - 1; clearTimeout(w.gnade);
      if (w.fortschritt) try { w.fortschritt(w.n); } catch (_) { }
      if (st === 1) w.gnade = setTimeout(() => this._fertig(0), this.gnadeMs);
      clearTimeout(w.frist); w.frist = setTimeout(() => this._abbruch(new Fehler(-2, 'Zeitüberschreitung'), w), w.fristMs);
    }
    _fertig(code) {
      const w = this._w; if (!w) return; this._w = null; clearTimeout(w.gnade); clearTimeout(w.frist);
      if (code) return w.nein(new Fehler(code, FEHLERTEXT[code]));
      const out = new Uint8Array(w.n); let o = 0; for (const t of w.teile) { out.set(t, o); o += t.length; } out.luecken = w.luecken || 0; w.ja(out);
    }
    /** 13.12.2026 Rat A1213-133722 (A2, A13): Abbruch nur für die GENANNTE Operation w (sonst träfe eine alte Frist oder ein spät
        scheiterndes Schreiben die nächste Operation). Bereits empfangene Bytes gehen als f.teil mit, damit nichts verloren ist. */
    _abbruch(f, nur) {
      const w = this._w; if (!w || (nur && nur !== w)) return; this._w = null; clearTimeout(w.gnade); clearTimeout(w.frist); this._ruhe = Date.now();
      if (w.n && f && !f.teil) { const roh = new Uint8Array(w.n); let o = 0; for (const t of w.teile) { roh.set(t, o); o += t.length; } f.teil = { roh, luecken: (w.luecken || 0) + 1 }; }
      w.nein(f);
    }
    /** 13.12.2026 (Rat A1213-132627 A4/A5, A1213-133722 A3): Nach einem Abbruch kann der H10 weiter senden. Vor dem nächsten Befehl
        warten, bis 1,5 s lang kein verspäteter Rahmen kam. Strömt es nach 8 s noch, wird NICHT gesendet: Fehler -6, die Ruhepflicht bleibt. */
    async _still() {
      const t0 = Date.now(), seit = () => Date.now() - Math.max(this._ruhe, this._spaet || 0);
      while (seit() < 1500) { if (Date.now() - t0 >= 8000) throw new Fehler(-6, 'Gurt sendet noch, bitte Gurt kurz ablegen und erneut versuchen'); await new Promise(r => setTimeout(r, 250)); }
      this._ruhe = 0;
    }
    /** Seriell: eine Operation nach der anderen (wie die Task-Kette im App-Client). sig = { ab, w }: wer aufgibt, setzt sig.ab;
        eine aufgegebene Operation sendet nie mehr (auch nicht, wenn sie noch in der Kette oder in der Ruhephase wartet). */
    _senden(nutz, fristMs, fortschritt, sig) {
      const lauf = async () => {
        const halt = () => { if (this._zu) throw new Fehler(-1, 'Verbindung getrennt'); if (sig && sig.ab) throw sig.ab; };
        halt(); if (this._ruhe) await this._still(); halt();
        return new Promise((ja, nein) => {
        const w = this._w = { ja, nein, teile: [], n: 0, seq: null, luecken: 0, fortschritt, fristMs: fristMs || 15000, gnade: null }; if (sig) sig.w = w;
        w.frist = setTimeout(() => this._abbruch(new Fehler(-2, 'Zeitüberschreitung'), w), w.fristMs);
        (async () => {
          if (this.gross && nutz.length <= RAHMEN_GROSS) {
            try { await this.mtu.writeValueWithResponse(new Uint8Array([0x02, ...nutz])); this.protokoll('ein Paket', nutz.length); return; }
            catch (e) { if (this._w !== w || !(this.server && this.server.connected) || nutz.length <= RAHMEN_NUTZ) throw e; this.gross = false; this.protokoll('Rückfall auf 20-Byte-Pakete', String(e && e.message)); }
          }
          let off = 0, seq = 0;
          do { if (this._w !== w) return; const ende = Math.min(off + RAHMEN_NUTZ, nutz.length), st = ende === nutz.length ? 1 : 2;
            await this.mtu.writeValueWithResponse(new Uint8Array([((seq & 0x0f) << 4) | (st << 1) | (seq > 0 ? 1 : 0), ...nutz.slice(off, ende)]));
            off = ende; seq++; } while (off < nutz.length);
        })().catch(e => this._abbruch(e instanceof Fehler ? e : new Fehler(-3, String(e && e.message || e)), w));
      }); };
      const p = this._kette.then(lauf, lauf); this._kette = p.catch(() => {}); return p;
    }
    async status() { return status(await this._senden(query(16))); }
    /** Mitteilung Host→Gerät über H2D (ohne Antwort), wie sendNotification in PolarH10PSFTP.swift */
    async mitteilung(id, nutz) { if (!this.h2d) return; const d = new Uint8Array([0x02, id, ...(nutz || [])]);
      await (this.h2d.writeValueWithoutResponse ? this.h2d.writeValueWithoutResponse(d) : this.h2d.writeValue(d)); await new Promise(r => setTimeout(r, 150)); }
    /** Sync-Sitzung (Polar SyncImplementationGuideline): Query 13 + Mitteilung 8 INITIALIZE_SESSION + 0 START_SYNC.
        Ohne sie verweigert der H10 den Aufnahmebefehl (Research-App, hardware-bewiesen 14.08.2026). */
    async sitzungAuf() { await this._senden(query(13)); await this.mitteilung(8); await this.mitteilung(0); }
    async sitzungZu() { try { await this.mitteilung(1, [0x08, 0x01]); await this.mitteilung(9); } catch (_) { } }
    /** Start genau wie h10StartVersuch (ResearchSensorService.swift): STOP auch ohne laufende Aufnahme, Sitzung schließen,
        für den Start eine NEUE Sitzung, darin noch einmal STOP, dann Query 14, Sitzung schließen. */
    async start(kennung) {
      try { await this.sitzungAuf(); } catch (_) { } try { await this.stopp(); } catch (_) { } await this.sitzungZu();
      try { await this.sitzungAuf(); } catch (_) { } try { await this.stopp(); } catch (_) { }
      try { await this._senden(query(14, startParameter(kennung))); } finally { await this.sitzungZu(); }
    }
    async stopp() { await this._senden(query(15)); }
    async liste(pfad) { return liste(await this._senden(anfrage(0, pfad || '/'))); }
    /** Frist wie der App-Client: 15 s + 1 s je 3 KB, höchstens 300 s */
    async datei(pfad, groesse, fortschritt, sig) { return this._senden(anfrage(0, pfad), Math.min(300000, 15000 + ((groesse || 0) / 3000) * 1000), fortschritt, sig); }
    /** Ordner: erst die Dateien, dann den Ordner (Research-App: der Platz wird frei, wenn SAMPLES.BPB weg ist; ein nicht
        leerer Ordner antwortet mit 103). Ein Fehler beim Ordner selbst zählt nicht, die Dateien müssen weg sein. */
    async loeschen(pfad) {
      if (!pfad.endsWith('/')) return void await this._senden(anfrage(3, pfad));
      let inhalt = []; try { inhalt = await this.liste(pfad); } catch (e) { if (e && e.code === 103) return; throw e; }
      for (const f of inhalt) await this._senden(anfrage(3, pfad + f.name));
      try { await this._senden(anfrage(3, pfad)); } catch (_) { }
    }
    /** Kopplung anstoßen: Lesen der verschlüsselten Charakteristik lässt das System koppeln */
    async koppeln() { try { await this.mtu.readValue(); } catch (_) { } await new Promise(r => setTimeout(r, 800)); }
    /** Alle Aufnahmen auf dem Gurt (Ordner mit SAMPLES*), eigener Kopplungs-Rest PROBE wird entfernt */
    async aufnahmen() {
      const out = [];
      for (const e of await this.liste('/')) {
        if (!e.ordner) continue; const ordner = '/' + e.name;
        if (e.name.replace(/\//g, '') === 'PROBE') { try { await this.loeschen(ordner + 'SAMPLES.BPB'); } catch (_) { } try { await this.loeschen(ordner); } catch (_) { } continue; }
        let inhalt = []; try { inhalt = await this.liste(ordner); } catch (_) { continue; }
        for (const f of inhalt) if (/SAMPLES/i.test(f.name)) out.push({ ordner, pfad: ordner + f.name, groesse: f.groesse });
      }
      return out;
    }
    /** Eine Aufnahme laden und lesen. 09.12.2026: vollständig nur bei bytes == Größe aus der Liste und lückenloser Rahmenfolge;
        die Rohbytes gehen mit, damit Unlesbares/Unvollständiges als Rohfund gesichert werden kann statt still verloren.
        13.12.2026 Rat A1213-133722 A12: Größe unbekannt (keine sichere Ganzzahl) → groesse null, vollstaendig null (nicht „leer“). */
    async ernte(a, fortschritt, sig) { const roh = await this.datei(a.pfad, a.groesse, fortschritt, sig); return this._auswerten(a, roh, roh.luecken || 0); }
    _auswerten(a, roh, luecken) {
      let inhalt; try { inhalt = bpb(roh); } catch (_) { inhalt = { rr: [], hf: [], kennung: null, verworfen: 0 }; }
      const groesse = Number.isSafeInteger(a.groesse) && a.groesse >= 0 ? a.groesse : null;
      const vollstaendig = luecken ? false : groesse == null ? null : roh.length === groesse;
      return Object.assign({ ordner: a.ordner, pfad: a.pfad, bytes: roh.length, groesse, luecken, vollstaendig, roh: Uint8Array.from(roh) }, inhalt);
    }
    /** Betreiber-Regel (Jan 09.12.: „retten versuchen, sonst löschen und starten“), Rat A1213-132627 und A1213-133722 (A4, A5, A12, A13):
        Gelesen wird bis zur Frist (mindestens 8 s). Zeitüberschreitungen werden innerhalb der Frist neu gelesen, unvollständige Lesungen
        höchstens 3-mal (ein fester Rahmenverlust kehrt wieder); die beste Teillesung (mehr RR, dann mehr Bytes; 0 Byte zählt nie) bleibt. Über die Frist hinaus läuft nur eine LAUFENDE
        Lesung weiter, solange ihre Bytes wirklich wachsen (Stillstand > 3 s beendet sie). -5 heißt: Frist wirklich abgelaufen, ohne Lesung.
        Andere Fehler (103, 106, -6 …) gehen unverändert hoch. */
    async ernteBis(bisMs, a, fortschritt) {
      const grenze = Math.max(bisMs, Date.now() + 8000); let best = null, fehler = null, teile = 0;
      const besser = e => e && e.bytes > 0 && (!best || (e.rr || []).length > (best.rr || []).length || ((e.rr || []).length === (best.rr || []).length && e.bytes > best.bytes));
      for (let n = 0; n === 0 || (Date.now() < grenze && teile < 3); n++) {
        if (n) await new Promise(r => setTimeout(r, 250));
        const sig = { ab: null, w: null }; let hoch = 0, letzt = Date.now(), t;
        const fs = x => { if (x > hoch) { hoch = x; letzt = Date.now(); } if (fortschritt) try { fortschritt(x); } catch (_) { } };
        const frei = () => Date.now() < grenze || (this._w === sig.w && sig.w && Date.now() - letzt < 3000);
        const halt = new Promise((_, nein) => { t = setInterval(() => { if (!frei()) { const f = new Fehler(-5, 'Rettungsfrist abgelaufen'); sig.ab = f; if (sig.w) this._abbruch(f, sig.w); nein(f); } }, 250); });
        halt.catch(() => { });
        try { const e = await Promise.race([this.ernte(a, fs, sig), halt]); if (e.vollstaendig !== false) return e; teile++; if (besser(e)) best = e; }
        catch (f) { fehler = f; if (!(f && (f.code === -2 || f.code === -5))) throw f;
          if (f.teil) { const e = this._auswerten(a, f.teil.roh, f.teil.luecken); if (besser(e)) best = e; } }
        finally { clearInterval(t); if (!sig.ab) sig.ab = new Fehler(-5, 'aufgegeben'); }
        if (fehler && fehler.code === -5) break;
      }
      if (best) return best;
      const f = new Fehler(-5, 'Rettungsfrist abgelaufen'); f.ursache = fehler; throw f;
    }
    /** Betreiber-Regel für den Stationsmonitor (Jan 09.12.2026), nach Rat A1213-132627 und A1213-133722. Der H10 hat EINEN Aufnahmeplatz.
        - Läuft eine Aufnahme, wird sie gestoppt; scheitert das oder läuft sie danach weiter, geht der Fehler hoch (nichts gelesen, nichts gelöscht).
        - EIGENE Aufnahme (o.eigen(a)): ohne Frist lesen; nur vollständig gesichert wird gelöscht. Unvollständig: Rohsicherung, bleibt, Fehler -7.
        - Fremde Aufnahme: ernteBis → sichern(e) (true nur bitgleich gegengelesen) → löschen. Teillesung: zusätzlich Teilverlust dauerhaft
          vermerken, sonst bleibt sie. Frist ohne Lesung (-5) oder fremder Gurtschlüssel (106, nur nach bestätigter Kopplung o.gekoppelt):
          löschen nur nach dauerhaftem Vermerk vermerken(a, f) === true. Alles andere geht hoch, ohne zu löschen.
        - Sicherung und Vermerk haben je 20 s; Ablauf zählt als „nicht gesichert“ (behalten). Ohne sichern-Funktion wird nichts gelöscht. */
    async platzFrei(sichern, opt) {
      if (typeof sichern !== 'function') throw new Fehler(-4, 'Keine Sicherung verfügbar, Gurt bleibt unverändert');
      const o = opt || {}, ende = Date.now() + (o.fristMs || 30000), erg = { alt: 0, gerettet: 0, teilweise: 0, verloren: 0, behalten: 0, geloescht: [] };
      const ja = async (fn, ...x) => { let t; try { return (await Promise.race([Promise.resolve().then(() => fn(...x)), new Promise(r => { t = setTimeout(() => r(false), o.dbMs || 20000); })])) === true; } catch (_) { return false; } finally { clearTimeout(t); } };
      const vermerken = (a, f) => typeof o.vermerken === 'function' ? ja(o.vermerken, a, f) : false;
      if ((await this.status()).laeuft) { await this.stopp(); if ((await this.status()).laeuft) throw new Fehler(-8, 'Aufnahme im Gurt lässt sich nicht stoppen, Gurt unverändert'); }
      const alt = await this.aufnahmen(); erg.alt = alt.length;
      for (const a of alt) {
        const fs = o.fortschritt && (n => { try { o.fortschritt(a, n); } catch (_) { } });
        let eigen = false; if (typeof o.eigen === 'function') { try { eigen = !!o.eigen(a); } catch (_) { eigen = true; } }
        if (eigen) {
          const e = await this.ernte(a, fs);
          const gut = await ja(sichern, e);
          if (e.vollstaendig === false || !gut) { const f = new Fehler(-7, 'Eigene Aufnahme nicht vollständig gesichert, bleibt im Gurt'); f.gesichert = gut; throw f; }
          await this.loeschen(a.ordner); erg.geloescht.push(a.ordner); erg.gerettet++; continue;
        }
        let e = null, f = null; try { e = await this.ernteBis(ende, a, fs); } catch (x) { f = x; }
        if (e) {
          if (!(await ja(sichern, e))) { erg.behalten++; continue; }
          if (e.vollstaendig === false) { const t = new Fehler(-9, 'Alte Gurtaufnahme nur teilweise gerettet'); Object.assign(t, { teil: true, bytes: e.bytes, groesse: e.groesse });
            if (!(await vermerken(a, t))) { erg.behalten++; continue; }
            await this.loeschen(a.ordner); erg.geloescht.push(a.ordner); erg.teilweise++; continue; }
          await this.loeschen(a.ordner); erg.geloescht.push(a.ordner); erg.gerettet++; continue;
        }
        if (!(f && (f.code === -5 || (f.code === 106 && o.gekoppelt === true)))) throw f;
        if (!(await vermerken(a, f))) throw f;
        await this.loeschen(a.ordner); erg.geloescht.push(a.ordner); erg.verloren++;
      }
      return erg;
    }
  }

  /** Kennung ≤ 32 Zeichen: CV-<Startzeit base36>-<Pferd-Kurzzeichen>. Aus ihr lässt sich ein Fund zuordnen. */
  function kennung(startMs, pferdId) { let h = 0; for (const c of String(pferdId)) h = (h * 31 + c.charCodeAt(0)) >>> 0; return 'CV-' + Math.floor(startMs).toString(36) + '-' + h.toString(36).slice(0, 6); }
  function kennungLesen(k) { const m = /^CV-([0-9a-z]+)-([0-9a-z]+)$/.exec(k || ''); return m ? { startMs: parseInt(m[1], 36), pferd: m[2] } : null; }

  const API = { UUID, GRENZE, VERSION, Client, Fehler, kennung, kennungLesen, _intern: { varint, liesVarint, felder, anfrage, query, startParameter, liste, status, bpb, ohneLaenge } };
  if (typeof module !== 'undefined' && module.exports) module.exports = API; else global.H10Speicher = API;
})(typeof window !== 'undefined' ? window : globalThis);
