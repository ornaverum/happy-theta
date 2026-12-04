/* Theta Synth — DSP core. No audio API here, so it also runs in Node (tests).
 *
 * The model (source × envelope):
 *   - A SOURCE gives each harmonic n an amplitude and phase. It is defined by
 *     harmonic number, so it is the same shape for every note (a sawtooth is
 *     1/n whatever the pitch).
 *   - The ENVELOPE is a curve of gain (dB) against x, where x is measured in
 *     octaves. For the reference note (C4) x = log2(n): x=0 is the
 *     fundamental, x=1 harmonic 2, x=3 harmonic 8, and so on.
 *   - KEYTRACK k says how the envelope moves with the note:
 *       x(n, f0) = log2(n) + (1 − k)·log2(f0 / C4)
 *     k = 1: the envelope slides with the note (it is a function of harmonic
 *            number, like a brighter/darker tone that sounds the same on
 *            every key);
 *     k = 0: the envelope is fixed in hertz (like a vowel formant or a violin
 *            body resonance), so different notes sample it at different places.
 *   - KEYFRAMES make the envelope a function of time too: each keyframe is a
 *     curve at time t, and the gain at any time is interpolated in dB between
 *     the keyframes around it. The last keyframe is held while the key is down.
 *   - VELOCITY lowers the level and tilts the top down for soft notes.
 *
 * Synthesis: for each note we build a sequence of single-cycle wavetables, one
 * per time frame, by an inverse FFT of that frame's harmonic spectrum. Only
 * harmonics below ~0.45·sampleRate are included, so nothing aliases.
 */
