# SoundForge v1.0.0 User Guide

Welcome to **SoundForge**, a database-free, local-first browser Digital Audio Workstation (DAW) powered by Web Audio API, Express local workspace storage (`SoundForgeProjects/`), and optional Python Flask/Django offline audio services.

## 1. Workspace & Project Storage

Projects live strictly as human-readable local files under `SoundForgeProjects/<ProjectId>/`:

- `project.json` — current session state (tracks, clips, MIDI patterns, mixer routing, automation lanes, master bus)
- `project.backup.json` & immutable restore snapshots — automatic fallback and versioned backup points
- `audio/` — imported or recorded WAV/MP3/OGG/FLAC/WebM assets tracked in `media-index.json`
- `exports/` — rendered WAV/MP3/FLAC/OGG masters paired with `.export-meta.json` SHA-256 integrity records

No SQL or external database is required.

## 2. Core Studio Modules

1. **Arrangement & Timeline**: Snap-to-grid editing, clip split/trim/fade/crossfade, track automation curves, and loop region transport.
2. **Recording Studio**: Input device enumeration, sample-rate/codec negotiation, low-latency software monitoring toggle, punch-in/out windowing, count-in metronome, take comping, and interruption recovery.
3. **Waveform Editor & Offline DSP**: Non-destructive preview/commit pipeline for Linear/Log/S-Curve/Exponential fades, splice de-clicking, Peak/RMS/LUFS normalization with peak ceiling, hysteresis noise gate, Mid/Side matrixing, STFT spectral selection, and bounded Undo/Redo history.
4. **Mixer & Routing Matrix**: Master, submix, and aux return buses, pre/post-fader sends, reorderable insert chains with bypass keyframes, 5-band parametric EQ, soft-knee sidechain compression, equal-power automated pan/volume, PPM meters, sample-accurate Plugin Delay Compensation (PDC), and cycle detection.
5. **Virtual Synth & MIDI Roll**: Polyphonic oscillator synth, Standard MIDI File (Format 0/1) encoder/decoder, snap/swing quantization, velocity ramp/humanize, CC sustain/mod tracking, modulation matrix, configurable voice stealing, and CPU telemetry.
6. **Beat Maker & Sound Library**: Versioned pattern schemas (`v2`), per-step probability & ratchets, swing + seeded humanization, pad kit remapping & hi-hat choke groups, waveform peak previews, non-overlapping audition queue, license/commercial-export gating, and inverted token/BPM/key search index.
7. **Analysis Lab**: Calibrated FFT windows (Rectangular, Hann, Hamming, Blackman-Harris, Flat-Top), Linear/Log/Mel spectrogram scaling, 4x/8x Lanczos true-peak (`dBTP`) oversampling, ITU-R BS.1770 K-weighted integrated LUFS & LRA metering, and streaming/broadcast target presets (`-14`, `-16`, `-23`, `-9 LUFS`).
8. **Mastering & Export Studio**: Level-matched A/B mastering bypass comparison, bounded sequential export queue with cancellation & progress reporting, 16/24/32-bit WAV output with TPDF/noise-shaped dithering, hardened FFmpeg transcoding (MP3/FLAC/OGG), and SHA-256 export integrity validation.

## 3. Running Quality & Parity Suites

```bash
# Node audio & service unit tests
npm test

# TypeScript static analysis
npm run lint

# Vite production build
npm run build

# Python backend validation, security hygiene & Python-vs-TS DSP parity suite
pytest -v python_backend/tests/

# Optional Playwright browser critical-path suite
npm run test:e2e
```
