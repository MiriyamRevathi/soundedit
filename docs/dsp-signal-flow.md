# SoundForge DSP Signal-Flow Architecture

This document describes the Web Audio API node topology implemented in [src/audio/audioEngine.ts](../src/audio/audioEngine.ts) for both real-time playback (`AudioContext`) and offline bounce (`OfflineAudioContext`).

## Signal Flow Diagram

```mermaid
flowchart LR
  Clip["AudioBufferSourceNode -> clipGain"] --> TrackIn["Track Input (GainNode)"]
  TrackIn --> FxGain["fxGain (dB trim)"]
  FxGain --> HP["highPass (BiquadFilter)"]
  HP --> LP["lowPass (BiquadFilter)"]
  LP --> TrackEQ["5-Band Parametric EQ"]
  TrackEQ --> TrackComp["DynamicsCompressorNode"]

  TrackComp --> DistDry["distDry (1 - mix)"] --> DistSum["distSum"]
  TrackComp --> Shaper["WaveShaperNode (2x)"] --> DistWet["distWet (mix)"] --> DistSum

  DistSum --> PostFx["postFxSum"]
  DistSum --> Delay["DelayNode + Feedback"] --> PostFx
  DistSum --> Echo["DelayNode + LP Damping"] --> PostFx
  DistSum --> Reverb["ConvolverNode (Room/Plate/Hall)"] --> PostFx

  PostFx --> Panner["StereoPannerNode"] --> Fader["fader (GainNode)"] --> Tap["AnalyserNode"]
  Tap --> MasterIn["Master Input (GainNode)"]

  MasterIn --> MasterEQ["Master EQ"] --> MasterComp["Glue Compressor"] --> Limiter["Brickwall Limiter"] --> ProcGain["processedGain"] --> MasterFader["masterFader"]
  MasterIn --> Bypass["bypassDirect"] --> MasterFader
  MasterFader --> Dest["AudioDestinationNode + L/R/Spectrum Analysers"]
```

## Ownership & Teardown Rules
- **Track chain (`track:<id>`):** Created once per track in `syncProjectGraph()`, disconnected cleanly via `disconnectTrackNodes()` when removed.
- **Master chain (`master`):** Shared output bus created lazily by `getMasterInput()` or `syncProjectGraph()`, disconnected by `disconnectMasterNodes()`.
- **One-shot / timeline sources:** Tracked in `activeSources` / `activeOneShot` and stopped + disconnected on `stopSourcesOnly()`, `stopPreview()`, and `dispose()`.
