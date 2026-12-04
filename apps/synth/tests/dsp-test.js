// node tests/dsp-test.js — checks the inverse-FFT synthesis against direct sums.
const D = require('../js/dsp.js');
require('../js/presets.js');
const P = globalThis.SynthPresets;
let fails = 0;
const ok = (c, m) => { if (!c) { fails++; console.log('FAIL', m); } else console.log('ok  ', m); };

// 1. FFT round trip
{ const N = 1024, re = new Float64Array(N), im = new Float64Array(N);
  for (let i = 0; i < N; i++) re[i] = Math.sin(i * 0.37) + 0.3 * Math.cos(i * 1.1);
  const orig = re.slice(); D.fft(re, im, false); D.fft(re, im, true);
  let e = 0; for (let i = 0; i < N; i++) e = Math.max(e, Math.abs(re[i] / N - orig[i]));
  ok(e < 1e-10, 'FFT round trip error ' + e.toExponential(2)); }

// 2. every source: iFFT cycle equals the direct sum of sines
for (const s of D.SOURCES) {
  const patch = D.defaultPatch(); patch.source = s.param ? { id: s.id, [s.param.key]: 0.3 } : { id: s.id };
  const f0 = D.hz(60), N = 512, sr = 48000;
  const info = D.noteInfo(patch, f0, 1, sr), dbs = D.partialDbs(patch, info, 0);
  const cyc = D.synthCycle(info, dbs, N);
  let e = 0, peak = 0;
  for (let k = 0; k < N; k++) {
    let v = 0;
    for (let n = 1; n <= Math.min(info.H, N / 2 - 1); n++) if (dbs[n] > -120) v += Math.pow(10, dbs[n] / 20) * Math.sin(2 * Math.PI * n * k / N + info.src.phase[n]);
    e = Math.max(e, Math.abs(v - cyc[k])); peak = Math.max(peak, Math.abs(v));
  }
  ok(e < 1e-5, `${s.id}: iFFT matches direct sum (err ${e.toExponential(1)}, peak ${peak.toFixed(2)})`);
}

// 3. keytrack: at k=1 a harmonic gets the same gain on any note; at k=0 a fixed Hz gets the same gain
{ const p = D.defaultPatch(); p.keyframes[0].points = [[0, 0], [2, -20], [5, -60]];
  p.keytrack = 1; const a = D.noteInfo(p, D.hz(48), 1, 48000), b = D.noteInfo(p, D.hz(72), 1, 48000);
  ok(Math.abs(a.kdb[0][3] - b.kdb[0][3]) < 1e-9, 'keytrack 100%: harmonic 3 same gain on C3 and C5');
  p.keytrack = 0; const c = D.noteInfo(p, D.hz(48), 1, 48000), d = D.noteInfo(p, D.hz(60), 1, 48000);
  ok(Math.abs(c.kdb[0][4] - d.kdb[0][2]) < 1e-9, 'keytrack 0%: 4th harmonic of C3 = 2nd of C4 (same Hz)'); }

// 4. band limit
{ const fr = D.buildFrames(D.defaultPatch(), D.hz(96), 1, 48000); ok(fr.H * D.hz(96) < 0.45 * 48000, 'C7: no harmonic above 0.45·sr (H=' + fr.H + ')'); }

// 5. presets: frames build, finite, time-varying count
for (const p of P.all()) {
  const s = D.sanitize(JSON.parse(JSON.stringify(p)));
  const t0 = Date.now(); const fr = D.buildFrames(s, D.hz(36), 0.8, 48000); const ms = Date.now() - t0;
  let fin = true, pk = 0; for (const v of fr.table) { if (!Number.isFinite(v)) fin = false; pk = Math.max(pk, Math.abs(v)); }
  ok(fin && fr.F >= 1, `${p.id}: F=${fr.F} N=${fr.N} peak=${pk.toFixed(2)} ${ms}ms (C2)`);
}
console.log(fails ? fails + ' FAILED' : 'all passed'); process.exit(fails ? 1 : 0);
