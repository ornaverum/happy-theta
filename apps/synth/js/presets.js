/* Theta Synth — starting points for the gallery. */
(function (root) {
	'use strict';
	const D = root.SynthDSP;
	const X = (h) => +Math.log2(h / D.FREF).toFixed(3); // x of a fixed frequency (keytrack 0)

	function patch(o) {
		return Object.assign(D.defaultPatch(), o);
	}

	// Plain waveforms: the source with a flat envelope.
	const WAVES = D.SOURCES.map((s) =>
		patch({
			id: 'wave-' + s.id,
			name: s.name,
			blurb: s.blurb,
			source: s.param ? { id: s.id, [s.param.key]: s.param.def } : { id: s.id },
			release: 0.2,
		})
	);

	const INSTRUMENTS = [
		patch({
			id: 'vowel-ah', name: 'Voice “ah”',
			blurb: 'Formant peaks fixed in hertz (keytrack 0%), so every note says “ah”.',
			source: { id: 'saw' }, keytrack: 0, release: 0.3,
			keyframes: [
				{ t: 0, points: [[-3, -60], [0.2, -60], [0.6, -26], [X(730), 0], [1.78, -9], [X(1090), -4], [2.6, -22], [X(2440), -12], [3.5, -26], [X(3400), -22], [4.3, -50], [8, -70]] },
				{ t: 0.08, points: [[-3, -30], [0.6, -20], [X(730), 6], [1.78, -3], [X(1090), 2], [2.6, -16], [X(2440), -6], [3.5, -20], [X(3400), -16], [4.3, -44], [8, -64]] },
			],
		}),
		patch({
			id: 'vowel-ee', name: 'Voice “ee”',
			blurb: 'Same voice, different formants: a low F1 and a high F2.',
			source: { id: 'saw' }, keytrack: 0, release: 0.3,
			keyframes: [
				{ t: 0, points: [[-3, -60], [8, -80]] },
				{ t: 0.08, points: [[-3, -20], [X(270), 6], [0.9, -14], [1.9, -30], [X(2290), -2], [3.33, -10], [X(3010), -4], [4.1, -34], [8, -64]] },
			],
		}),
		patch({
			id: 'pluck', name: 'Pluck',
			blurb: 'Starts bright, then the high harmonics die away first, like a plucked string.',
			source: { id: 'saw' }, keytrack: 0.7, release: 0.3,
			keyframes: [
				{ t: 0, points: [[0, 4], [8, -4]] },
				{ t: 0.15, points: [[0, 0], [2.5, -10], [5, -40], [8, -60]] },
				{ t: 0.8, points: [[0, -12], [1.5, -22], [3.5, -58], [8, -80]] },
				{ t: 2.5, points: [[0, -40], [1, -60], [3, -80], [8, -80]] },
			],
		}),
		patch({
			id: 'brass', name: 'Brass swell',
			blurb: 'Dark and quiet at first, then the upper harmonics bloom in.',
			source: { id: 'saw' }, keytrack: 0.8, release: 0.2,
			keyframes: [
				{ t: 0, points: [[0, -50], [8, -80]] },
				{ t: 0.06, points: [[0, -12], [2, -26], [4, -55], [8, -75]] },
				{ t: 0.3, points: [[0, 2], [3, -2], [5, -22], [8, -45]] },
				{ t: 0.7, points: [[0, 0], [2.5, -5], [4.5, -30], [8, -55]] },
			],
		}),
		patch({
			id: 'pad', name: 'Soft pad',
			blurb: 'A slow fade-in that opens up gently.',
			source: { id: 'saw' }, keytrack: 1, release: 1.2,
			keyframes: [
				{ t: 0, points: [[0, -60], [8, -80]] },
				{ t: 0.9, points: [[0, -4], [1.5, -7], [3, -32], [8, -64]] },
				{ t: 2.2, points: [[0, -4], [2.5, -10], [4, -36], [8, -64]] },
			],
		}),
		patch({
			id: 'clarinet', name: 'Clarinet-ish',
			blurb: 'A square wave (odd harmonics) with the top rolled off.',
			source: { id: 'square' }, keytrack: 0.4, release: 0.15,
			keyframes: [
				{ t: 0, points: [[0, -40], [8, -80]] },
				{ t: 0.05, points: [[0, 0], [2.6, -2], [3.6, -24], [8, -70]] },
			],
		}),
		patch({
			id: 'organ', name: 'Organ',
			blurb: 'Drawbar harmonics, instant on, steady while held.',
			source: { id: 'organ' }, keytrack: 1, release: 0.08,
			keyframes: [{ t: 0, points: [[0, 0], [8, 0]] }],
		}),
		patch({
			id: 'wah', name: 'Wah sweep',
			blurb: 'A resonant peak that sweeps up and back down.',
			source: { id: 'saw' }, keytrack: 0.5, release: 0.25,
			keyframes: [
				{ t: 0, points: [[0, -20], [0.7, -8], [1, 6], [1.5, -26], [8, -70]] },
				{ t: 0.6, points: [[0, -24], [2.3, -18], [3, 6], [3.6, -30], [8, -70]] },
				{ t: 1.3, points: [[0, -16], [1.2, -10], [1.7, 4], [2.3, -26], [8, -70]] },
			],
		}),
	];

	root.SynthPresets = { WAVES, INSTRUMENTS, all: () => WAVES.concat(INSTRUMENTS) };
})(typeof globalThis !== 'undefined' ? globalThis : this);
