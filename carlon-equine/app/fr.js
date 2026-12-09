/* FRANZÖSISCH für den Reha-Weg (04.12.2026, Jan: „dass Sascotec das seinen Kunden vorlegen kann“, Freigabe: erst FR für den
   Reha-Weg, bis zur Durchsicht durch Muttersprachler nur über ?lang=fr erreichbar).
   Weg: Deutsch bleibt Quelle. Der Code erzeugt im Modus fr deutschen Text (en() ist falsch), dieser Durchgang ersetzt danach
   Textknoten und die Attribute title/placeholder/aria-label über das Wörterbuch FR_WB (Schlüssel = deutscher Text, Leerraum
   vereinheitlicht) und die Muster FR_REGELN. Zahlen schreiben Deutsch und Französisch beide mit Dezimalkomma; nur der
   Tausenderpunkt wird zum schmalen Leerzeichen. Pflichtsätze (Sprache.RECHT) werden NICHT maschinell übersetzt: sie bleiben
   deutsch, bis eine fachkundige Übersetzung vorliegt (Liste FR_RECHT_OFFEN zeigt sie dem Prüfer). */
(function () {
  const FR = {
    an: false, _am: false, _obs: null,
    WB: {}, RECHT: {},
    REGELN: [],
    MON: { 'Jan.': 'janv.', 'Feb.': 'févr.', 'Mär.': 'mars', 'Apr.': 'avr.', 'Mai': 'mai', 'Jun.': 'juin', 'Jul.': 'juil.', 'Aug.': 'août', 'Sept.': 'sept.', 'Sep.': 'sept.', 'Okt.': 'oct.', 'Nov.': 'nov.', 'Dez.': 'déc.',
      'Januar': 'janvier', 'Februar': 'février', 'März': 'mars', 'April': 'avril', 'Juni': 'juin', 'Juli': 'juillet', 'August': 'août', 'September': 'septembre', 'Oktober': 'octobre', 'November': 'novembre', 'Dezember': 'décembre' },
    zahlen(x) {   /* 2.494 → 2 494 (nur echte Dreiergruppen); Monatsnamen; „Uhr“ */
      return x.replace(/\b(\d{1,3})((?:\.\d{3})+)(?![\d.,])/g, (m, a, b) => a + b.replace(/\./g, ' '))
        .replace(/(\d{1,2})\. (Jan\.|Feb\.|Mär\.|Apr\.|Mai|Jun\.|Jul\.|Aug\.|Sept\.|Sep\.|Okt\.|Nov\.|Dez\.|Januar|Februar|März|April|Juni|Juli|August|September|Oktober|November|Dezember)/g, (m, d, mo) => d + ' ' + (this.MON[mo] || mo))
        .replace(/(\d{1,2}:\d{2}) Uhr/g, '$1');
    },
    ueber(t) {
      const k = t.trim(); if (!k) return null;
      const k1 = k.replace(/\s+/g, ' ');
      if (typeof Sprache !== 'undefined' && Sprache.istRecht && Sprache.istRecht(k1)) { const r = this.RECHT[k1]; return r != null ? t.replace(k, r) : null; }   /* Pflichtsatz nur aus der eigens geprüften Liste */
      const w = this.WB[k1]; if (w != null) return t.replace(k, w);
      for (const [re, er] of this.REGELN) if (re.test(k1)) return t.replace(k, this.zahlen(k1.replace(re, er)));
      const z = this.zahlen(k1); if (z !== k1) return t.replace(k, z);
      return null;
    },
    durchgang() {
      if (!this.an) return; this._am = true;
      try {
        const lauf = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); let n;
        while ((n = lauf.nextNode())) {
          const el = n.parentElement; if (!el || el.closest('script,style,[data-nolang]')) continue;
          if (n.__frDe !== undefined && n.nodeValue === n.__fr) continue;
          const neu = this.ueber(n.nodeValue || '');
          if (neu != null && neu !== n.nodeValue) { n.__frDe = n.nodeValue; n.nodeValue = neu; n.__fr = neu; }
        }
        document.querySelectorAll('[title],[placeholder],[aria-label]').forEach(el => {
          for (const a of ['title', 'placeholder', 'aria-label']) {
            const v = el.getAttribute(a); if (!v || el['__fr_' + a] === v) continue;
            const neu = this.ueber(v); if (neu != null && neu !== v) { el.setAttribute(a, neu); el['__fr_' + a] = neu; }
          }
        });
      } finally { if (this._obs) this._obs.takeRecords(); this._am = false; }
    },
    start() {
      /* 09.12.2026: Wahl merken wie Englisch (carlon.cockpit.lang) – sonst wäre die installierte App ohne ?lang=fr wieder deutsch */
      let l = null; try { l = new URLSearchParams(location.search).get('lang') || localStorage.getItem('carlon.cockpit.lang'); } catch (_) { }
      if (l !== 'fr') { try { const p = new URLSearchParams(location.search).get('lang'); if (p && localStorage.getItem('carlon.cockpit.lang') === 'fr') localStorage.setItem('carlon.cockpit.lang', p); } catch (_) { } return; }
      try { localStorage.setItem('carlon.cockpit.lang', 'fr'); } catch (_) { }
      this.an = true;
      if (typeof Sprache !== 'undefined') Sprache.cur = 'fr';
      document.documentElement.lang = 'fr';
      /* 09.12.2026: CSS-Texte (::after) der Kasse – Englisch hat :lang(en)-Regeln, Französisch braucht eigene */
      { const st = document.createElement('style'); st.textContent = ':lang(fr) .kauf-spalte.gewaehlt>.tier-opt.feat:first-child h4::after{content:"Choisie"} :lang(fr) .kauf-spalte[data-stufe="praxis"],:lang(fr) .kauf-spalte[data-stufe="klinik"]{display:none}'; document.head.appendChild(st); }
      const los = () => { if (typeof FR_DATEN !== 'undefined') { Object.assign(this.WB, FR_DATEN.WB || {}); Object.assign(this.RECHT, FR_DATEN.RECHT || {}); this.REGELN.push(...(FR_DATEN.REGELN || [])); }
        this._obs = new MutationObserver(() => { if (!this._am) this.durchgang(); });
        this._obs.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['title', 'placeholder', 'aria-label'] });
        this.durchgang(); this.bereit = true; };
      /* Wörterbuch nur laden, wenn Französisch gewählt ist (rund 100 KB) */
      const sc = document.createElement('script'); sc.src = 'fr-daten.js?v=1'; sc.onload = los; sc.onerror = los; document.head.appendChild(sc);
    },
    /* Für den Prüfer: sichtbare Textknoten, die noch deutsch sind (Umlaut oder häufiges deutsches Wort) */
    rest() {
      const o = new Set(), w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); let n;
      const DE = /[äöüßÄÖÜ]|\b(und|der|die|das|nicht|mit|für|ist|Stufe|Pferd|Aufnahme|Gerät|Bericht|Einheit|Wasser|bitte|noch|nur|oder|eine?n?)\b/;
      while ((n = w.nextNode())) { const e = n.parentElement; if (!e || e.closest('script,style,[data-nolang]')) continue;
        const r = e.getBoundingClientRect(); if (!(r.width > 0 && r.height > 0) && !e.closest('#printArea')) continue;
        const k = (n.nodeValue || '').trim().replace(/\s+/g, ' '); if (k && DE.test(k) && !(Sprache.istRecht && Sprache.istRecht(k))) o.add(k); }
      return [...o];
    }
  };
  window.FR = FR;
})();
