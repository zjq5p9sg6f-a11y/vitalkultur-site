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
      w.teile.push(d.slice(1)); w.n += d.length - 1; w.letzt = Date.now(); clearTimeout(w.gnade);
      if (w.fortschritt) try { w.fortschritt(w.n); } catch (_) { }
      /* Rat A1213-140251 (Astra A12): Ende nur per Gnadenfrist ist nicht eindeutig abgegrenzt. Ruhepflicht ab dem letzten Rahmen,
         damit ein verspäteter Rahmen nie der nächsten Operation zugeordnet wird. B02: ein leerer Rahmen erneuert die Frist nicht. */
      if (st === 1) w.gnade = setTimeout(() => { if (this._w !== w) return; this._ruhe = w.letzt; this._fertig(0); }, this.gnadeMs);
      if (d.length > 1) { clearTimeout(w.frist); w.frist = setTimeout(() => this._abbruch(new Fehler(-2, 'Zeitüberschreitung'), w), w.fristMs); }
    }
    _fertig(code) {
      const w = this._w; if (!w) return; this._w = null; clearTimeout(w.gnade); clearTimeout(w.frist); clearTimeout(w.hart);
      /* Rat A1213-145821 (Astra A03, Opus B1): ein Fehlercode nach empfangenen Bytes verwirft sie nicht, sie gehen als f.teil mit */
      if (code) { const f = new Fehler(code, FEHLERTEXT[code]); if (w.n) { const roh = new Uint8Array(w.n); let o = 0; for (const t of w.teile) { roh.set(t, o); o += t.length; } f.teil = { roh, luecken: (w.luecken || 0) + 1 }; } return w.nein(f); }
      const out = new Uint8Array(w.n); let o = 0; for (const t of w.teile) { out.set(t, o); o += t.length; } out.luecken = w.luecken || 0; w.ja(out);
    }
    /** 13.12.2026 Rat A1213-133722 (A2, A13): Abbruch nur für die GENANNTE Operation w (sonst träfe eine alte Frist oder ein spät
        scheiterndes Schreiben die nächste Operation). Bereits empfangene Bytes gehen als f.teil mit, damit nichts verloren ist. */
    _abbruch(f, nur) {
      const w = this._w; if (!w || (nur && nur !== w)) return; this._w = null; clearTimeout(w.gnade); clearTimeout(w.frist); clearTimeout(w.hart); this._ruhe = Date.now();
      if (w.n && f && !f.teil) { const roh = new Uint8Array(w.n); let o = 0; for (const t of w.teile) { roh.set(t, o); o += t.length; } f.teil = { roh, luecken: (w.luecken || 0) + 1 }; }
      w.nein(f);
    }
    /** 13.12.2026 (Rat A1213-132627 A4/A5, A1213-133722 A3): Nach einem Abbruch kann der H10 weiter senden. Vor dem nächsten Befehl
        warten, bis 1,5 s lang kein verspäteter Rahmen kam. Strömt es nach 8 s noch, wird NICHT gesendet: Fehler -6, die Ruhepflicht bleibt. */
    async _still() {
      const t0 = Date.now(), seit = () => Date.now() - Math.max(this._ruhe || 0, this._spaet || 0);
      while (seit() < 1500) { if (Date.now() - t0 >= 8000) throw new Fehler(-6, 'Gurt sendet noch, bitte Gurt kurz ablegen und erneut versuchen'); await new Promise(r => setTimeout(r, 250)); }
      this._ruhe = 0;
    }
    /** Seriell: eine Operation nach der anderen (wie die Task-Kette im App-Client). sig = { ab, w }: wer aufgibt, setzt sig.ab;
        eine aufgegebene Operation sendet nie mehr (auch nicht, wenn sie noch in der Kette oder in der Ruhephase wartet). */
    _senden(nutz, fristMs, fortschritt, sig, hartMs) {
      const lauf = async () => {
        const halt = () => { if (this._zu) throw new Fehler(-1, 'Verbindung getrennt'); if (sig && sig.ab) throw sig.ab; };
        halt(); if (this._ruhe || (this._spaet && Date.now() - this._spaet < 1500)) await this._still(); halt();
        return new Promise((ja, nein) => {
        const w = this._w = { ja, nein, teile: [], n: 0, seq: null, luecken: 0, fortschritt, fristMs: fristMs || 15000, gnade: null }; if (sig) sig.w = w;
        w.frist = setTimeout(() => this._abbruch(new Fehler(-2, 'Zeitüberschreitung'), w), w.fristMs);
        /* Rat A1213-151250 (Astra A05): absolute Obergrenze je Operation (4 × Stillstandsfrist, höchstens 20 min); Bytes gehen als f.teil mit */
        w.hart = setTimeout(() => this._abbruch(new Fehler(-2, 'Zeitüberschreitung (Obergrenze)'), w), this.hartMs || hartMs || Math.min(1200000, 4 * w.fristMs));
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
    /* Rat A1213-152617 (Fable B1): bei unbekannter Größe kein Zeitdeckel aus der Größe ableiten, nur die absolute Obergrenze von 20 min */
    async datei(pfad, groesse, fortschritt, sig) { const bekannt = Number.isSafeInteger(groesse) && groesse > 0; return this._senden(anfrage(0, pfad), Math.min(300000, 15000 + ((groesse || 0) / 3000) * 1000), fortschritt, sig, bekannt ? 0 : 1200000); }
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
    /** Alle Aufnahmen auf dem Gurt (Ordner mit SAMPLES*). Rein lesend: nichts wird hier gelöscht.
        Rat A1213-152617 (Astra A01): die frühere Sonderlöschung von PROBE ist entfallen (unser Code legt PROBE nicht mehr an);
        PROBE mit SAMPLES läuft wie jede fremde Aufnahme durch Lesen, Sichern, Vermerk. */
    async aufnahmen() {
      const out = [];
      for (const e of await this.liste('/')) {
        if (!e.ordner) continue; const ordner = '/' + e.name;
        /* Rat A1213-151250 (A1 aller drei Modelle): ein Ordner, dessen Liste scheitert, ist NICHT leer → Eintrag „unklar“ (belegt, nie gelesen, nie gelöscht).
           Ein lesbarer Ordner ohne SAMPLES-Datei belegt den Platz nicht (Research-App, hardware-bewiesen: frei, sobald SAMPLES.BPB weg ist). */
        /* Rat A1213-152617 (Fable B4): Kopplung fehlt (106), Verbindung weg (-1, -6) oder Abbruch (-12) gehen hoch, damit der Aufrufer koppelt bzw. abbricht */
        let inhalt = []; try { inhalt = await this.liste(ordner); } catch (x) { if (x && [106, -1, -6, -12].includes(x.code)) throw x; out.push({ ordner, pfad: null, groesse: null, unklar: true }); continue; }
        for (const f of inhalt) if (/SAMPLES/i.test(f.name)) out.push({ ordner, pfad: ordner + f.name, groesse: f.groesse });
      }
      return out;
    }
    /** Eine Aufnahme laden und lesen. 09.12.2026: vollständig nur bei bytes == Größe aus der Liste und lückenloser Rahmenfolge;
        die Rohbytes gehen mit, damit Unlesbares/Unvollständiges als Rohfund gesichert werden kann statt still verloren.
        13.12.2026 Rat A1213-133722 A12: Größe unbekannt (keine sichere Ganzzahl) → groesse null, vollstaendig null (nicht „leer“). */
    async ernte(a, fortschritt, sig) { const roh = await this.datei(a.pfad, a.groesse, fortschritt, sig); return this._auswerten(a, roh, roh.luecken || 0); }
    _auswerten(a, roh, luecken) {
      let inhalt; try { inhalt = bpb(roh); } catch (_) { inhalt = { rr: [], hf: [], kennung: null, verworfen: 0, unlesbar: true }; } /* Rat A1213-155231 (Fable A1): Parserfehler sichtbar */
      const groesse = Number.isSafeInteger(a.groesse) && a.groesse >= 0 ? a.groesse : null;
      /* Rat A1213-151250 (Fable A2): 0 Byte sind nie „bestätigt vollständig“ */
      const vollstaendig = luecken ? false : groesse == null || roh.length === 0 ? null : roh.length === groesse;
      return Object.assign({ ordner: a.ordner, pfad: a.pfad, bytes: roh.length, groesse, luecken, vollstaendig, roh: Uint8Array.from(roh) }, inhalt);
    }
    /** Betreiber-Regel (Jan 09.12.: „retten versuchen, sonst löschen und starten“), Rat A1213-132627, A1213-133722 und A1213-140251:
        Gelesen wird bis zur Grenze bisMs (genau, einmal je Start in platzFrei festgelegt, nie neu geöffnet). Nur eine Lesung mit
        BESTÄTIGTER Vollständigkeit (vollstaendig === true) beendet sofort; unvollständige oder unbekannte Lesungen mit Bytes heißen
        Teillesung, höchstens 3, die beste bleibt (mehr RR, dann mehr Bytes). 0-Byte-Lesungen zählen nie, die Pause wächst (250 ms … 2 s).
        Über die Grenze hinaus läuft nur eine LAUFENDE Lesung weiter, deren Bytes wirklich wachsen (Stillstand > 3 s beendet sie).
        -5: Grenze erreicht ohne Lesung. -10: vor der Grenze ohne Daten beendet (nie ein Löschgrund).
        Andere Fehler (103, 106, -6 …) gehen hoch und tragen die beste Teillesung als f.besteLesung mit. */
    /* Rat A1213-153700 (A1 aller drei Modelle): start = schon empfangene Lesung (Probelesung im Größe-0-Zweig); sie zählt als erste Teillesung
       und geht nie verloren (Rückgabe bzw. f.besteLesung) */
    /* Rat A1213-195945 (Astra A01): eine aus einem früheren Lauf übernommene Lesung (startZaehlt false) ist beste bekannte Lesung,
       verbraucht aber keinen der drei Leseversuche dieses Laufs */
    async ernteBis(bisMs, a, fortschritt, start, startZaehlt = true) {
      const grenze = bisMs; let best = start && start.bytes > 0 ? start : null, fehler = null, teile = best && startZaehlt ? 1 : 0;
      const besser = e => e && e.bytes > 0 && (!best || (e.rr || []).length > (best.rr || []).length || ((e.rr || []).length === (best.rr || []).length && e.bytes > best.bytes));
      const merke = e => { if (!e || !(e.bytes > 0)) return; teile++; if (besser(e)) best = e; };
      for (let n = 0; n === 0 || teile < 3; n++) {
        if (n) { await new Promise(r => setTimeout(r, Math.min(2000, 250 * n))); if (Date.now() >= grenze) break; }
        const sig = { ab: null, w: null }; let hoch = 0, letzt = null, t; fehler = null;
        const fs = x => { if (x > hoch) { hoch = x; letzt = Date.now(); } if (fortschritt) try { fortschritt(x); } catch (_) { } };
        /* Rat A1213-145821 (Astra A05): Verlängerung höchstens nachMaxMs (5 min) und nie über die gemeldete Größe + 4 KB hinaus */
        const frei = () => Date.now() < grenze || (hoch > 0 && letzt != null && !!sig.w && this._w === sig.w && Date.now() - letzt < 3000
          && Date.now() < grenze + (this.nachMaxMs || 300000) && !(Number.isSafeInteger(a.groesse) && hoch > a.groesse + 4096));
        const halt = new Promise((_, nein) => { t = setInterval(() => { if (!frei()) { const f = new Fehler(-5, 'Rettungsfrist abgelaufen'); sig.ab = f; if (sig.w) this._abbruch(f, sig.w); nein(f); } }, 250); });
        halt.catch(() => { });
        try { const e = await Promise.race([this.ernte(a, fs, sig), halt]); if (e.vollstaendig === true) return e; merke(e); }
        catch (f) { if (f && f.teil) merke(this._auswerten(a, f.teil.roh, f.teil.luecken));
          if (!(f && (f.code === -2 || f.code === -5))) { if (f && best) f.besteLesung = best; throw f; } fehler = f; }
        finally { clearInterval(t); if (!sig.ab) sig.ab = new Fehler(-5, 'aufgegeben'); }
        if (fehler && fehler.code === -5) break;
      }
      if (best) return best;
      if (Date.now() < grenze) { const f = new Fehler(-10, 'Alte Gurtaufnahme liefert keine Daten, bleibt im Gurt'); f.ursache = fehler; throw f; }
      const f = new Fehler(-5, 'Rettungsfrist abgelaufen'); f.ursache = fehler; throw f;
    }
    /** Eigene Aufnahme (Rat A1213-140251 Astra A10): ohne Frist lesen; nicht bestätigt vollständig → zweiter Versuch; Fehler behalten
        den besten Teil (auch f.teil). Ergebnis { e, fehler }: e ist die bestätigt vollständige oder die beste Teillesung. */
    async ernteEigen(a, fs) {
      let best = null, fehler = null;
      /* Rat A1213-151250 (Astra A06): eine 0-Byte-Lesung ist keine Lesung (sonst verdeckt sie „nichts gelesen“ vor 106) */
      const nimm = e => { if (!e || !(e.bytes > 0)) return; if (e.vollstaendig === true) { best = e; return; } if (best && best.vollstaendig === true) return; if (!best || e.bytes > best.bytes) best = e; };
      for (let n = 0; n < 2 && !(best && best.vollstaendig === true); n++) {
        try { nimm(await this.ernte(a, fs)); } catch (f) { fehler = f; if (f && f.teil) nimm(this._auswerten(a, f.teil.roh, f.teil.luecken)); if (f && (f.code === -1 || f.code === 106)) break; }
      }
      return { e: best, fehler };
    }
    /** Betreiber-Regel für Stationsmonitor UND Reha-Visite (ein Kern, Jan 09.12.2026), nach Rat A1213-132627, -133722 und -140251.
        Der H10 hat EINEN Aufnahmeplatz.
        - Läuft eine Aufnahme, wird sie gestoppt; läuft sie danach (auch 0,5 s später) weiter: -8, nichts gelesen, nichts gelöscht.
        - EIGENE Aufnahme (o.eigen(a)): ernteEigen; gelöscht nur bei vollstaendig === true UND bitgleich gesichert. Sonst Rohsicherung
          des besten Teils (o.sichernRoh), Fehler -7, bleibt.
        - Fremde Aufnahme: ernteBis(o.ende) → sichern(e) → löschen. Nicht bestätigt vollständig: Teilverlust dauerhaft vermerken, sonst bleibt.
          Frist ohne Lesung (-5) oder fremder Gurtschlüssel (106, nur nach bestätigter Kopplung o.gekoppelt): beste Teillesung zuerst
          sichern, dann löschen nur nach dauerhaftem Vermerk. Alles andere geht hoch, ohne zu löschen (eine Teillesung wird vorher gesichert).
        - o.ende und o.erg leben im opt-Objekt: dieselbe Grenze und dieselbe Bilanz über die Wiederholung nach der Kopplung,
          auch wenn platzFrei nach einer Löschung wirft (der Aufrufer liest o.erg).
        - o.weg(): Aufrufer hat aufgegeben → Fehler -12, kein weiterer Gerätebefehl. o.verworfen(a): vom Nutzer verworfen → löschen.
        - Sicherung und Vermerk je 20 s; Ablauf zählt als „nicht gesichert“. Ohne sichern-Funktion wird nichts gelöscht. */
    async platzFrei(sichern, opt) {
      if (typeof sichern !== 'function') throw new Fehler(-4, 'Keine Sicherung verfügbar, Gurt bleibt unverändert');
      const o = opt || {}; if (!o.ende) o.ende = Date.now() + Math.max(8000, o.fristMs || 30000);
      const erg = o.erg || (o.erg = { alt: 0, gerettet: 0, teilweise: 0, verloren: 0, behalten: 0, geloescht: [], grund: null }), ende = o.ende;
      const ja = async (fn, ...x) => { let t; try { return (await Promise.race([Promise.resolve().then(() => fn(...x)), new Promise(r => { t = setTimeout(() => r(false), o.dbMs || 20000); })])) === true; } catch (_) { return false; } finally { clearTimeout(t); } };
      const vermerken = (a, f) => typeof o.vermerken === 'function' ? ja(o.vermerken, a, f) : false;
      const halt = () => { if (typeof o.weg === 'function' && o.weg()) throw new Fehler(-12, 'abgebrochen'); };
      const hinweis = x => { if (typeof o.hinweis === 'function') try { o.hinweis(x); } catch (_) { } };
      /* Rat A1213-162156 (B, alle drei): nach dem Löschen gilt eine gemerkte Probelesung des Ordners nicht mehr */
      const weg = async a => { halt(); await this.loeschen(a.ordner); erg.geloescht.push(a.ordner); if (o.probeTeil) delete o.probeTeil[a.ordner]; if (typeof o.nachLoeschen === 'function') await ja(o.nachLoeschen, a); };
      /* Rat A1213-155231 (Fable A1): eine vollständige Lesung, die nur als Rohdaten sicherbar ist (unlesbar oder weniger als o.minRR RR),
         ist nie „gerettet“: Rohsicherung, dauerhafter Vermerk grund 'roh', dann löschen und erg.roh zählen. Eigene unlesbare Aufnahmen bleiben (-7). */
      const nurRoh = e => !!e && (e.unlesbar === true || (e.rr || []).length < (o.minRR || 0));
      const rohF = e => Object.assign(new Fehler(-16, 'Alte Gurtaufnahme nur als Rohdaten gesichert'), { grund: 'roh', bytes: e.bytes, groesse: e.groesse });
      /* Rat A1213-162156 (A, alle drei): die bessere Lesung zählt (mehr RR, bei Gleichstand mehr Bytes), nie nur die jüngste */
      const besser = (x, y) => !!x && x.bytes > 0 && (!y || (x.rr || []).length > (y.rr || []).length || ((x.rr || []).length === (y.rr || []).length && x.bytes > y.bytes));
      const teil = (e, code) => { const t = new Fehler(-9, 'Alte Gurtaufnahme nur teilweise gerettet'); return Object.assign(t, { teil: true, grund: 'teil', bytes: e.bytes, groesse: e.groesse, ursprung: code || null }); };
      halt(); if ((await this.status()).laeuft) { hinweis('stopp'); halt(); await this.stopp(); halt();
        if ((await this.status()).laeuft) { await new Promise(r => setTimeout(r, 500)); halt(); if ((await this.status()).laeuft) throw new Fehler(-8, 'Aufnahme im Gurt lässt sich nicht stoppen, Gurt unverändert'); } }
      halt(); const alt = await this.aufnahmen(); erg.alt = alt.length;
      for (let a of alt) {
        halt();
        /* Rat A1213-145821 (Opus A2, Astra A01): scheitert das Löschen einer verworfenen Aufnahme, ist der Platz belegt → behalten, kein Start */
        if (typeof o.verworfen === 'function' && o.verworfen(a)) { try { await weg(a); if (typeof o.nachVerworfen === 'function') o.nachVerworfen(a); } catch (x) { if (x && x.code === -12) throw x; erg.behalten++; } continue; }
        if (a.unklar) { erg.behalten++; continue; }
        let eigen = false; if (typeof o.eigen === 'function') { try { eigen = !!o.eigen(a); } catch (_) { eigen = true; } }
        /* Rat A1213-152617 (Fable A1, Opus A1): Größe 0 gilt nur bei FREMDEN Aufnahmen als leer, und nur nach zweiter Liste, fehlerfreier
           0-Byte-Lesung und dauerhaftem Vermerk. Eigene Aufnahmen mit Größe 0 gehen den Eigen-Weg (nie gelöscht ohne vollständige Sicherung).
           Liefert die Lesung doch Bytes, gilt die Größe als unbekannt und der normale Rettungsweg läuft. */
        let vor = null, probeJetzt = false;
        if (a.groesse === 0 && !eigen) {
          /* Rat A1213-153700 (Fable B2): Kopplung fehlt, Verbindung weg oder Abbruch gehen hoch wie in aufnahmen() */
          const hoch = x => x && [106, -1, -6, -12].includes(x.code);
          let n2; try { await new Promise(r => setTimeout(r, o.leerMs != null ? o.leerMs : 1000)); halt(); n2 = (await this.liste(a.ordner)).find(x => /SAMPLES/i.test(x.name)); }
          catch (x) { if (hoch(x)) throw x; erg.behalten++; continue; }
          if (!n2) continue;
          if (n2.groesse === 0) {
            /* Rat A1213-155231 (Astra A01): wirft die Probelesung nach empfangenen Bytes, gehen diese Bytes als Teillesung (lückenhaft) weiter */
            /* Rat A1213-161029 (Astra A01): Bytes einer Probelesung, die mit 106/-1/-6/-12 hochgeht, bleiben in o.probeTeil (lebt über die
               Wiederholung nach der Kopplung) und gelten dann als Teillesung, auch wenn die neue Probe 0 Byte liefert. Nie „leer“. */
            const pt = o.probeTeil || (o.probeTeil = {}); let r = null;
            try { r = await this.ernte(Object.assign({}, a, { groesse: null })); } catch (x) {
              const t = x && x.teil && x.teil.roh && x.teil.roh.length > 0 ? this._auswerten(Object.assign({}, a, { groesse: null }), x.teil.roh, Math.max(1, x.teil.luecken || 0)) : null;
              /* Rat A1213-163249 (Astra A01): Ablage nach besser(), nie nur nach Bytes */
              if (besser(t, pt[a.ordner])) pt[a.ordner] = t;
              if (hoch(x)) throw x; r = t; } halt();
            probeJetzt = !!(r && r.bytes > 0);
            /* Rat A1213-164241 (Fable B1): auch eine fehlerfreie Probelesung mit Bytes wird abgelegt (geht ernteBis danach hoch, nie „leer“) */
            if (besser(r, pt[a.ordner])) pt[a.ordner] = r;
            if (besser(pt[a.ordner], r)) r = pt[a.ordner];
            if (r && r.bytes > 0) { vor = r; a = Object.assign({}, a, { groesse: null }); }
            /* Rat A1213-161029 (Astra A02): „leer“ nur bei lückenloser 0-Byte-Lesung */
            else if (r && !r.luecken && await vermerken(a, Object.assign(new Fehler(-15, 'Leere Gurtaufnahme entfernt'), { grund: 'leer', bytes: 0 }))) { await weg(a); erg.leer = (erg.leer || 0) + 1; continue; }
            else { erg.behalten++; continue; }
          } else a = Object.assign({}, a, { groesse: n2.groesse });
        }
        hinweis('sichern'); const fs = o.fortschritt && (n => { try { o.fortschritt(a, n); } catch (_) { } });
        if (eigen) {
          const { e, fehler } = await this.ernteEigen(a, fs); halt();
          /* Rat A1213-145821 (Opus B2): fremder Gurtschlüssel, nichts gelesen, noch nicht gekoppelt → 106 hoch, damit der Aufrufer koppelt */
          if (!e && fehler && fehler.code === 106 && o.gekoppelt !== true) throw fehler;
          if (e && e.vollstaendig === true && e.unlesbar !== true && await ja(sichern, e)) {
            if (!nurRoh(e)) { await weg(a); erg.gerettet++; continue; }
            if (await vermerken(a, rohF(e))) { await weg(a); erg.roh = (erg.roh || 0) + 1; continue; } }
          const roh = !!e && await ja(o.sichernRoh || sichern, e);
          const f = new Fehler(-7, 'Eigene Aufnahme nicht vollständig gesichert, bleibt im Gurt'); f.gesichert = roh; f.ursache = fehler; f.bytes = e ? e.bytes : 0; throw f;
        }
        /* Rat A1213-145821 (A1 aller drei Modelle): Stopp, Liste, Ruhephase und der Kopplungsdialog dürfen die Lesezeit nicht aufzehren.
           Jede fremde Aufnahme bekommt ab ihrer ersten Lesung mindestens 8 s, auch in der Wiederholung nach der Kopplung. */
        /* Rat A1213-162156 (A, alle drei): die gemerkte Probelesung gilt für JEDE fremde Aufnahme als Vorlesung, auch wenn die
           Wiederholung eine Größe > 0 meldet oder die neue Probe weniger liefert */
        if (o.probeTeil && besser(o.probeTeil[a.ordner], vor)) { vor = o.probeTeil[a.ordner]; if (a.groesse === 0) a = Object.assign({}, a, { groesse: null }); }
        const bis = Math.max(ende, Date.now() + 8000);
        let e = null, f = null; try { e = await this.ernteBis(bis, a, fs, vor, probeJetzt); } catch (x) { f = x; } halt();
        if (e) {
          if (!(await ja(sichern, e))) { erg.behalten++; continue; }
          if (e.vollstaendig !== true) { if (!(await vermerken(a, teil(e)))) { erg.behalten++; continue; } await weg(a); erg.teilweise++; erg.grund = 'teil'; continue; }
          if (nurRoh(e)) { if (!(await vermerken(a, rohF(e)))) { erg.behalten++; continue; } await weg(a); erg.roh = (erg.roh || 0) + 1; continue; }
          await weg(a); erg.gerettet++; continue;
        }
        const b = f && f.besteLesung, gesichert = !!b && await ja(sichern, b);
        /* Rat A1213-164241 (Fable B1): geht der Fehler hoch, bleibt die beste Lesung in o.probeTeil für die Wiederholung */
        if (!(f && (f.code === -5 || (f.code === 106 && o.gekoppelt === true)))) { if (f) f.teilGesichert = gesichert; { const pt = o.probeTeil || (o.probeTeil = {}), k = b || vor; if (besser(k, pt[a.ordner])) pt[a.ordner] = k; } throw f; }
        if (b) { if (!gesichert || !(await vermerken(a, teil(b, f.code)))) { erg.behalten++; continue; } await weg(a); erg.teilweise++; erg.grund = 'teil'; continue; }
        f.grund = f.code === -5 ? 'frist' : 'fremd';
        if (!(await vermerken(a, f))) throw f;
        await weg(a); erg.verloren++; erg.grund = f.grund;
      }
      /* Rat A1213-145821 (Opus A2, Astra A10): Start nur auf nachweislich freiem Platz. Was danach noch im Gurt liegt, zählt als behalten. */
      { halt(); const rest = await this.aufnahmen(); erg.rest = rest.length; if (rest.length > erg.behalten) erg.behalten = rest.length; }
      return erg;
    }
  }

  /** Kennung ≤ 32 Zeichen: CV-<Startzeit base36>-<Pferd-Kurzzeichen>. Aus ihr lässt sich ein Fund zuordnen. */
  function kennung(startMs, pferdId) { let h = 0; for (const c of String(pferdId)) h = (h * 31 + c.charCodeAt(0)) >>> 0; return 'CV-' + Math.floor(startMs).toString(36) + '-' + h.toString(36).slice(0, 6); }
  function kennungLesen(k) { const m = /^CV-([0-9a-z]+)-([0-9a-z]+)$/.exec(k || ''); return m ? { startMs: parseInt(m[1], 36), pferd: m[2] } : null; }

  const API = { UUID, GRENZE, VERSION, Client, Fehler, kennung, kennungLesen, _intern: { varint, liesVarint, felder, anfrage, query, startParameter, liste, status, bpb, ohneLaenge } };
  if (typeof module !== 'undefined' && module.exports) module.exports = API; else global.H10Speicher = API;
})(typeof window !== 'undefined' ? window : globalThis);
