// beleg.test.mjs — Empfangsbeleg gegen Rückdatierung (Entwurf 04.12.2026). node --test carlon-equine/app/belege/beleg.test.mjs
import { createRequire } from 'node:module';
import assert from 'node:assert';
import { test } from 'node:test';
const require = createRequire(import.meta.url);
const S = require('../siegel.js'), B = require('../beleg.js');
const A = { name: 'ECDSA', namedCurve: 'P-256' }, H = { name: 'ECDSA', hash: 'SHA-256' };
const b64u = b => Buffer.from(b).toString('base64url');
const TAG = 86400, now = Math.floor(Date.now() / 1000);
const iss = await crypto.subtle.generateKey(A, true, ['sign', 'verify']);
const LPUB = await crypto.subtle.exportKey('jwk', iss.publicKey); delete LPUB.d;
const bel = await crypto.subtle.generateKey(A, true, ['sign', 'verify']);
const BPUB = await crypto.subtle.exportKey('jwk', bel.publicKey); delete BPUB.d;

async function praxis(iat, exp) {
  const px = await crypto.subtle.generateKey(A, true, ['sign', 'verify']);
  const roh = new Uint8Array(await crypto.subtle.exportKey('raw', px.publicKey));
  const p = b64u(JSON.stringify({ iss: 'carlon-clinic', typ: 'lic', lic: 'Praxis Test', pk: await S.fingerabdruck(roh), iat, exp }));
  const sig = await crypto.subtle.sign(H, iss.privateKey, new TextEncoder().encode(p));
  return { signKey: px.privateKey, signPubRoh: roh, lizenz: `${p}.${b64u(sig)}` };
}
const dienst = (siegel, jetzt) => B.anfrage(siegel).then(a => B.ausstellen(a, { belegKey: bel.privateKey, lizenzPubJwk: LPUB, jetzt }));
const versiegeln = (o, zeit) => S.jsonVersiegeln({ pferd: 'x', rr: [1, 2, 3] }, { ...o, zeit });

test('B1 gültige Lizenz: Beleg mit Serverzeit, Prüfung zeigt Belegzeit', async () => {
  const o = await praxis(now - TAG, now + 13 * TAG), s = (await versiegeln(o, now)).carlonSiegel;
  const r = await dienst(s, now + 5); assert.ok(r.ok, r.grund);
  const p = await B.pruefen({ ...s, beleg: r.beleg }, await B.lizenzLesen(o.lizenz, LPUB), BPUB);
  assert.deepStrictEqual([p.belegt, p.zeit], [true, now + 5]); assert.ok(!p.hinweis);
});
test('B2 nach Lizenzende + Kulanz verweigert der Dienst den Beleg (Kernprobe Rückdatierung)', async () => {
  const exp = now - 30 * TAG, o = await praxis(exp - 14 * TAG, exp);
  const s = (await versiegeln(o, exp - TAG)).carlonSiegel;          // zurückdatiert in die alte Laufzeit
  const r = await dienst(s, now);
  assert.deepStrictEqual([r.ok, r.grund], [false, 'Lizenz abgelaufen']);
  const sp = await S.jsonPruefen(await versiegeln(o, exp - TAG), LPUB);
  assert.strictEqual(sp.stufe, 'geprueft');                          // Siegel allein glaubt dem Datum ...
  const p = await B.pruefen(s, await B.lizenzLesen(o.lizenz, LPUB), BPUB);
  assert.deepStrictEqual([p.belegt, p.hinweis], [false, 'Exportdatum laut Absender, ohne Beleg']); // ... der Beleg nicht
});
test('B3 innerhalb der Kulanz wird noch ausgestellt (gleiche Regel wie offline)', async () => {
  const exp = now - 10 * TAG, o = await praxis(exp - 14 * TAG, exp);
  assert.ok((await dienst((await versiegeln(o, now)).carlonSiegel, now)).ok);
});
test('B4 Beleg aus anderem Export kopiert gilt nicht', async () => {
  const o = await praxis(now - TAG, now + 13 * TAG);
  const s1 = (await versiegeln(o, now)).carlonSiegel, s2 = (await S.jsonVersiegeln({ anders: 1 }, { ...o, zeit: now })).carlonSiegel;
  const r = await dienst(s1, now);
  const p = await B.pruefen({ ...s2, beleg: r.beleg }, await B.lizenzLesen(o.lizenz, LPUB), BPUB);
  assert.deepStrictEqual([p.belegt, p.hinweis], [false, 'Beleg gehört nicht zu diesem Export']);
});
test('B5 Absenderzeit weit vor Beleg: Hinweis auf Abweichung', async () => {
  const o = await praxis(now - 10 * TAG, now + 4 * TAG), s = (await versiegeln(o, now - 5 * TAG)).carlonSiegel;
  const r = await dienst(s, now);
  const p = await B.pruefen({ ...s, beleg: r.beleg }, await B.lizenzLesen(o.lizenz, LPUB), BPUB);
  assert.deepStrictEqual([p.belegt, p.zeit, p.hinweis], [true, now, 'Exportdatum laut Absender weicht vom Beleg ab']);
});
test('B6 gefälschter Beleg (fremder Schlüssel) und veränderte Belegzeit gelten nicht', async () => {
  const o = await praxis(now - TAG, now + 13 * TAG), s = (await versiegeln(o, now)).carlonSiegel, l = await B.lizenzLesen(o.lizenz, LPUB);
  const fremd = await crypto.subtle.generateKey(A, true, ['sign', 'verify']);
  const r = await B.ausstellen(await B.anfrage(s), { belegKey: fremd.privateKey, lizenzPubJwk: LPUB, jetzt: now });
  assert.strictEqual((await B.pruefen({ ...s, beleg: r.beleg }, l, BPUB)).hinweis, 'Beleg-Signatur ungültig');
  const echt = (await dienst(s, now)).beleg;
  assert.strictEqual((await B.pruefen({ ...s, beleg: { ...echt, t: now - 20 * TAG } }, l, BPUB)).belegt, false);
});
test('B7 Dienst sieht keine Pferdedaten: Anfrage enthält nur h und lizenz', async () => {
  const o = await praxis(now - TAG, now + 13 * TAG), s = (await versiegeln(o, now)).carlonSiegel;
  const a = await B.anfrage(s);
  assert.deepStrictEqual(Object.keys(a).sort(), ['h', 'lizenz']);
  assert.notStrictEqual(a.h, s.h);   // nicht einmal der Inhalts-Hash
});
