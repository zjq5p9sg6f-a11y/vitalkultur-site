# Empfangsbeleg gegen Rückdatierung · Schnittstelle (Entwurf 04.12.2026, kein Deploy)

Zweig `website/empfangsbeleg` (auf `website/herkunftssiegel`). Code `carlon-equine/app/beleg.js`, Probe `belege/beleg.test.mjs`.

## Zweck
Schließt die Grenze aus `siegel.js`: Eine gekündigte Praxis kann mit der letzten Lizenz weiter siegeln und die Exportzeit in deren Laufzeit zurückdatieren. Mit Beleg zeigt der Empfänger die Serverzeit des Lizenzdienstes statt „laut Absender“.

## Lizenzdienst (Teil Vertrieb)
- `POST /beleg` mit `{"h": "<b64u SHA-256 der Siegel-Signatur>", "lizenz": "<Laufzeit-Lizenz>"}`
- Zustandslos: Lizenz mit dem eigenen öffentlichen Schlüssel prüfen (`iss=carlon-clinic`, `typ=lic`, `pk` vorhanden). Ausstellen nur, solange `jetzt ≤ exp + 14 Tage` gilt (dieselbe Kulanz wie offline).
- Antwort `{"v":1,"h","pk","t","sig"}`, signiert ECDSA P-256 über `carlon-beleg-v1.<h>.<pk>.<t>`.
- Empfehlung: eigener Belegschlüssel statt des Lizenzschlüssels, öffentlicher Teil in Visite wie `LIC_PUB`. Ratenbegrenzung je `pk`.
- Datenschutz: Der Dienst sieht nur einen Hash der Signatur und die Lizenz. Er sieht keine Pferdedaten und nicht einmal den Inhalts-Hash. Es wird nichts gespeichert.

## Visite (Teil Website)
1. Nach `htmlVersiegeln`/`jsonVersiegeln`: `Beleg.anfrage(siegel)` an den Dienst schicken und die Antwort als `siegel.beleg` einsetzen.
2. Bei einem Export ohne Netz bleibt das Siegel ohne Beleg und lässt sich später nachholen. Die Belegzeit nennt dann den Zeitpunkt des Nachholens.
3. **Einbau in `siegel.js` nötig:** `FELDER` um `beleg` erweitern. Das Feld ist nicht Teil der Praxis-Signatur, weil es danach entsteht. Es ist über `h` an genau diese Signatur gebunden und wird mit `Beleg.pruefen` getrennt geprüft. Ohne diese Änderung gilt ein Siegel mit Beleg heute als „unlesbar“.
4. Prüfseite und Import zeigen bei `belegt`: „Exportdatum bestätigt am … (Lizenzdienst)“. Sonst zeigen sie wie bisher „laut Absender“, ergänzt um den Hinweis aus `Beleg.pruefen`.

## Probe (node --test belege/beleg.test.mjs): 7/7 grün
B1 Belegzeit statt Absenderzeit · **B2 nach Lizenzende verweigert** (Siegel allein: „geprueft“) · B3 Kulanz · B4 kopierter Beleg · B5 Abweichung > 24 h · B6 Fälschung und geänderte Zeit · B7 keine Pferdedaten in der Anfrage.
Kontrollprobe: Mit entfernter Ablaufprüfung wird B2 rot. Die 21 bestehenden Siegel-Tests bleiben grün (zusammen 28).
