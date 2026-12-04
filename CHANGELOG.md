# Changelog

All notable milestones completed across the 10-phase SoundForge 1.0.0 release roadmap.

## [1.0.0] - 2026-12-04

### Added
- **Engine Lifecycle & Workspace Portability (Phases 1–3)**: Context capability detection, structured error ring buffer, LRU audio memory budgeting, safe node graph tracking, schema migrations, atomic saves, missing-media relinking, SHA-256 asset dedup, non-destructive timeline move/trim/crossfade, and automation interpolation.
- **Recording & Non-Destructive DSP (Phases 4–5)**: Mic permission/device selection, monitoring latency compensation, punch-in/out windowing, take comping, 5 fade curves, Peak/RMS/LUFS normalization, hysteresis noise gate, Mid/Side processing, STFT spectral selection, and bounded DSP history.
- **Mixer Routing, Synth & Sequencer (Phases 6–8)**: Submix/aux buses, parametric EQ, sidechain compression, PDC latency compensation, cycle-checked routing DAG, binary SMF MIDI I/O, voice-stealing allocator, v2 beat schemas, step probability/ratchets, choke groups, sample license compliance gates, and inverted library search index.
- **Analysis, Mastering, Export & QA (Phases 9–10)**: Coherent-gain FFT windows, Linear/Log/Mel spectrograms, 4x/8x true-peak `dBTP` oversampling, BS.1770 K-weighted LUFS + LRA metering, streaming/broadcast target presets, level-matched A/B bypass toggle, queued export jobs, 16/24/32-bit TPDF dither, FFmpeg transcoding checks, SHA-256 export verification, shared Python Flask/Django schemas & upload/endpoint guards, Python-vs-TS cross-runtime DSP parity tests, `/health` + `/version` endpoints across Express/Flask/Django, pinned `requirements.txt`, Playwright E2E specs, performance benchmarks, and CI matrix workflows.
