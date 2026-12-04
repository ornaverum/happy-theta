/* Theta Synth — audio engine: an AudioWorklet that plays wavetable frames
 * (built by SynthDSP.buildFrames) with crossfades between frames, plus note
 * management, MIDI and offline rendering to WAV. */
(function (root) {
	'use strict';
	const D = root.SynthDSP;

	// The worklet is inlined and loaded from a Blob URL so the app also works
	// when index.html is opened straight from disk.
	const WORKLET_SRC = `
class SpectralVoices extends AudioWorkletProcessor {
	constructor(options) {
		super();
		this.v = new Map();
		this.port.onmessage = (e) => this.onMsg(e.data);
		const po = options && options.processorOptions;
		if (po && po.note) this.onMsg(Object.assign({ type: 'on' }, po.note));
	}
	onMsg(m) {
		if (m.type === 'on') {
			this.v.set(m.id, { tab: m.table, N: m.N, F: m.F, dt: m.dt, inc: m.inc, ph: 0, t: 0, g: m.gain || 1,
				rel: false, rg: 1, rm: 1, left: 0, offAt: m.offAt != null ? m.offAt : -1, release: m.release || 0.2 });
		} else if (m.type === 'update') {
			const x = this.v.get(m.id);
			if (x) { x.tab = m.table; x.N = m.N; x.F = m.F; x.dt = m.dt; }
		} else if (m.type === 'off') {
			const x = this.v.get(m.id);
			if (x) this.release(x, m.release);
		} else if (m.type === 'allOff') {
			for (const x of this.v.values()) this.release(x, 0.03);
		}
	}
	release(x, secs) {
		if (x.rel) return;
		const n = Math.max(1, secs * sampleRate);
		x.rel = true; x.rm = Math.pow(10, -3.5 / n); x.left = n; // 70 dB down over the release time
	}
	process(_, outputs) {
		const out = outputs[0], L = out[0], len = L.length, dtS = 1 / sampleRate, ATT = 0.003;
		for (const [id, x] of this.v) {
			if (x.offAt >= 0 && x.t >= x.offAt) { this.release(x, x.release); x.offAt = -1; }
			const N = x.N, mask = N - 1, tab = x.tab, last = x.F - 1;
			for (let i = 0; i < len; i++) {
				let fp = last > 0 ? x.t / x.dt : 0;
				if (fp > last) fp = last;
				const i0 = fp | 0, fr = fp - i0, i1 = i0 < last ? i0 + 1 : i0;
				const p = x.ph * N, k = p | 0, pf = p - k, k1 = (k + 1) & mask;
				const b0 = i0 * N, b1 = i1 * N;
				const s0 = tab[b0 + k] + pf * (tab[b0 + k1] - tab[b0 + k]);
				const s1 = tab[b1 + k] + pf * (tab[b1 + k1] - tab[b1 + k]);
				let s = s0 + fr * (s1 - s0);
				if (x.t < ATT) s *= x.t / ATT;
				if (x.rel) { s *= x.rg; x.rg *= x.rm; x.left--; }
				L[i] += s * x.g;
				x.ph += x.inc;
				if (x.ph >= 1) x.ph -= 1;
				x.t += dtS;
			}
			if (x.rel && x.left <= 0) { this.v.delete(id); this.port.postMessage({ type: 'ended', id }); }
		}
		for (let c = 1; c < out.length; c++) out[c].set(L);
		return true;
	}
}
registerProcessor('spectral-voices', SpectralVoices);
`;
	let moduleUrl = null;
	const getModuleUrl = () => moduleUrl || (moduleUrl = URL.createObjectURL(new Blob([WORKLET_SRC], { type: 'text/javascript' })));

	/** Frames for one note, scaled down if a single note would clip. */
	function noteFrames(patch, f0, vel, sr) {
		const fr = D.buildFrames(patch, f0, vel, sr);
		let pk = 0;
		for (let i = 0; i < fr.table.length; i++) { const a = Math.abs(fr.table[i]); if (a > pk) pk = a; }
		if (pk > 0.9) { const s = 0.9 / pk; for (let i = 0; i < fr.table.length; i++) fr.table[i] *= s; }
		return fr;
	}

	const MAX_VOICES = 24;

	class Engine {
		constructor() {
			this.ctx = null; this.node = null; this.analyser = null; this.master = null;
			this.patch = D.defaultPatch();
			this.voices = new Map(); // id -> {id, midi, vel, f0, start, released}
			this.byMidi = new Map(); // midi -> id (sounding, not released)
			this.nextId = 1;
			this.pedal = false; this.pedalHeld = new Set();
			this.volume = 0.7;
			this.onchange = null; // called when the set of sounding notes changes
			this._starting = null;
			this._refreshT = 0; this._refreshPending = false;
		}
		get running() { return !!(this.ctx && this.node && this.ctx.state === 'running'); }

		ensure() {
			if (this.node) return this.ctx.state === 'running' ? Promise.resolve() : this.ctx.resume();
			if (this._starting) return this._starting;
			this._starting = (async () => {
				const ctx = new (root.AudioContext || root.webkitAudioContext)({ latencyHint: 'interactive' });
				await ctx.audioWorklet.addModule(getModuleUrl());
				const node = new AudioWorkletNode(ctx, 'spectral-voices', { numberOfInputs: 0, outputChannelCount: [2] });
				const master = ctx.createGain(); master.gain.value = this.volume;
				const analyser = ctx.createAnalyser(); analyser.fftSize = 8192; analyser.smoothingTimeConstant = 0.6;
				const comp = ctx.createDynamicsCompressor();
				comp.threshold.value = -6; comp.knee.value = 6; comp.ratio.value = 12; comp.attack.value = 0.003; comp.release.value = 0.15;
				node.connect(master); master.connect(analyser); master.connect(comp); comp.connect(ctx.destination);
				node.port.onmessage = (e) => { if (e.data.type === 'ended') { this.voices.delete(e.data.id); this._changed(); } };
				Object.assign(this, { ctx, node, master, analyser });
				if (ctx.state !== 'running') await ctx.resume();
			})();
			return this._starting;
		}

		setVolume(v) { this.volume = v; if (this.master) this.master.gain.setTargetAtTime(v, this.ctx.currentTime, 0.02); }
		setPatch(p) { this.patch = p; }

		noteOn(midi, vel) {
			if (!this.node) return null;
			this._release(midi);
			this.pedalHeld.delete(midi);
			// voice stealing: release the oldest if there are too many
			const live = [...this.voices.values()].filter((v) => !v.released);
			if (live.length >= MAX_VOICES) this._releaseId(live[0].id, 0.03);
			const f0 = D.hz(midi), sr = this.ctx.sampleRate, id = this.nextId++;
			const fr = noteFrames(this.patch, f0, vel, sr);
			this.node.port.postMessage({ type: 'on', id, table: fr.table, N: fr.N, F: fr.F, dt: fr.dt, inc: f0 / sr }, [fr.table.buffer]);
			this.voices.set(id, { id, midi, vel, f0, start: this.ctx.currentTime, released: false });
			this.byMidi.set(midi, id);
			this._changed();
			return id;
		}
		noteOff(midi) {
			if (this.pedal && this.byMidi.has(midi)) { this.pedalHeld.add(midi); return; }
			this._release(midi);
		}
		setPedal(on) {
			this.pedal = on;
			if (!on) { for (const m of this.pedalHeld) this._release(m); this.pedalHeld.clear(); }
		}
		allOff() {
			if (this.node) this.node.port.postMessage({ type: 'allOff' });
			for (const v of this.voices.values()) v.released = true;
			this.byMidi.clear(); this.pedalHeld.clear(); this._changed();
		}
		_release(midi) {
			const id = this.byMidi.get(midi);
			if (id == null) return;
			this.byMidi.delete(midi);
			this._releaseId(id, this.patch.release);
		}
		_releaseId(id, secs) {
			const v = this.voices.get(id);
			if (!v || v.released) return;
			v.released = true;
			this.node.port.postMessage({ type: 'off', id, release: secs });
			for (const [m, i] of this.byMidi) if (i === id) this.byMidi.delete(m);
			this._changed();
		}
		_changed() { if (this.onchange) this.onchange(); }

		/** Rebuild the frames of every held note after an edit (throttled). */
		refresh() {
			if (!this.node) return;
			const now = performance.now();
			if (now - this._refreshT < 50) {
				if (!this._refreshPending) { this._refreshPending = true; setTimeout(() => { this._refreshPending = false; this.refresh(); }, 55); }
				return;
			}
			this._refreshT = now;
			const sr = this.ctx.sampleRate;
			for (const v of this.voices.values()) {
				if (v.released) continue;
				const fr = noteFrames(this.patch, v.f0, v.vel, sr);
				this.node.port.postMessage({ type: 'update', id: v.id, table: fr.table, N: fr.N, F: fr.F, dt: fr.dt }, [fr.table.buffer]);
			}
		}

		/** Most recent sounding voice (for the playhead). */
		latest() {
			let best = null;
			for (const v of this.voices.values()) if (!best || v.start > best.start) best = v;
			return best;
		}
		now() { return this.ctx ? this.ctx.currentTime : 0; }

		/** Render one note offline. Returns Float32Array samples. */
		static async render(patch, midi, vel, holdSecs, sr) {
			sr = sr || 44100;
			const dur = holdSecs + patch.release + 0.05;
			const oc = new OfflineAudioContext(1, Math.ceil(dur * sr), sr);
			await oc.audioWorklet.addModule(getModuleUrl());
			const f0 = D.hz(midi), fr = noteFrames(patch, f0, vel, sr);
			const node = new AudioWorkletNode(oc, 'spectral-voices', {
				numberOfInputs: 0, outputChannelCount: [1],
				processorOptions: { note: { id: 1, table: fr.table, N: fr.N, F: fr.F, dt: fr.dt, inc: f0 / sr, offAt: holdSecs, release: patch.release } },
			});
			node.connect(oc.destination);
			const buf = await oc.startRendering();
			return buf.getChannelData(0);
		}
	}

	function wavBlob(samples, sr) {
		let pk = 0;
		for (const s of samples) pk = Math.max(pk, Math.abs(s));
		const g = pk > 0 ? 0.89 / pk : 1;
		const n = samples.length, buf = new ArrayBuffer(44 + n * 2), dv = new DataView(buf);
		const str = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
		str(0, 'RIFF'); dv.setUint32(4, 36 + n * 2, true); str(8, 'WAVE'); str(12, 'fmt ');
		dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
		dv.setUint32(24, sr, true); dv.setUint32(28, sr * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
		str(36, 'data'); dv.setUint32(40, n * 2, true);
		for (let i = 0; i < n; i++) dv.setInt16(44 + i * 2, Math.max(-1, Math.min(1, samples[i] * g)) * 32767, true);
		return new Blob([buf], { type: 'audio/wav' });
	}

	/** Web MIDI: calls handlers for note on/off and the sustain pedal. */
	async function connectMidi(h) {
		if (!navigator.requestMIDIAccess) throw new Error('This browser has no Web MIDI (try Chrome or Edge).');
		const access = await navigator.requestMIDIAccess();
		const hook = () => {
			const names = [];
			for (const input of access.inputs.values()) {
				names.push(input.name);
				input.onmidimessage = (e) => {
					const [st, a, b] = e.data, cmd = st & 0xf0;
					if (cmd === 0x90 && b > 0) h.on(a, b / 127);
					else if (cmd === 0x80 || (cmd === 0x90 && b === 0)) h.off(a);
					else if (cmd === 0xb0 && a === 64) h.pedal(b >= 64);
					else if (cmd === 0xb0 && (a === 123 || a === 120)) h.allOff && h.allOff();
				};
			}
			h.devices && h.devices(names);
		};
		access.onstatechange = hook;
		hook();
		return access;
	}

	root.SynthEngine = Engine;
	root.SynthAudio = { wavBlob, connectMidi, noteFrames };
})(typeof globalThis !== 'undefined' ? globalThis : this);
