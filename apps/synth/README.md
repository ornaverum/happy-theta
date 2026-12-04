# Theta Synth

A spectral (inverse-FFT) synthesizer. Pick a starting sound, reshape its
harmonic spectrum with an envelope, and make that envelope change over time.

**Run it:** open `index.html` in Chrome, Edge, Firefox or Safari, straight from
disk or from any static server (it lives in `apps/synth/`). No build step. The
audio worklet is inlined as a Blob URL, so `file://` works too.

## The model
- **Source**: amplitude and phase for each harmonic n (saw 1/n, square odd 1/n,
  triangle odd 1/n², pulse, buzz = all equal, organ drawbars, sine). Defined
  by harmonic number, so it is the same on every note.
- **Envelope**: gain in dB against x in octaves. For C4, x = log2(n).
- **Keytrack k** ("Envelope follows the note"): x(n, f0) = log2(n) + (1 − k)·log2(f0 / C4).
  k = 100%: the envelope is tied to harmonic numbers (same tone colour on every key).
  k = 0%: fixed in hertz (formants, body resonances).
- **Keyframes**: one envelope curve per time; gain between them is interpolated
  in dB. The last keyframe is held while the key is down; then **Release** fades
  the note 70 dB over the release time.
- **Velocity**: soft notes drop by "quieter by" dB and tilt down by "darker by"
  dB/octave (both scaled by 1 − velocity).

## Synthesis
For each note, `SynthDSP.buildFrames` makes one single-cycle wavetable per 20 ms
frame (at most 160 frames) by inverse FFT of that frame's harmonics. Only
harmonics below 0.45 × sample rate are included, so there is no aliasing. The
worklet (`engine.js`) loops the cycle at the note's pitch and crossfades
between frames. Editing while a note is held rebuilds its frames (throttled to
about 20 per second).

The "Measured FFT" line is a live AnalyserNode FFT of the output, calibrated
(Blackman window: +13.56 dB, minus master volume) so it should sit on the bars.

## Files
- `js/dsp.js`: FFT, sources, envelope maths, frame building (also runs in Node)
- `js/presets.js`: gallery patches
- `js/engine.js`: AudioWorklet voices, voice stealing (24), sustain pedal, Web MIDI, offline render + WAV
- `js/app.js`: gallery, spectrum editor, spectrogram/keyframe editor, keyboard
- Save format: `name.synth.json`, the usual HappyTheta envelope
  `{format:"happytheta", version:1, tool:"synth", meta, data: patch}`.
  Autosave: localStorage `ht-synth-v1`.

## Keys
Z row = lower octave (black keys S D G H J), Q row = upper octave, ←/→ octave,
Space sustain, Esc all off, Ctrl+Z / Ctrl+Y undo/redo. Mouse: lower on a key = louder.

## Tests
`node tests/dsp-test.js`: inverse-FFT cycles vs direct sums of sines, keytrack, band limit, presets.

## Not yet
Inharmonic partials (bells, drums), noise, per-keyframe velocity layers,
pitch bend, stereo/effects.