(function (root) {
	'use strict';

	const FREF = 261.6255653005986; // C4
	const MAX_H = 512;
	const DB_MIN = -80; // envelope floor (= silent)
	const FRAME_DT = 0.02; // seconds between wavetable frames
	const MAX_F = 160;

	const hz = (m) => 440 * Math.pow(2, (m - 69) / 12);
	const NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
	const noteName = (m) => NAMES[((m % 12) + 12) % 12] + (Math.floor(m / 12) - 1);

	/* ---------------- sources ---------------- */
	const ORGAN = { 1: 1, 2: 0.8, 3: 0.65, 4: 0.5, 6: 0.35, 8: 0.3, 10: 0.12, 12: 0.1, 16: 0.08 };
	const SOURCES = [
		{ id: 'saw', name: 'Sawtooth', blurb: 'Every harmonic, falling as 1/n. Bright and buzzy.',
			amp: (n) => [1 / n, n % 2 ? 0 : Math.PI] },
		{ id: 'square', name: 'Square', blurb: 'Odd harmonics only, 1/n. Hollow, like a clarinet.',
			amp: (n) => (n % 2 ? [1 / n, 0] : null) },
		{ id: 'triangle', name: 'Triangle', blurb: 'Odd harmonics, falling fast as 1/n². Soft and flute-like.',
			amp: (n) => (n % 2 ? [1 / (n * n), n % 4 === 3 ? Math.PI : 0] : null) },
		{ id: 'pulse', name: 'Pulse', blurb: 'A narrow pulse. A width of 1/k removes every k-th harmonic.',
			param: { key: 'width', label: 'Pulse width', min: 0.02, max: 0.5, step: 0.01, def: 0.25 },
			amp: (n, p) => {
				const w = p && p.width != null ? p.width : 0.25;
				const s = Math.sin(Math.PI * n * w);
				if (Math.abs(s) < 1e-9) return null;
				return [Math.abs(s) / n, Math.PI / 2 - Math.PI * n * w + (s < 0 ? Math.PI : 0)];
			} },
		{ id: 'buzz', name: 'Buzz', blurb: 'Every harmonic at the same strength (a click train). The envelope you draw becomes the spectrum.',
			amp: () => [1, Math.PI / 2] },
		{ id: 'organ', name: 'Organ', blurb: 'A handful of chosen harmonics, like organ drawbars.',
			amp: (n) => (ORGAN[n] ? [ORGAN[n], 0] : null) },
		{ id: 'sine', name: 'Sine', blurb: 'Just the fundamental. A pure tone.',
			amp: (n) => (n === 1 ? [1, 0] : null) },
	];
	const SOURCE_BY_ID = Object.fromEntries(SOURCES.map((s) => [s.id, s]));

	const srcCache = new Map();
	/** Harmonic table for a source: amp[n], phase[n] (n = 1..MAX_H), amplitudes
	 *  already scaled so the first 64 harmonics have an RMS of 0.2. */
	function sourceTable(src) {
		const key = JSON.stringify(src);
		let t = srcCache.get(key);
		if (t) return t;
		const def = SOURCE_BY_ID[src.id] || SOURCE_BY_ID.saw;
		const amp = new Float64Array(MAX_H + 1), phase = new Float64Array(MAX_H + 1);
		for (let n = 1; n <= MAX_H; n++) {
			const r = def.amp(n, src);
			if (r) { amp[n] = r[0]; phase[n] = r[1]; }
		}
		let s = 0;
		for (let n = 1; n <= 64; n++) s += amp[n] * amp[n];
		const norm = s > 0 ? 0.2 / Math.sqrt(s / 2) : 1;
		const db = new Float64Array(MAX_H + 1);
		for (let n = 1; n <= MAX_H; n++) {
			amp[n] *= norm;
			db[n] = amp[n] > 0 ? 20 * Math.log10(amp[n]) : -Infinity;
		}
		t = { amp, phase, db };
		if (srcCache.size > 50) srcCache.clear();
		srcCache.set(key, t);
		return t;
	}

	/* ---------------- envelope ---------------- */
	function evalCurve(pts, x) {
		const n = pts.length;
		if (!n) return 0;
		if (x <= pts[0][0]) return pts[0][1];
		if (x >= pts[n - 1][0]) return pts[n - 1][1];
		let lo = 0, hi = n - 1;
		while (hi - lo > 1) { const m = (lo + hi) >> 1; if (pts[m][0] <= x) lo = m; else hi = m; }
		const x0 = pts[lo][0], y0 = pts[lo][1], x1 = pts[hi][0], y1 = pts[hi][1];
		return x1 === x0 ? y1 : y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
	}

	/** Which keyframes surround time t: [i, j, fraction]. */
	function kfSpan(kfs, t) {
		const L = kfs.length - 1;
		if (L <= 0 || t <= kfs[0].t) return [0, 0, 0];
		if (t >= kfs[L].t) return [L, L, 0];
		let i = 0;
		while (kfs[i + 1].t < t) i++;
		const span = kfs[i + 1].t - kfs[i].t;
		return [i, i + 1, span > 0 ? (t - kfs[i].t) / span : 1];
	}

	function envDb(patch, x, t) {
		const kfs = patch.keyframes;
		const [i, j, f] = kfSpan(kfs, t);
		const a = evalCurve(kfs[i].points, x);
		return i === j ? a : a + (evalCurve(kfs[j].points, x) - a) * f;
	}

	/** Envelope x position of harmonic n of a note at f0. */
	const xEff = (n, f0, k) => Math.log2(n) + (1 - k) * Math.log2(f0 / FREF);
	/** Inverse: x position of a frequency (Hz) for a note at f0. */
	const xOfHz = (h, f0, k) => Math.log2(h / f0) + (1 - k) * Math.log2(f0 / FREF);

	const velDb = (patch, n, v) => -(1 - v) * (patch.vel.level + patch.vel.bright * Math.log2(n));

	function maxHarmonic(f0, sr) {
		return Math.max(1, Math.min(MAX_H, Math.floor((0.45 * sr) / f0)));
	}

	/** Everything about one note that doesn't depend on time. */
	function noteInfo(patch, f0, v, sr) {
		const H = maxHarmonic(f0, sr);
		const src = sourceTable(patch.source);
		const x = new Float64Array(H + 1), base = new Float64Array(H + 1);
		const k = patch.keytrack;
		for (let n = 1; n <= H; n++) {
			x[n] = xEff(n, f0, k);
			base[n] = src.db[n] + velDb(patch, n, v);
		}
		const kdb = patch.keyframes.map((kf) => {
			const a = new Float64Array(H + 1);
			for (let n = 1; n <= H; n++) a[n] = evalCurve(kf.points, x[n]);
			return a;
		});
		return { H, f0, x, base, src, kdb };
	}

	/** dB of every harmonic at time t (index n = 1..H). Silent = -Infinity. */
	function partialDbs(patch, info, t, out) {
		const { H, base, kdb } = info;
		out = out || new Float64Array(H + 1);
		const [i, j, f] = kfSpan(patch.keyframes, t);
		const A = kdb[i], B = kdb[j];
		for (let n = 1; n <= H; n++) {
			const e = A[n] + (B[n] - A[n]) * f;
			out[n] = e <= DB_MIN + 0.01 ? -Infinity : base[n] + e;
		}
		return out;
	}

	/* ---------------- FFT ---------------- */
	const twiddles = new Map();
	function getTw(N) {
		let t = twiddles.get(N);
		if (!t) {
			t = { c: new Float64Array(N / 2), s: new Float64Array(N / 2) };
			for (let i = 0; i < N / 2; i++) { t.c[i] = Math.cos((2 * Math.PI * i) / N); t.s[i] = Math.sin((2 * Math.PI * i) / N); }
			twiddles.set(N, t);
		}
		return t;
	}
	/** In-place radix-2 complex FFT. inverse = true uses e^{+i...} and does NOT divide by N. */
	function fft(re, im, inverse) {
		const N = re.length;
		for (let i = 1, j = 0; i < N; i++) {
			let bit = N >> 1;
			for (; j & bit; bit >>= 1) j ^= bit;
			j ^= bit;
			if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
		}
		const tw = getTw(N), sg = inverse ? 1 : -1;
		for (let len = 2; len <= N; len <<= 1) {
			const half = len >> 1, step = N / len;
			for (let i = 0; i < N; i += len) {
				for (let j = 0; j < half; j++) {
					const wr = tw.c[j * step], wi = sg * tw.s[j * step];
					const a = i + j, b = a + half;
					const xr = re[b] * wr - im[b] * wi, xi = re[b] * wi + im[b] * wr;
					re[b] = re[a] - xr; im[b] = im[a] - xi;
					re[a] += xr; im[a] += xi;
				}
			}
		}
	}

	/** One single-cycle waveform (length N) from harmonic dBs, by inverse FFT.
	 *  Harmonic n with amplitude a and phase φ becomes a·sin(2πnk/N + φ). */
	function synthCycle(info, dbs, N, re, im, out, offset) {
		re = re || new Float64Array(N); im = im || new Float64Array(N);
		re.fill(0); im.fill(0);
		const H = Math.min(info.H, N / 2 - 1), ph = info.src.phase;
		for (let n = 1; n <= H; n++) {
			const d = dbs[n];
			if (!(d > -120)) continue;
			const a = Math.pow(10, d / 20) / 2, th = ph[n] - Math.PI / 2;
			re[n] = a * Math.cos(th); im[n] = a * Math.sin(th);
			re[N - n] = re[n]; im[N - n] = -im[n];
		}
		fft(re, im, true);
		out = out || new Float32Array(N);
		offset = offset || 0;
		for (let k = 0; k < N; k++) out[offset + k] = re[k];
		return out;
	}

	function tableSize(H) {
		let N = 256;
		while (N < 4 * H && N < 4096) N <<= 1;
		return N;
	}

	function frameTiming(patch) {
		const kfs = patch.keyframes, tLast = kfs[kfs.length - 1].t;
		if (kfs.length < 2 || tLast <= 0) return { F: 1, dt: 1, tLast: 0 };
		const F = Math.min(MAX_F, Math.max(2, Math.ceil(tLast / FRAME_DT) + 1));
		return { F, dt: tLast / (F - 1), tLast };
	}

	/** All wavetable frames for one note: Float32Array(F·N). */
	function buildFrames(patch, f0, v, sr) {
		const info = noteInfo(patch, f0, v, sr);
		const N = tableSize(info.H);
		const { F, dt, tLast } = frameTiming(patch);
		const table = new Float32Array(F * N);
		const re = new Float64Array(N), im = new Float64Array(N), dbs = new Float64Array(info.H + 1);
		for (let f = 0; f < F; f++) {
			partialDbs(patch, info, f * dt, dbs);
			synthCycle(info, dbs, N, re, im, table, f * N);
		}
		return { table, N, F, dt, tLast, H: info.H };
	}

	/** One cycle for display. */
	function cycle(patch, f0, t, v, N, sr) {
		const info = noteInfo(patch, f0, v, sr || 48000);
		return synthCycle(info, partialDbs(patch, info, t), N || 512);
	}

	/* ---------------- patches ---------------- */
	function defaultPatch() {
		return {
			name: 'Untitled',
			source: { id: 'saw' },
			keytrack: 1,
			keyframes: [{ t: 0, points: [[0, 0], [8, 0]] }],
			vel: { level: 12, bright: 3 },
			release: 0.25,
		};
	}

	const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
	/** Repair anything loaded from a file or storage. */
	function sanitize(p) {
		const d = defaultPatch();
		if (!p || typeof p !== 'object') return d;
		const out = {
			name: typeof p.name === 'string' ? p.name.slice(0, 60) : d.name,
			source: d.source,
			keytrack: Number.isFinite(p.keytrack) ? clamp(p.keytrack, 0, 1) : 1,
			keyframes: [],
			vel: {
				level: Number.isFinite(p.vel?.level) ? clamp(p.vel.level, 0, 40) : d.vel.level,
				bright: Number.isFinite(p.vel?.bright) ? clamp(p.vel.bright, 0, 12) : d.vel.bright,
			},
			release: Number.isFinite(p.release) ? clamp(p.release, 0.01, 5) : d.release,
		};
		if (p.source && SOURCE_BY_ID[p.source.id]) {
			out.source = { id: p.source.id };
			const prm = SOURCE_BY_ID[p.source.id].param;
			if (prm) out.source[prm.key] = Number.isFinite(p.source[prm.key]) ? clamp(p.source[prm.key], prm.min, prm.max) : prm.def;
		}
		if (Array.isArray(p.keyframes)) {
			for (const k of p.keyframes.slice(0, 32)) {
				if (!k || !Array.isArray(k.points)) continue;
				const pts = k.points
					.filter((q) => Array.isArray(q) && Number.isFinite(q[0]) && Number.isFinite(q[1]))
					.map((q) => [clamp(q[0], -4, 10), clamp(q[1], DB_MIN, 24)])
					.sort((a, b) => a[0] - b[0])
					.slice(0, 400);
				if (pts.length < 1) continue;
				out.keyframes.push({ t: Number.isFinite(k.t) ? clamp(k.t, 0, 30) : 0, points: pts });
			}
		}
		out.keyframes.sort((a, b) => a.t - b.t);
		if (!out.keyframes.length) out.keyframes = d.keyframes;
		out.keyframes[0].t = 0;
		return out;
	}

	const api = {
		FREF, MAX_H, DB_MIN, hz, noteName, SOURCES, SOURCE_BY_ID, sourceTable,
		evalCurve, kfSpan, envDb, xEff, xOfHz, velDb, maxHarmonic, noteInfo, partialDbs,
		fft, synthCycle, tableSize, frameTiming, buildFrames, cycle, defaultPatch, sanitize,
	};
	root.SynthDSP = api;
	if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
