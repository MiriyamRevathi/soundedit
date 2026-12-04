# SoundForge — Audio Production Studio

SoundForge is a local-first browser Digital Audio Workstation (DAW) with zero database dependencies, local project folder storage (`SoundForgeProjects/`), a real-time Web Audio API multitrack engine, and an optional Python (Django + Flask) offline audio processing and analysis service.

## Features

1. **Audio Dashboard & Project Manager**: Create, rename, duplicate, open, delete, and archive local projects (`project.json`, `project.backup.json`, `audio/`, `exports/`, `assets/`).
2. **Multitrack Timeline Editor**: Add/delete tracks, import WAV/MP3/OGG/FLAC/WebM audio, view real decoded waveforms, drag-move clips, trim clip edges, split, duplicate, snap-to-grid, zoom, loop regions, and mute/solo/arm tracks.
3. **Audio Recording Studio**: Live microphone capture via Web Audio & `MediaRecorder`, real-time oscilloscope and level metering, pause/resume, take preview, and local 16-bit PCM WAV export onto the timeline.
4. **Waveform Editor**: High-DPI stereo waveform editing with zoom, region selection, trim, delete, silence, split, normalize, fade in/out, gain, reverse, adaptive RMS noise reduction gate, full Undo/Redo history, and local WAV commit.
5. **Audio Mixer & Equalizer Studio**: Live animated VU/peak meters, track faders, panning, group buses, master stereo strip, and a 5-band parametric EQ with real `BiquadFilterNode` frequency-response plotting.
6. **Effects & Filters Rack**: Track gain, High-Pass & Low-Pass filters, Dynamics Compressor, WaveShaper Saturation/Distortion, Digital Delay, Damped Echo, Algorithmic Convolution Reverb (Room/Plate/Hall), and offline clip DSP.
7. **Virtual Instruments & MIDI Editor**: Polyphonic dual-oscillator synthesizer with ADSR & lowpass filter, computer keyboard + mouse piano, interactive MIDI piano roll, and `OfflineAudioContext` Bounce to Timeline.
8. **Beat & Rhythm Maker**: 8-channel synthesized 16-step drum sequencer with velocity accents, swing, pattern variations, Bounce to Track, and direct WAV download.
9. **Sound Library**: Search, filter, preview, import, and drag/place reusable local audio samples stored in `SoundForgeProjects/_SoundLibrary/`.
10. **Audio Analysis Lab**: Radix-2 FFT frequency spectrum (live playback & offline), 2D time-frequency spectrogram, Peak dBFS, RMS dBFS, Crest Factor, estimated Integrated LUFS, dominant frequency, sample rate, and channel metrics.
11. **Mastering & Export Studio**: Master EQ, glue compressor, brickwall limiter, A/B bypass preview, loudness scan, and multi-format export (**WAV** 16/24/32-bit float, plus **MP3**, **FLAC**, and **OGG** via host FFmpeg).

## Local Project File Structure (Zero Database)

```text
SoundForgeProjects/
├── _SoundLibrary/
│   └── *.wav
└── Midnight_Velvet_Session/
    ├── project.json
    ├── project.backup.json
    ├── audio/
    ├── exports/
    └── assets/
```

## Running the Live Studio (Node.js + Vite + Express + Web Audio API)

```bash
npm install
npm run dev
```

Open `http://localhost:3000`. The studio automatically creates a playable 4-stem starter session in `SoundForgeProjects/Midnight_Velvet_Session/` on first launch.

## Running the Optional Python Django & Flask Audio Services

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt

# Run Flask offline DSP & analysis service (port 5001)
python3 python_backend/flask_audio_service/app.py

# Run database-free Django project server (port 8000)
python3 python_backend/django_app/manage.py runserver 0.0.0.0:8000

# Run automated pytest verification suite
pytest python_backend/tests/ -v
```

## Testing & Verification Suite

- **Node unit & integration tests**: `npm test`
- **TypeScript typecheck**: `npm run lint`
- **Production Vite bundle**: `npm run build`
- **Playwright critical-path E2E tests**: `npm run test:e2e`
- **Python schema, security & cross-runtime DSP parity tests**: `pytest -v python_backend/tests/`

## Documentation & Release Notes

- [SoundForge v1.0.0 User Guide](docs/USER_GUIDE.md)
- [Changelog](CHANGELOG.md)
- Service health & version endpoints: `/api/health` and `/api/version` (Express & Django), `/health` and `/version` (Flask)

