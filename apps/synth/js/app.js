/* Theta Synth — user interface. */
(() => {
	'use strict';
	const D = window.SynthDSP, PRE = window.SynthPresets, A = window.SynthAudio;
	const $ = (id) => document.getElementById(id);
	const STORE = 'ht-synth-v1';
	const SR_VIEW = 48000; // sample rate assumed for drawings before audio starts
	const DB_TOP = 12, DB_BOT = -72;
	const X1 = 8.5;
	const ML = 46, MR = 14;

	const engine = new window.SynthEngine();
	let patch = null;
	let sel = 0; // selected keyframe
	let shownMidi = 60, previewVel = 0.8;
	let tool = 'points', showFFT = true;
	let kbBase = 48;
	let snap = null; const undoStack = [], redoStack = [];
	let dirty = true, heatDirty = true;
	let drag = null, heatDrag = null;
	let lastSound = 0;

	const clone = (o) => JSON.parse(JSON.stringify(o));
	const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
	const sr = () => (engine.ctx ? engine.ctx.sampleRate : SR_VIEW);
	const X0 = () => -3 * (1 - patch.keytrack);
	const fmtHz = (h) => (h >= 1000 ? (h / 1000).toFixed(h >= 10000 ? 1 : 2) + ' kHz' : Math.round(h) + ' Hz');
	const fmtDb = (d) => (d === -Infinity || d <= -99 ? 'silent' : (d > 0 ? '+' : d < 0 ? '−' : '') + Math.abs(d).toFixed(1) + ' dB');
	const fmtT = (t) => (t < 1 ? Math.round(t * 1000) + ' ms' : t.toFixed(2) + ' s');
	const slug = (s) => (s || 'patch').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'patch';

	/* ---------------- colours ---------------- */
	let C = {};
	function readColors() {
		const cs = getComputedStyle(document.documentElement);
		for (const k of ['ink', 'muted', 'line', 'accent', 'plot', 'grid', 'bar', 'bar-src', 'env', 'fft', 'card']) C[k] = cs.getPropertyValue('--' + k).trim();
		dirty = heatDirty = true;
	}
	const INFERNO = [[0, 0, 4], [31, 12, 72], [85, 15, 109], [136, 34, 106], [186, 54, 85], [227, 89, 51], [249, 140, 10], [249, 201, 50], [252, 255, 164]];
	function cmap(db) {
		if (!(db > DB_BOT)) return [10, 10, 24];
		const u = clamp((db - DB_BOT) / (0 - DB_BOT), 0, 1) * (INFERNO.length - 1);
		const i = Math.min(INFERNO.length - 2, Math.floor(u)), f = u - i, a = INFERNO[i], b = INFERNO[i + 1];
		return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
	}

	/* ---------------- canvas helpers ---------------- */
	function prep(cv) {
		if (!cv.dataset.h) cv.dataset.h = cv.getAttribute('height');
		const h = +cv.dataset.h;
		cv.style.height = h + 'px';
		const w = cv.clientWidth || 300, dpr = window.devicePixelRatio || 1;
		const W = Math.round(w * dpr), H = Math.round(h * dpr);
		if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
		const g = cv.getContext('2d');
		g.setTransform(dpr, 0, 0, dpr, 0, 0);
		g.clearRect(0, 0, w, h);
		return { g, w, h, dpr };
	}
	const pos = (e, cv) => { const r = cv.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };

	/* ---------------- note info cache ---------------- */
	let infoKey = '', infoVal = null;
	function shownInfo() {
		const key = snapKey() + '|' + shownMidi + '|' + previewVel + '|' + sr();
		if (key !== infoKey) { infoKey = key; infoVal = D.noteInfo(patch, D.hz(shownMidi), previewVel, sr()); }
		return infoVal;
	}
	let keyVer = 0;
	function snapKey() { return keyVer; }
	/** dB shift so the strongest source harmonic sits at 0 dB on the plot. */
	function refDb() {
		const src = D.sourceTable(patch.source);
		let m = -Infinity;
		for (let n = 1; n <= 64; n++) if (src.db[n] > m) m = src.db[n];
		return m;
	}

	/* ---------------- state changes ---------------- */
	function changed(opts) {
		keyVer++;
		dirty = heatDirty = true;
		engine.setPatch(patch);
		engine.refresh();
		if (!opts || !opts.quiet) updateControls();
	}
	function commit() {
		const s = JSON.stringify(patch);
		if (s === snap) return;
		if (snap != null) { undoStack.push(snap); if (undoStack.length > 100) undoStack.shift(); }
		snap = s; redoStack.length = 0;
		save(); updateUndo();
	}
	function undo() { if (!undoStack.length) return; redoStack.push(snap); snap = undoStack.pop(); restore(); }
	function redo() { if (!redoStack.length) return; undoStack.push(snap); snap = redoStack.pop(); restore(); }
	function restore() {
		patch = JSON.parse(snap);
		sel = clamp(sel, 0, patch.keyframes.length - 1);
		changed(); save(); updateUndo();
	}
	function updateUndo() { $('undoBtn').disabled = !undoStack.length; $('redoBtn').disabled = !redoStack.length; }

	let saveT = 0;
	function save() {
		clearTimeout(saveT);
		saveT = setTimeout(() => {
			try { localStorage.setItem(STORE, JSON.stringify({ patch, kbBase, volume: engine.volume })); } catch (e) { /* storage unavailable */ }
		}, 300);
	}
	function loadStore() {
		try { const s = JSON.parse(localStorage.getItem(STORE) || 'null'); return s && s.patch ? s : null; } catch (e) { return null; }
	}

	function curKf() { return patch.keyframes[sel]; }
	function curPts() { return curKf().points; }

	/* ======================================================================
	   Gallery (step 1)
	   ====================================================================== */
	function loudestTime(p) {
		let best = 0, bestE = -Infinity;
		for (const k of p.keyframes) {
			let e = 0;
			for (const q of k.points) e += q[1];
			e /= k.points.length;
			if (e > bestE) { bestE = e; best = k.t; }
		}
		return best;
	}
	function drawThumb(cv, p) {
		const { g, w, h } = prep(cv);
		const info = D.noteInfo(p, D.hz(60), 1, SR_VIEW), t = loudestTime(p);
		const dbs = D.partialDbs(p, info, t);
		const src = D.sourceTable(p.source);
		let ref = -Infinity;
		for (let n = 1; n <= 64; n++) ref = Math.max(ref, src.db[n]);
		const x0 = -3 * (1 - p.keytrack), x1 = 6.5;
		const X = (x) => 6 + ((x - x0) / (x1 - x0)) * (w - 12);
		const Y = (d) => 6 + ((6 - d) / 66) * (h - 12);
		g.fillStyle = C.bar;
		for (let n = 1; n <= info.H; n++) {
			const d = dbs[n] - ref;
			if (!(d > -60)) continue;
			const x = X(info.x[n]);
			if (x > w) break;
			g.fillRect(x - 1, Y(d), 2.2, h - 6 - Y(d));
		}
		// waveform, faint, over the top half
		const cyc = D.cycle(p, D.hz(60), t, 1, 256, SR_VIEW);
		let pk = 0.001;
		for (const v of cyc) pk = Math.max(pk, Math.abs(v));
		g.strokeStyle = C.env; g.globalAlpha = 0.75; g.lineWidth = 1.5; g.beginPath();
		for (let i = 0; i < 512; i++) {
			const v = cyc[i % 256] / pk, px = w * 0.52 + (i / 511) * (w * 0.44), py = h * 0.3 - v * h * 0.2;
			i ? g.lineTo(px, py) : g.moveTo(px, py);
		}
		g.stroke(); g.globalAlpha = 1;
	}

	function card(p, onPick, badge) {
		const b = document.createElement('div');
		b.className = 'pcard'; b.tabIndex = 0; b.setAttribute('role', 'button');
		b.innerHTML = '<canvas height="86"></canvas><b></b><span></span>';
		b.querySelector('b').textContent = p.name;
		b.querySelector('span').textContent = p.blurb || '';
		if (badge) { const em = document.createElement('em'); em.textContent = badge; b.append(em); }
		const play = document.createElement('button');
		play.className = 'play'; play.type = 'button'; play.title = 'Listen'; play.textContent = '▶';
		play.addEventListener('click', (e) => { e.stopPropagation(); audition(p); });
		b.append(play);
		b.addEventListener('click', onPick);
		b.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onPick(); } });
		requestAnimationFrame(() => drawThumb(b.querySelector('canvas'), p));
		return b;
	}

	function audition(p) {
		const s = D.sanitize(clone(p));
		engine.ensure().then(() => {
			const keep = engine.patch;
			engine.setPatch(s); engine.noteOn(60, 0.85); engine.setPatch(keep);
			const hold = Math.min(1.6, Math.max(0.7, s.keyframes[s.keyframes.length - 1].t + 0.3));
			setTimeout(() => { const k2 = engine.patch; engine.setPatch(s); engine.noteOff(60); engine.setPatch(k2); }, hold * 1000);
			setAudioStatus();
		});
	}

	function buildGallery() {
		$('waveCards').replaceChildren(...PRE.WAVES.map((p) => card(p, () => pick(p))));
		$('instCards').replaceChildren(...PRE.INSTRUMENTS.map((p) => card(p, () => pick(p), p.keyframes.length > 1 ? 'changes over time' : '')));
		const cont = patch ? clone(patch) : null;
		$('continueSec').hidden = !cont;
		if (cont) $('continueCards').replaceChildren(card(Object.assign(cont, { blurb: 'Back to the patch you were editing.' }), () => showEditor()));
	}

	function pick(p) {
		patch = D.sanitize(clone(p));
		patch.name = p.name;
		let best = 0, bestE = -Infinity;
		patch.keyframes.forEach((k, i) => { const e = k.points.reduce((s, q) => s + q[1], 0) / k.points.length; if (e > bestE) { bestE = e; best = i; } });
		sel = best;
		undoStack.length = 0; redoStack.length = 0; snap = JSON.stringify(patch);
		changed(); save(); updateUndo();
		showEditor();
	}

	function showGallery() {
		buildGallery();
		$('gallery').hidden = false; $('editor').hidden = true;
		for (const id of ['galleryBtn', 'undoBtn', 'redoBtn', 'saveBtn', 'wavBtn', 'patchName']) $(id).hidden = true;
		window.scrollTo(0, 0);
	}
	function showEditor() {
		$('gallery').hidden = true; $('editor').hidden = false;
		for (const id of ['galleryBtn', 'undoBtn', 'redoBtn', 'saveBtn', 'wavBtn', 'patchName']) $(id).hidden = false;
		updateControls(); dirty = heatDirty = true;
		window.scrollTo(0, 0);
	}

	/* ======================================================================
	   Spectrum editor
	   ====================================================================== */
	const spec = $('spec');
	const SMT = 24, SMB = 26;
	let specGeo = { w: 600, h: 300 };
	const sx = (x) => ML + ((x - X0()) / (X1 - X0())) * (specGeo.w - ML - MR);
	const ix = (px) => X0() + ((px - ML) / (specGeo.w - ML - MR)) * (X1 - X0());
	const sy = (d) => SMT + ((DB_TOP - d) / (DB_TOP - DB_BOT)) * (specGeo.h - SMT - SMB);
	const iy = (py) => DB_TOP - ((py - SMT) / (specGeo.h - SMT - SMB)) * (DB_TOP - DB_BOT);

	/** Time shown by the bars: the playhead while a note sounds, else the selected keyframe. */
	function barTime() {
		const v = engine.latest();
		if (v && v.midi === shownMidi && !drag && patch.keyframes.length > 1) return Math.min(engine.now() - v.start, patch.keyframes[patch.keyframes.length - 1].t);
		return curKf().t;
	}

	let fftBuf = null;
	function drawSpec() {
		const { g, w, h } = prep(spec);
		specGeo = { w, h };
		const f0 = D.hz(shownMidi), k = patch.keytrack, ref = refDb();
		const pl = ML, pr = w - MR, pt = SMT, pb = h - SMB;
		g.font = '11px Inter, system-ui, sans-serif';

		// dB grid
		g.textAlign = 'right'; g.textBaseline = 'middle';
		for (let d = DB_TOP; d >= DB_BOT; d -= 12) {
			const y = Math.round(sy(d)) + 0.5;
			g.strokeStyle = d === 0 ? C.muted : C.grid; g.globalAlpha = d === 0 ? 0.45 : 1;
			g.beginPath(); g.moveTo(pl, y); g.lineTo(pr, y); g.stroke(); g.globalAlpha = 1;
			g.fillStyle = C.muted; g.fillText((d > 0 ? '+' : d < 0 ? '−' : '') + Math.abs(d), pl - 6, y);
		}
		g.save(); g.translate(11, (pt + pb) / 2); g.rotate(-Math.PI / 2); g.textAlign = 'center'; g.fillText('dB', 0, 0); g.restore();

		// frequency grid (Hz, bottom)
		g.textAlign = 'center'; g.textBaseline = 'top';
		let lastLbl = -1e9;
		const noteLblW = g.measureText('Hz for ' + D.noteName(shownMidi)).width + 22;
		for (const hzv of [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000]) {
			const x = sx(D.xOfHz(hzv, f0, k));
			if (x < pl || x > pr) continue;
			g.strokeStyle = C.grid; g.beginPath(); g.moveTo(Math.round(x) + 0.5, pt); g.lineTo(Math.round(x) + 0.5, pb); g.stroke();
			if (x - lastLbl > 34 && x < pr - noteLblW) { g.fillStyle = C.muted; g.fillText(hzv >= 1000 ? hzv / 1000 + 'k' : hzv + '', x, pb + 5); lastLbl = x; }
		}
		g.textAlign = 'right'; g.fillStyle = C.muted; g.fillText('Hz for ' + D.noteName(shownMidi), pr, pb + 5);
		// harmonic numbers (top)
		g.textAlign = 'center'; g.textBaseline = 'bottom';
		lastLbl = -1e9;
		for (const n of [1, 2, 3, 4, 5, 6, 8, 10, 12, 16, 24, 32, 48, 64, 128, 256]) {
			const x = sx(D.xEff(n, f0, k));
			if (x < pl - 1 || x > pr) continue;
			g.strokeStyle = C.muted; g.beginPath(); g.moveTo(x, pt - 4); g.lineTo(x, pt); g.stroke();
			if (x - lastLbl > 22) { g.fillStyle = C.muted; g.fillText(n === 1 ? 'f₀' : n + '', x, pt - 6); lastLbl = x; }
		}
		g.textAlign = 'left'; g.fillText('harmonic', pl, 12);

		g.save(); g.beginPath(); g.rect(pl, pt - 2, pr - pl, pb - pt + 2); g.clip();

		// bars: source alone (faint) and source + envelope
		const info = shownInfo(), t = barTime(), dbs = D.partialDbs(patch, info, t);
		let prevX = -1e9;
		const bw = (n) => { const a = sx(info.x[n]), b = n < info.H ? sx(info.x[n + 1]) : a + 8; return clamp((b - a) * 0.55, 1, 7); };
		for (let n = 1; n <= info.H; n++) {
			const x = sx(info.x[n]);
			if (x > pr + 4) break;
			if (x < pl - 4) continue;
			const wdt = bw(n);
			const s = info.base[n] - ref;
			if (s > DB_BOT) { g.fillStyle = C['bar-src']; g.fillRect(x - wdt / 2, sy(Math.min(s, DB_TOP)), wdt, pb - sy(Math.min(s, DB_TOP))); }
			const d = dbs[n] - ref;
			if (d > DB_BOT) { g.fillStyle = C.bar; g.fillRect(x - wdt / 2, sy(Math.min(d, DB_TOP)), wdt, pb - sy(Math.min(d, DB_TOP))); }
			prevX = x;
		}

		// measured FFT of the output
		if (showFFT && engine.analyser && performance.now() - lastSound < 600) {
			const an = engine.analyser, nb = an.frequencyBinCount;
			if (!fftBuf || fftBuf.length !== nb) fftBuf = new Float32Array(nb);
			an.getFloatFrequencyData(fftBuf);
			const off = 13.56 - 20 * Math.log10(Math.max(1e-4, engine.volume)) - ref, binHz = engine.ctx.sampleRate / an.fftSize;
			g.strokeStyle = C.fft; g.lineWidth = 1.2; g.beginPath();
			let started = false, lastPx = -1, maxY = Infinity;
			for (let i = 1; i < nb; i++) {
				const x = sx(D.xOfHz(i * binHz, f0, k));
				if (x < pl) continue;
				if (x > pr) break;
				const y = sy(clamp(fftBuf[i] + off, DB_BOT - 6, DB_TOP));
				if (Math.floor(x) === lastPx) { if (y < maxY) maxY = y; continue; } // keep the peak per pixel
				if (lastPx >= 0) started ? g.lineTo(lastPx, maxY) : (g.moveTo(lastPx, maxY), (started = true));
				lastPx = Math.floor(x); maxY = y;
			}
			g.stroke(); g.lineWidth = 1;
		}

		// other keyframes (ghosts) and the envelope at the bar time
		const xs = [];
		for (let px = pl; px <= pr; px += 3) xs.push(ix(px));
		if (patch.keyframes.length > 1) {
			g.strokeStyle = C.muted; g.globalAlpha = 0.35; g.setLineDash([3, 3]);
			patch.keyframes.forEach((kf, i) => {
				if (i === sel) return;
				g.beginPath();
				xs.forEach((x, j) => { const y = sy(D.evalCurve(kf.points, x)); j ? g.lineTo(sx(x), y) : g.moveTo(sx(x), y); });
				g.stroke();
			});
			g.setLineDash([]); g.globalAlpha = 1;
			if (Math.abs(t - curKf().t) > 1e-3) {
				g.strokeStyle = C.env; g.globalAlpha = 0.45; g.lineWidth = 1.5; g.beginPath();
				xs.forEach((x, j) => { const y = sy(D.envDb(patch, x, t)); j ? g.lineTo(sx(x), y) : g.moveTo(sx(x), y); });
				g.stroke(); g.globalAlpha = 1; g.lineWidth = 1;
			}
		}

		// the selected envelope
		const pts = curPts();
		g.strokeStyle = C.env; g.lineWidth = 2.5; g.lineJoin = 'round'; g.beginPath();
		g.moveTo(pl, sy(pts[0][1]));
		for (const q of pts) g.lineTo(sx(q[0]), sy(Math.max(q[1], DB_BOT - 2)));
		g.lineTo(pr, sy(pts[pts.length - 1][1]));
		g.stroke(); g.lineWidth = 1;
		g.restore();
		pts.forEach((q, i) => {
			const x = sx(q[0]), y = sy(Math.max(q[1], DB_BOT));
			if (x < pl - 6 || x > pr + 6) return;
			const hot = (drag && drag.type === 'point' && drag.idx === i) || hoverPt === i;
			g.beginPath(); g.arc(x, y, hot ? 6.5 : 5, 0, Math.PI * 2);
			g.fillStyle = hot ? C.env : C.card; g.fill();
			g.strokeStyle = C.env; g.lineWidth = 2; g.stroke(); g.lineWidth = 1;
		});
	}

	let hoverPt = -1;
	function hitPoint(px, py) {
		const pts = curPts();
		let best = -1, bd = 11;
		pts.forEach((q, i) => { const d = Math.hypot(sx(q[0]) - px, sy(Math.max(q[1], DB_BOT)) - py); if (d < bd) { bd = d; best = i; } });
		return best;
	}
	const snapDb = (d) => (d < DB_BOT + 2 ? D.DB_MIN : clamp(d, D.DB_MIN, DB_TOP));

	spec.addEventListener('pointerdown', (e) => {
		if (e.button !== 0) return;
		const [px, py] = pos(e, spec), pts = curPts();
		spec.setPointerCapture(e.pointerId);
		if (tool === 'draw') {
			drag = { type: 'draw', lastX: ix(px) };
			drawAt(ix(px), snapDb(iy(py)), ix(px));
			return;
		}
		let i = hitPoint(px, py);
		if (i < 0) {
			const x = clamp(ix(px), X0() - 1, X1), d = snapDb(iy(py));
			i = pts.findIndex((q) => q[0] > x);
			if (i < 0) i = pts.length;
			pts.splice(i, 0, [x, d]);
			changed({ quiet: true });
		}
		drag = { type: 'point', idx: i };
		dirty = true;
	});
	function drawAt(x, d, lastX) {
		const pts = curPts(), lo = Math.min(x, lastX) - 0.02, hi = Math.max(x, lastX) + 0.02;
		const keep = pts.filter((q) => q[0] < lo || q[0] > hi);
		keep.push([+x.toFixed(3), +d.toFixed(1)]);
		keep.sort((a, b) => a[0] - b[0]);
		curKf().points = keep;
		changed({ quiet: true });
	}
	spec.addEventListener('pointermove', (e) => {
		const [px, py] = pos(e, spec);
		if (drag && drag.type === 'point') {
			const pts = curPts(), i = drag.idx;
			const lo = i > 0 ? pts[i - 1][0] + 0.01 : X0() - 1, hi = i < pts.length - 1 ? pts[i + 1][0] - 0.01 : X1 + 1;
			pts[i] = [+clamp(ix(px), lo, hi).toFixed(3), +snapDb(iy(py)).toFixed(1)];
			changed({ quiet: true });
		} else if (drag && drag.type === 'draw') {
			const x = ix(px);
			if (Math.abs(sx(x) - sx(drag.lastX)) >= 5) { drawAt(x, snapDb(iy(py)), drag.lastX); drag.lastX = x; }
		} else {
			const h = hitPoint(px, py);
			if (h !== hoverPt) { hoverPt = h; dirty = true; }
			spec.style.cursor = tool === 'draw' ? 'crosshair' : h >= 0 ? 'grab' : 'copy';
		}
		readout(px, py);
	});
	const endDrag = () => { if (drag) { drag = null; dirty = true; commit(); updateControls(); } };
	spec.addEventListener('pointerup', endDrag);
	spec.addEventListener('pointercancel', endDrag);
	spec.addEventListener('pointerleave', () => { if (!drag) { hoverPt = -1; dirty = true; $('readout').innerHTML = '&nbsp;'; } });
	function deletePoint(e) {
		const [px, py] = pos(e, spec), i = hitPoint(px, py), pts = curPts();
		if (i >= 0 && pts.length > 1) { e.preventDefault(); pts.splice(i, 1); hoverPt = -1; changed(); commit(); }
	}
	spec.addEventListener('dblclick', deletePoint);
	spec.addEventListener('contextmenu', (e) => { e.preventDefault(); deletePoint(e); });

	function readout(px, py) {
		const x = ix(px), f0 = D.hz(shownMidi), k = patch.keytrack;
		const nf = Math.pow(2, x - (1 - k) * Math.log2(f0 / D.FREF));
		if (px < ML || nf < 0.5) { $('readout').innerHTML = '&nbsp;'; return; }
		const info = shownInfo(), n = Math.round(nf);
		let s = `${fmtHz(nf * f0)} (×${nf.toFixed(2)} of ${D.noteName(shownMidi)}) · envelope ${fmtDb(D.envDb(patch, x, curKf().t))}`;
		if (n >= 1 && n <= info.H) {
			const d = D.partialDbs(patch, info, curKf().t)[n] - refDb();
			s += ` · harmonic ${n}: ${fmtDb(d)}`;
		}
		if (drag && drag.type === 'point') s = `Point: ${fmtDb(curPts()[drag.idx][1])} at ${fmtHz(nf * f0)} · ` + s;
		$('readout').textContent = s;
	}

	/* ======================================================================
	   Time × frequency (spectrogram of the shown note)
	   ====================================================================== */
	const heat = $('heat');
	const HMT = 8, HMB = 8;
	let heatGeo = { w: 600, h: 230, tMax: 1 };
	let heatImg = null;
	const tLast = () => patch.keyframes[patch.keyframes.length - 1].t;
	const hy = (t) => HMT + (t / heatGeo.tMax) * (heatGeo.h - HMT - HMB);
	const ht = (py) => ((py - HMT) / (heatGeo.h - HMT - HMB)) * heatGeo.tMax;
	function tMaxFor() { return Math.max(0.6, tLast() * 1.25 + 0.2); }

	function renderHeatImage(w, h, dpr) {
		const pw = Math.max(1, Math.round((w - ML - MR) * dpr)), ph = Math.max(1, Math.round((h - HMT - HMB) * dpr));
		const off = document.createElement('canvas'); off.width = pw; off.height = ph;
		const og = off.getContext('2d'), img = og.createImageData(pw, ph), data = img.data;
		const info = shownInfo(), ref = refDb(), H = info.H;
		// nearest harmonic for each pixel column
		const px = new Float64Array(H + 2);
		for (let n = 1; n <= H; n++) px[n] = ((info.x[n] - X0()) / (X1 - X0())) * pw;
		const colN = new Int32Array(pw);
		let n = 1;
		for (let c = 0; c < pw; c++) {
			const cx = c + 0.5;
			while (n < H && Math.abs(px[n + 1] - cx) <= Math.abs(px[n] - cx)) n++;
			const sp = n < H ? px[n + 1] - px[n] : n > 1 ? px[n] - px[n - 1] : 20;
			const half = sp < 2.5 * dpr ? sp : Math.max(0.6 * dpr, Math.min(sp * 0.2, 2.5 * dpr));
			colN[c] = Math.abs(px[n] - cx) <= half ? n : 0;
		}
		const dbs = new Float64Array(H + 1), bg = cmap(-Infinity), cache = new Map();
		let lastT = -1, rowCols = null;
		for (let r = 0; r < ph; r++) {
			const t = Math.min(((r + 0.5) / ph) * heatGeo.tMax, tLast());
			if (t !== lastT) {
				D.partialDbs(patch, info, t, dbs);
				rowCols = new Array(H + 1);
				for (let m = 1; m <= H; m++) rowCols[m] = cmap(dbs[m] - ref);
				lastT = t;
			}
			let o = r * pw * 4;
			for (let c = 0; c < pw; c++, o += 4) {
				const col = colN[c] ? rowCols[colN[c]] : bg;
				data[o] = col[0]; data[o + 1] = col[1]; data[o + 2] = col[2]; data[o + 3] = 255;
			}
		}
		og.putImageData(img, 0, 0);
		return off;
	}

	function drawHeat() {
		const { g, w, h, dpr } = prep(heat);
		if (!heatDrag) heatGeo.tMax = tMaxFor();
		heatGeo.w = w; heatGeo.h = h;
		if (heatDirty || !heatImg || heatImg.width !== Math.round((w - ML - MR) * dpr)) { heatImg = renderHeatImage(w, h, dpr); heatDirty = false; }
		const pl = ML, pr = w - MR, pt = HMT, pb = h - HMB;
		g.drawImage(heatImg, pl, pt, pr - pl, pb - pt);
		// sustain region
		const ys = hy(tLast());
		if (ys < pb) {
			g.fillStyle = 'rgba(255,255,255,0.06)'; g.fillRect(pl, ys, pr - pl, pb - ys);
			g.fillStyle = 'rgba(255,255,255,0.75)'; g.font = '11px Inter, sans-serif'; g.textAlign = 'right'; g.textBaseline = 'top';
			g.fillText(patch.keyframes.length > 1 ? 'held while the key is down ↓' : 'steady while the key is down', pr - 6, ys + 5);
		}
		// time axis
		g.font = '11px Inter, sans-serif'; g.textAlign = 'right'; g.textBaseline = 'middle'; g.fillStyle = C.muted;
		const steps = [0.05, 0.1, 0.2, 0.25, 0.5, 1, 2, 5];
		const step = steps.find((s) => heatGeo.tMax / s <= 6) || 5;
		for (let t = 0; t <= heatGeo.tMax + 1e-9; t += step) g.fillText(t < 1 && step < 1 ? Math.round(t * 1000) + 'ms' : +t.toFixed(2) + 's', pl - 6, hy(t));
		// keyframes
		let lastKy = -1e9;
		patch.keyframes.forEach((kf, i) => {
			const y = Math.round(hy(kf.t)) + 0.5, on = i === sel;
			g.strokeStyle = on ? '#ffd23f' : 'rgba(255,255,255,0.55)'; g.lineWidth = on ? 2 : 1;
			g.setLineDash(on ? [] : [5, 4]);
			g.beginPath(); g.moveTo(pl, y); g.lineTo(pr, y); g.stroke(); g.setLineDash([]);
			g.fillStyle = on ? '#ffd23f' : 'rgba(255,255,255,0.8)';
			g.beginPath(); g.moveTo(pl, y - 6); g.lineTo(pl + 8, y); g.lineTo(pl, y + 6); g.fill();
			g.textAlign = 'left'; g.textBaseline = 'bottom'; g.font = (on ? '600 ' : '') + '11px Inter, sans-serif';
			if (patch.keyframes.length > 1 && (y - lastKy > 13 || on)) { g.fillText('K' + (i + 1), pl + 11, y - 2); lastKy = y; }
		});
		g.lineWidth = 1;
		// playhead
		const v = engine.latest();
		if (v && v.midi === shownMidi && patch.keyframes.length > 1) {
			const t = engine.now() - v.start, y = hy(Math.min(t, heatGeo.tMax));
			g.strokeStyle = C.fft; g.lineWidth = 2; g.beginPath(); g.moveTo(pl, y); g.lineTo(pr, y); g.stroke(); g.lineWidth = 1;
		}
	}

	function nearKf(py) {
		let best = -1, bd = 8;
		patch.keyframes.forEach((kf, i) => { const d = Math.abs(hy(kf.t) - py); if (d < bd) { bd = d; best = i; } });
		return best;
	}
	heat.addEventListener('pointerdown', (e) => {
		if (e.button !== 0) return;
		const [, py] = pos(e, heat);
		let i = nearKf(py);
		if (i < 0) {
			const t = ht(py);
			let bi = 0;
			patch.keyframes.forEach((kf, j) => { if (Math.abs(kf.t - t) < Math.abs(patch.keyframes[bi].t - t)) bi = j; });
			i = bi;
		}
		sel = i; dirty = true; updateControls();
		if (i > 0 && nearKf(py) === i) { heatDrag = { i }; heat.setPointerCapture(e.pointerId); }
	});
	heat.addEventListener('pointermove', (e) => {
		const [, py] = pos(e, heat);
		if (heatDrag) {
			const kfs = patch.keyframes, i = heatDrag.i;
			const lo = kfs[i - 1].t + 0.01, hi = i < kfs.length - 1 ? kfs[i + 1].t - 0.01 : 30;
			kfs[i].t = +clamp(ht(py), lo, hi).toFixed(3);
			changed();
		} else heat.style.cursor = nearKf(py) > 0 ? 'ns-resize' : 'pointer';
	});
	const endHeat = () => { if (heatDrag) { heatDrag = null; heatDirty = true; commit(); } };
	heat.addEventListener('pointerup', endHeat);
	heat.addEventListener('pointercancel', endHeat);
	heat.addEventListener('dblclick', (e) => { const [, py] = pos(e, heat); if (nearKf(py) < 0) addKeyframe(clamp(ht(py), 0.01, 30)); });

	function addKeyframe(t) {
		const kfs = patch.keyframes;
		if (t == null) {
			const cur = kfs[sel], nxt = kfs[sel + 1];
			t = nxt ? (cur.t + nxt.t) / 2 : cur.t + (kfs.length > 1 ? Math.max(0.1, (cur.t - kfs[sel - 1].t)) : 0.3);
		}
		t = +t.toFixed(3);
		if (kfs.some((k) => Math.abs(k.t - t) < 0.005)) return;
		// sample the current envelope at that time on the union of nearby points
		const [i, j] = D.kfSpan(kfs, t);
		const xs = [...new Set([...kfs[i].points, ...kfs[j].points].map((q) => q[0]))].sort((a, b) => a - b);
		const pts = xs.map((x) => [x, +D.envDb(patch, x, t).toFixed(1)]);
		kfs.push({ t, points: pts });
		kfs.sort((a, b) => a.t - b.t);
		sel = kfs.findIndex((k) => k.t === t);
		changed(); commit();
	}
	function deleteKeyframe() {
		if (patch.keyframes.length < 2 || sel === 0) return;
		patch.keyframes.splice(sel, 1);
		sel = Math.min(sel, patch.keyframes.length - 1);
		changed(); commit();
	}

	/* ======================================================================
	   Waveform + scope
	   ====================================================================== */
	function drawWave() {
		const cv = $('wave'), { g, w, h } = prep(cv);
		const t = barTime();
		const cyc = D.cycle(patch, D.hz(shownMidi), t, previewVel, 512, sr());
		let pk = 0.02;
		for (const v of cyc) pk = Math.max(pk, Math.abs(v));
		g.strokeStyle = C.grid; g.beginPath(); g.moveTo(0, h / 2 + 0.5); g.lineTo(w, h / 2 + 0.5); g.moveTo(w / 2 + 0.5, 0); g.lineTo(w / 2 + 0.5, h); g.stroke();
		g.strokeStyle = C.env; g.lineWidth = 2; g.lineJoin = 'round'; g.beginPath();
		for (let i = 0; i <= 1024; i++) {
			const v = cyc[i % 512] / pk, x = 4 + (i / 1024) * (w - 8), y = h / 2 - v * (h / 2 - 8);
			i ? g.lineTo(x, y) : g.moveTo(x, y);
		}
		g.stroke(); g.lineWidth = 1;
		$('waveSub').textContent = `two cycles of ${D.noteName(shownMidi)}` + (patch.keyframes.length > 1 ? ` at ${fmtT(t)}` : '');
	}
	let scopeBuf = null;
	function drawScope() {
		const cv = $('scope'), { g, w, h } = prep(cv);
		g.strokeStyle = C.grid; g.beginPath(); g.moveTo(0, h / 2 + 0.5); g.lineTo(w, h / 2 + 0.5); g.stroke();
		if (!engine.analyser) return;
		const an = engine.analyser;
		if (!scopeBuf || scopeBuf.length !== an.fftSize) scopeBuf = new Float32Array(an.fftSize);
		an.getFloatTimeDomainData(scopeBuf);
		const span = Math.min(scopeBuf.length / 2, Math.round((engine.ctx.sampleRate / D.hz(shownMidi)) * 3));
		let s0 = 0;
		for (let i = 1; i < scopeBuf.length - span; i++) if (scopeBuf[i - 1] < 0 && scopeBuf[i] >= 0) { s0 = i; break; }
		g.strokeStyle = C.fft; g.lineWidth = 1.5; g.beginPath();
		for (let i = 0; i < span; i++) {
			const x = (i / (span - 1)) * w, y = h / 2 - clamp(scopeBuf[s0 + i] / Math.max(0.05, engine.volume), -1.2, 1.2) * (h / 2 - 6);
			i ? g.lineTo(x, y) : g.moveTo(x, y);
		}
		g.stroke(); g.lineWidth = 1;
	}

	/* ======================================================================
	   Controls
	   ====================================================================== */
	function bindRange(id, outId, get, set, fmt) {
		const r = $(id);
		r.addEventListener('input', () => { set(+r.value); $(outId).textContent = fmt(+r.value); });
		r.addEventListener('change', () => commit());
		return () => { r.value = get(); $(outId).textContent = fmt(+r.value); };
	}
	const KT_HELP = (k) =>
		k >= 0.995 ? 'Tied to harmonic numbers: the same tone colour on every key.'
			: k <= 0.005 ? 'Fixed in hertz: like vowel formants or an instrument body.'
				: 'Partly fixed in hertz: the envelope moves ' + Math.round(k * 100) + '% as far as the note.';
	const syncers = [
		bindRange('ktRange', 'ktOut', () => Math.round(patch.keytrack * 100), (v) => { patch.keytrack = v / 100; $('ktHelp').textContent = KT_HELP(patch.keytrack); changed({ quiet: true }); }, (v) => v + '%'),
		bindRange('relRange', 'relOut', () => patch.release, (v) => { patch.release = v; changed({ quiet: true }); }, (v) => fmtT(v)),
		bindRange('pvRange', 'pvOut', () => previewVel, (v) => { previewVel = v; dirty = heatDirty = true; }, (v) => Math.round(v * 127) + ' / 127'),
		bindRange('vlRange', 'vlOut', () => patch.vel.level, (v) => { patch.vel.level = v; changed({ quiet: true }); }, (v) => v + ' dB at the softest'),
		bindRange('vbRange', 'vbOut', () => patch.vel.bright, (v) => { patch.vel.bright = v; changed({ quiet: true }); }, (v) => v + ' dB per octave at the softest'),
		bindRange('volRange', 'volOut', () => engine.volume, (v) => { engine.setVolume(v); save(); }, (v) => Math.round(v * 100) + '%'),
	];

	const srcSel = $('srcSel');
	for (const s of D.SOURCES) { const o = document.createElement('option'); o.value = s.id; o.textContent = s.name; srcSel.append(o); }
	srcSel.addEventListener('change', () => {
		const def = D.SOURCE_BY_ID[srcSel.value];
		patch.source = def.param ? { id: def.id, [def.param.key]: patch.source[def.param.key] ?? def.param.def } : { id: def.id };
		changed(); commit();
	});
	$('srcParam').addEventListener('input', () => {
		const def = D.SOURCE_BY_ID[patch.source.id];
		patch.source[def.param.key] = +$('srcParam').value;
		$('srcParamOut').textContent = fmtParam(def, +$('srcParam').value);
		changed({ quiet: true });
	});
	$('srcParam').addEventListener('change', () => commit());
	const fmtParam = (def, v) => (def.param.key === 'width' ? Math.round(v * 100) + '% (about 1/' + (1 / v).toFixed(1) + ')' : v);

	function updateControls() {
		if (!patch) return;
		syncers.forEach((f) => f());
		$('ktHelp').textContent = KT_HELP(patch.keytrack);
		$('patchName').value = patch.name;
		srcSel.value = patch.source.id;
		const def = D.SOURCE_BY_ID[patch.source.id];
		$('srcBlurb').textContent = def.blurb;
		$('srcParamRow').hidden = !def.param;
		if (def.param) {
			const r = $('srcParam');
			Object.assign(r, { min: def.param.min, max: def.param.max, step: def.param.step });
			r.value = patch.source[def.param.key];
			$('srcParamLabel').textContent = def.param.label;
			$('srcParamOut').textContent = fmtParam(def, +r.value);
		}
		const kfs = patch.keyframes, kf = kfs[sel];
		$('kfLabel').textContent = kfs.length > 1 ? `Editing keyframe ${sel + 1} of ${kfs.length} (at ${fmtT(kf.t)})` : 'One keyframe: the sound stays the same while held';
		$('kfTime').value = kf.t;
		$('kfTime').disabled = sel === 0;
		$('kfDel').disabled = sel === 0 || kfs.length < 2;
		$('kfPrev').disabled = sel === 0;
		$('kfNext').disabled = sel >= kfs.length - 1;
		$('heatHint').textContent = kfs.length > 1
			? 'Click a keyframe line to edit it above; drag it up or down to change its time; double-click empty space to add one there.'
			: 'Add a keyframe to make the spectrum change while the note sounds (attack, decay, a filter sweep…).';
		document.querySelectorAll('.seg button').forEach((b) => b.classList.toggle('on', b.dataset.tool === tool));
		dirty = true;
	}

	$('kfTime').addEventListener('change', () => {
		const kfs = patch.keyframes;
		if (sel === 0) return;
		const lo = kfs[sel - 1].t + 0.01, hi = sel < kfs.length - 1 ? kfs[sel + 1].t - 0.01 : 30;
		kfs[sel].t = +clamp(+$('kfTime').value || 0, lo, hi).toFixed(3);
		changed(); commit();
	});
	$('kfAdd').addEventListener('click', () => addKeyframe());
	$('kfDel').addEventListener('click', deleteKeyframe);
	$('kfPrev').addEventListener('click', () => { sel = Math.max(0, sel - 1); updateControls(); });
	$('kfNext').addEventListener('click', () => { sel = Math.min(patch.keyframes.length - 1, sel + 1); updateControls(); });
	$('flatBtn').addEventListener('click', () => { curKf().points = [[0, 0], [8, 0]]; changed(); commit(); });
	$('fftChk').addEventListener('change', () => { showFFT = $('fftChk').checked; dirty = true; });
	document.querySelectorAll('.seg button').forEach((b) => b.addEventListener('click', () => { tool = b.dataset.tool; updateControls(); }));
	$('patchName').addEventListener('input', () => { patch.name = $('patchName').value; save(); });
	$('patchName').addEventListener('change', () => commit());
	$('galleryBtn').addEventListener('click', showGallery);
	$('undoBtn').addEventListener('click', undo);
	$('redoBtn').addEventListener('click', redo);
	$('helpBtn').addEventListener('click', () => $('help').showModal());

	/* ---------------- files ---------------- */
	function download(blob, name) {
		const a = document.createElement('a');
		a.href = URL.createObjectURL(blob); a.download = name;
		document.body.append(a); a.click(); a.remove();
		setTimeout(() => URL.revokeObjectURL(a.href), 4000);
	}
	$('saveBtn').addEventListener('click', () => {
		const now = new Date().toISOString();
		const env = { format: 'happytheta', version: 1, tool: 'synth', meta: { title: patch.name, created: patch.created || now, modified: now }, data: patch };
		download(new Blob([JSON.stringify(env, null, 1)], { type: 'application/json' }), slug(patch.name) + '.synth.json');
	});
	$('openBtn').addEventListener('click', () => $('fileIn').click());
	$('fileIn').addEventListener('change', async () => {
		const f = $('fileIn').files[0];
		$('fileIn').value = '';
		if (!f) return;
		try {
			const j = JSON.parse(await f.text());
			const p = j && j.format === 'happytheta' ? (j.tool === 'synth' ? j.data : null) : j;
			if (!p || !Array.isArray(p.keyframes)) throw new Error('This file is not a Theta Synth patch.');
			pick(Object.assign(D.sanitize(p), { name: p.name || f.name.replace(/\.synth\.json$|\.json$/i, '') }));
		} catch (err) { alert('Could not open that file. ' + (err.message || '')); }
	});
	$('wavBtn').addEventListener('click', async () => {
		const b = $('wavBtn'); b.disabled = true; b.textContent = 'Rendering…';
		try {
			const hold = Math.max(1, tLast() + 0.6), rate = 44100;
			const data = await window.SynthEngine.render(patch, shownMidi, previewVel, hold, rate);
			download(A.wavBlob(data, rate), `${slug(patch.name)}-${D.noteName(shownMidi).replace('♯', 's')}.wav`);
		} catch (err) { alert('Could not render: ' + err.message); }
		b.disabled = false; b.textContent = 'WAV';
	});

	/* ======================================================================
	   Keyboard
	   ====================================================================== */
	const kb = $('keyboard');
	const BLACK = new Set([1, 3, 6, 8, 10]);
	const LOW = ['KeyZ', 'KeyS', 'KeyX', 'KeyD', 'KeyC', 'KeyV', 'KeyG', 'KeyB', 'KeyH', 'KeyN', 'KeyJ', 'KeyM', 'Comma', 'KeyL', 'Period', 'Semicolon', 'Slash'];
	const HIGH = ['KeyQ', 'Digit2', 'KeyW', 'Digit3', 'KeyE', 'KeyR', 'Digit5', 'KeyT', 'Digit6', 'KeyY', 'Digit7', 'KeyU', 'KeyI', 'Digit9', 'KeyO', 'Digit0', 'KeyP', 'BracketLeft', 'Equal', 'BracketRight'];
	const CODE_LABEL = (c) => c.replace(/^Key|^Digit/, '').replace('Comma', ',').replace('Period', '.').replace('Semicolon', ';').replace('Slash', '/').replace('BracketLeft', '[').replace('BracketRight', ']').replace('Equal', '=');
	const keyEls = new Map();
	const held = new Map(); // source -> midi

	function octaves() { return window.innerWidth < 700 ? 2 : window.innerWidth < 1100 ? 3 : 4; }
	function buildKeyboard() {
		kb.replaceChildren(); keyEls.clear();
		const nOct = octaves(), lo = kbBase, hi = kbBase + 12 * nOct;
		const whites = [];
		for (let m = lo; m <= hi; m++) if (!BLACK.has(m % 12)) whites.push(m);
		const labels = new Map();
		LOW.forEach((c, i) => labels.set(kbBase + i, CODE_LABEL(c)));
		HIGH.forEach((c, i) => { if (!labels.has(kbBase + 12 + i)) labels.set(kbBase + 12 + i, CODE_LABEL(c)); });
		for (let m = lo; m <= hi; m++) {
			const el = document.createElement('div');
			const black = BLACK.has(m % 12);
			el.className = 'key' + (black ? ' black' : '');
			el.dataset.midi = m;
			if (labels.get(m)) { const lbl = document.createElement('span'); lbl.className = 'lbl'; lbl.textContent = labels.get(m); el.append(lbl); }
			if (m % 12 === 0) { const nm = document.createElement('span'); nm.className = 'nm'; nm.textContent = D.noteName(m); el.append(nm); }
			if (black) {
				const wi = whites.findIndex((x) => x > m);
				el.style.left = `calc(${(wi / whites.length) * 100}% - ${(0.3 / whites.length) * 100}%)`;
				el.style.width = `${(0.6 / whites.length) * 100}%`;
			}
			kb.append(el); keyEls.set(m, el);
		}
		$('octLabel').textContent = `${D.noteName(lo)}–${D.noteName(hi)}`;
		paintKeys();
	}
	function paintKeys() {
		const on = new Set([...engine.byMidi.keys(), ...engine.pedalHeld, ...held.values()]);
		for (const [m, el] of keyEls) { el.classList.toggle('on', on.has(m)); el.classList.toggle('shown', m === shownMidi); }
	}
	engine.onchange = () => { paintKeys(); lastSound = performance.now(); };

	function play(source, midi, vel) {
		const prev = held.get(source);
		if (prev === midi) return;
		if (prev != null) stop(source);
		held.set(source, midi);
		shownMidi = midi; previewVel = vel;
		syncers[2]();
		dirty = heatDirty = true;
		paintKeys();
		engine.ensure().then(() => {
			setAudioStatus();
			if (held.get(source) === midi) engine.noteOn(midi, vel);
			lastSound = performance.now();
		}).catch((e) => { $('audioStatus').textContent = 'Sound could not start: ' + e.message; });
	}
	function stop(source) {
		const m = held.get(source);
		if (m == null) return;
		held.delete(source);
		if ([...held.values()].includes(m)) return;
		engine.noteOff(m);
		paintKeys();
	}
	function setAudioStatus() {
		if (engine.ctx) $('audioStatus').textContent = `Sound on · ${engine.ctx.sampleRate / 1000} kHz`;
	}

	function keyFromPoint(x, y) {
		const el = document.elementFromPoint(x, y);
		const k = el && el.closest && el.closest('.key');
		return k && kb.contains(k) ? k : null;
	}
	function velFrom(el, y) {
		const r = el.getBoundingClientRect();
		return clamp(0.25 + 0.75 * ((y - r.top) / r.height), 0.1, 1);
	}
	kb.addEventListener('pointerdown', (e) => {
		const k = keyFromPoint(e.clientX, e.clientY);
		if (!k) return;
		e.preventDefault();
		kb.setPointerCapture(e.pointerId);
		play('ptr' + e.pointerId, +k.dataset.midi, velFrom(k, e.clientY));
	});
	kb.addEventListener('pointermove', (e) => {
		if (!held.has('ptr' + e.pointerId)) return;
		const k = keyFromPoint(e.clientX, e.clientY);
		if (k && +k.dataset.midi !== held.get('ptr' + e.pointerId)) play('ptr' + e.pointerId, +k.dataset.midi, velFrom(k, e.clientY));
	});
	const ptrUp = (e) => stop('ptr' + e.pointerId);
	kb.addEventListener('pointerup', ptrUp);
	kb.addEventListener('pointercancel', ptrUp);

	function shiftOct(d) {
		kbBase = clamp(kbBase + 12 * d, 24, 96 - 12 * octaves());
		buildKeyboard(); save();
	}
	$('octDown').addEventListener('click', () => shiftOct(-1));
	$('octUp').addEventListener('click', () => shiftOct(1));

	const typing = (t) => t && (t.isContentEditable || /^(TEXTAREA|SELECT)$/.test(t.tagName) || (t.tagName === 'INPUT' && !/^(range|checkbox|button)$/.test(t.type)));
	document.addEventListener('keydown', (e) => {
		if ($('help').open) return;
		if ((e.ctrlKey || e.metaKey) && !typing(e.target)) {
			const k = e.key.toLowerCase();
			if (k === 'z' && !e.shiftKey) { e.preventDefault(); undo(); return; }
			if (k === 'y' || (k === 'z' && e.shiftKey)) { e.preventDefault(); redo(); return; }
			return;
		}
		if (e.altKey || e.metaKey || e.ctrlKey || typing(e.target) || $('editor').hidden && $('gallery').hidden) return;
		if (e.code === 'Escape') { engine.allOff(); held.clear(); paintKeys(); return; }
		if (e.target.type === 'range' && /^Arrow/.test(e.code)) return;
		if (e.code === 'ArrowLeft') { e.preventDefault(); shiftOct(-1); return; }
		if (e.code === 'ArrowRight') { e.preventDefault(); shiftOct(1); return; }
		if (e.code === 'Space') { e.preventDefault(); if (!e.repeat) { engine.setPedal(true); } return; }
		let i = LOW.indexOf(e.code), m = null;
		if (i >= 0) m = kbBase + i;
		else if ((i = HIGH.indexOf(e.code)) >= 0) m = kbBase + 12 + i;
		if (m == null) return;
		e.preventDefault();
		if (e.repeat) return;
		play('key:' + e.code, m, +$('pvRange').value);
	});
	document.addEventListener('keyup', (e) => {
		if (e.code === 'Space') { engine.setPedal(false); paintKeys(); return; }
		if (held.has('key:' + e.code)) stop('key:' + e.code);
	});
	window.addEventListener('blur', () => { for (const s of [...held.keys()]) if (s.startsWith('key:')) stop(s); engine.setPedal(false); });

	$('midiBtn').addEventListener('click', async () => {
		try {
			await A.connectMidi({
				on: (m, v) => play('midi:' + m, m, v),
				off: (m) => { if (held.has('midi:' + m)) stop('midi:' + m); },
				pedal: (on) => { engine.setPedal(on); paintKeys(); },
				allOff: () => engine.allOff(),
				devices: (names) => { $('midiStatus').textContent = names.length ? 'Listening to: ' + names.join(', ') : 'No MIDI keyboard found. Plug one in; it will connect by itself.'; },
			});
			$('midiBtn').hidden = true;
		} catch (err) { $('midiStatus').textContent = err.message || 'MIDI access was refused.'; }
	});

	/* ======================================================================
	   Loop + start
	   ====================================================================== */
	function loop() {
		if (patch && !$('editor').hidden) {
			const sounding = engine.voices.size > 0 || performance.now() - lastSound < 700;
			if (engine.voices.size) lastSound = performance.now();
			if (dirty || sounding) { drawSpec(); drawHeat(); drawWave(); }
			if (engine.analyser) drawScope();
			dirty = false;
		}
		requestAnimationFrame(loop);
	}

	matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { readColors(); if (!$('gallery').hidden) buildGallery(); });
	let rsT = 0;
	window.addEventListener('resize', () => { clearTimeout(rsT); rsT = setTimeout(() => { dirty = heatDirty = true; buildKeyboard(); }, 120); });

	function start() {
		readColors();
		const st = loadStore();
		if (st) {
			patch = D.sanitize(st.patch);
			if (Number.isFinite(st.kbBase)) kbBase = clamp(st.kbBase, 24, 84);
			if (Number.isFinite(st.volume)) engine.volume = clamp(st.volume, 0, 1);
			snap = JSON.stringify(patch);
			engine.setPatch(patch);
		}
		buildKeyboard();
		updateUndo();
		showGallery();
		if (patch) updateControls();
		$('volRange').value = engine.volume; $('volOut').textContent = Math.round(engine.volume * 100) + '%';
		requestAnimationFrame(loop);
		window.ThetaSynth = { get patch() { return patch; }, engine, pick, showEditor, showGallery, get sel() { return sel; }, set sel(v) { sel = v; updateControls(); } };
	}
	start();
})();
