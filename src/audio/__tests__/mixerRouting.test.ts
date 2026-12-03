import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  MASTER_BUS_ID,
  assignTrackOutputBus,
  buildDefaultMasterBus,
  computeBiquadMagnitudeDb,
  computeChainLatencySamples,
  computeCompressorGainReductionDb,
  computeCompressorTimeCoefficients,
  computeEqualPowerStereoPanGains,
  computePluginDelayCompensation,
  computeSendContribution,
  computeSidechainDuckGainLinear,
  createDefaultEffectChain,
  createInitialMeterBallistics,
  createMixerBus,
  detectRoutingCycles,
  evaluateEffectBypassAtTime,
  evaluateTrackVolumeAndPanAtTime,
  removeTrackSend,
  reorderEffectChain,
  resolveTrackEffectiveRoute,
  stepMeterBallistics,
  upsertTrackSend,
  validateCompressorSettings,
  validateEqBandParams,
  validateMixerRoutingGraph,
  validateSidechainRoute,
} from '../mixerRouting.ts';
import { createAutomationLane, upsertAutomationPoint } from '../timelineDomain.ts';

describe('Phase 6 mixerRouting — PR 051 explicit mixer bus routing model', () => {
  it('routes tracks cleanly through submix buses to Master Out with gain/mute propagation', () => {
    const master = buildDefaultMasterBus();
    const drumsBus = createMixerBus('bus-drums', 'Drum Bus', 'submix', MASTER_BUS_ID);
    drumsBus.volume = 0.8;
    const buses = [master, drumsBus];

    const assignments = assignTrackOutputBus([], buses, 'track-kick', 'bus-drums');
    const route = resolveTrackEffectiveRoute('track-kick', assignments, buses);
    assert.deepEqual(route.path, ['bus-drums', MASTER_BUS_ID]);
    assert.equal(route.effectiveGain, 0.8);
    assert.equal(route.mutedByBus, false);

    drumsBus.mute = true;
    const mutedRoute = resolveTrackEffectiveRoute('track-kick', assignments, buses);
    assert.equal(mutedRoute.mutedByBus, true);
    assert.equal(mutedRoute.effectiveGain, 0);
  });
});

describe('Phase 6 mixerRouting — PR 052 send and return effects buses', () => {
  it('computes pre-fader vs post-fader send feeds and manages send mutations', () => {
    const reverbReturn = createMixerBus('bus-reverb', 'Plate Return', 'aux', MASTER_BUS_ID);
    reverbReturn.volume = 0.8;

    let sends = upsertTrackSend([], {
      id: 'snd-1',
      sourceId: 'track-vox',
      returnBusId: 'bus-reverb',
      level: 0.5,
      preFader: false,
      muted: false,
    });

    assert.equal(
      computeSendContribution(sends[0], { volume: 0.5, mute: false }, reverbReturn),
      0.2
    );
    assert.equal(computeSendContribution(sends[0], { volume: 0.5, mute: true }, reverbReturn), 0);

    sends = upsertTrackSend(sends, { ...sends[0], preFader: true });
    assert.equal(
      computeSendContribution(sends[0], { volume: 0.5, mute: true }, reverbReturn),
      0.4
    );

    sends = removeTrackSend(sends, 'snd-1');
    assert.equal(sends.length, 0);
  });
});

describe('Phase 6 mixerRouting — PR 053 effect chain reorder and bypass automation', () => {
  it('reorders insert effect slots deterministically and evaluates bypass keyframes', () => {
    const chain = createDefaultEffectChain();
    const reordered = reorderEffectChain(chain, 0, 2);
    assert.deepEqual(
      reordered.map((s) => s.slotId).slice(0, 3),
      ['compressor', 'distortion', 'eq']
    );

    const keyframes = [
      { slotId: 'reverb' as const, timeSec: 2, bypassed: true },
      { slotId: 'reverb' as const, timeSec: 6, bypassed: false },
    ];
    assert.equal(evaluateEffectBypassAtTime(keyframes, 'reverb', 1, false), false);
    assert.equal(evaluateEffectBypassAtTime(keyframes, 'reverb', 4, false), true);
    assert.equal(evaluateEffectBypassAtTime(keyframes, 'reverb', 8, false), false);
  });
});

describe('Phase 6 mixerRouting — PR 054 parametric EQ band controls and Q validation', () => {
  it('validates Q/frequency/gain bounds and evaluates accurate biquad center response', () => {
    const clamped = validateEqBandParams({
      id: 'b1',
      label: 'Mid',
      type: 'peaking',
      frequency: 1000,
      gain: 25,
      q: 0.01,
      enabled: true,
    });
    assert.equal(clamped.valid, false);
    assert.equal(clamped.sanitized.gain, 18);
    assert.equal(clamped.sanitized.q, 0.1);

    const bell = {
      id: 'b2',
      label: 'Presence',
      type: 'peaking' as const,
      frequency: 1000,
      gain: 6,
      q: 2.0,
      enabled: true,
    };
    assert.ok(Math.abs(computeBiquadMagnitudeDb(bell, 1000, 44100) - 6) < 0.05);
    assert.ok(Math.abs(computeBiquadMagnitudeDb(bell, 100, 44100)) < 0.2);
  });
});

describe('Phase 6 mixerRouting — PR 055 compressor attack release and knee controls', () => {
  it('evaluates hard-knee and soft-knee compression curves and attack/release ballistics', () => {
    const hard = validateCompressorSettings({
      enabled: true,
      threshold: -20,
      ratio: 4,
      attack: 0.005,
      release: 0.1,
      knee: 0,
    });
    assert.equal(computeCompressorGainReductionDb(-24, hard), 0);
    assert.equal(computeCompressorGainReductionDb(-8, hard), -9);

    const soft = validateCompressorSettings({ ...hard, knee: 8 });
    const atThreshGr = computeCompressorGainReductionDb(-20, soft);
    assert.ok(atThreshGr < 0 && atThreshGr > -3);

    const coeff = computeCompressorTimeCoefficients(0.005, 0.2, 48000);
    assert.ok(coeff.attackCoeff < coeff.releaseCoeff);
    assert.ok(coeff.attackCoeff > 0 && coeff.releaseCoeff < 1);
  });
});

describe('Phase 6 mixerRouting — PR 056 sidechain routing foundation', () => {
  it('rejects self-sidechain loops and ducks target gain proportionally above threshold', () => {
    const known = new Set(['kick', 'bass']);
    const invalid = validateSidechainRoute(
      {
        id: 'sc-loop',
        sourceTrackId: 'bass',
        targetTrackId: 'bass',
        thresholdDb: -18,
        ratio: 4,
        attackMs: 3,
        releaseMs: 120,
        depthDb: 12,
        enabled: true,
      },
      known
    );
    assert.equal(invalid.valid, false);

    const route = {
      id: 'sc-duck',
      sourceTrackId: 'kick',
      targetTrackId: 'bass',
      thresholdDb: -20,
      ratio: 4,
      attackMs: 3,
      releaseMs: 120,
      depthDb: 12,
      enabled: true,
    };
    assert.equal(validateSidechainRoute(route, known).valid, true);
    assert.equal(computeSidechainDuckGainLinear(0.05, route), 1); // -26 dB < -20 dB
    const ducked = computeSidechainDuckGainLinear(0.5, route); // -6 dB -> 14 dB over
    assert.ok(ducked < 0.5 && ducked >= Math.pow(10, -12 / 20) - 1e-4);
  });
});

describe('Phase 6 mixerRouting — PR 057 track automation for volume and pan', () => {
  it('conserves equal-power pan law and interpolates automated volume/pan curves', () => {
    for (const p of [-1, -0.5, 0, 0.5, 1]) {
      const { panLeftGain, panRightGain } = computeEqualPowerStereoPanGains(p);
      const power = panLeftGain * panLeftGain + panRightGain * panRightGain;
      assert.ok(Math.abs(power - 1) < 1e-4);
    }

    let volLane = createAutomationLane('t1', 'volume');
    volLane = upsertAutomationPoint(volLane, 0, 0.2);
    volLane = upsertAutomationPoint(volLane, 4, 1.0);

    let panLane = createAutomationLane('t1', 'pan');
    panLane = upsertAutomationPoint(panLane, 0, -1.0);
    panLane = upsertAutomationPoint(panLane, 4, 1.0);

    const mid = evaluateTrackVolumeAndPanAtTime(0.8, 0, [volLane, panLane], 2);
    assert.equal(mid.volume, 0.6);
    assert.equal(mid.pan, 0);
    assert.ok(Math.abs(mid.panLeftGain - Math.SQRT1_2) < 1e-4);
    assert.ok(Math.abs(mid.panRightGain - Math.SQRT1_2) < 1e-4);
  });
});

describe('Phase 6 mixerRouting — PR 058 mixer meter ballistics and peak hold', () => {
  it('captures instantaneous transients, holds peak for holdSec, decays smoothly, and latches clip', () => {
    let meter = createInitialMeterBallistics();
    meter = stepMeterBallistics(meter, 0.9, 0.4, 0.016);
    assert.equal(meter.levelLinear, 0.9);
    assert.equal(meter.peakHoldLinear, 0.9);
    assert.equal(meter.clipped, false);

    // Silence for 0.5s: level falls, peak hold stays locked above level
    meter = stepMeterBallistics(meter, 0, 0, 0.5);
    assert.ok(meter.levelLinear < 0.35);
    assert.equal(meter.peakHoldLinear, 0.9);

    // Silence for another 2.0s: hold expires and peak hold decays
    meter = stepMeterBallistics(meter, 0, 0, 2.0);
    assert.ok(meter.peakHoldLinear < 0.9);

    // Clipping transient latches clipped state
    meter = stepMeterBallistics(meter, 1.05, 0.6, 0.016);
    assert.equal(meter.clipped, true);
  });
});

describe('Phase 6 mixerRouting — PR 059 latency reporting and compensation design', () => {
  it('sums active chain latencies and computes exact PDC alignment delays across bus paths', () => {
    const master = buildDefaultMasterBus();
    const drumBus = createMixerBus('bus-drums', 'Drums', 'submix', MASTER_BUS_ID);
    const buses = [master, drumBus];
    const assignments = assignTrackOutputBus([], buses, 'kick', 'bus-drums');

    const kickChain = [{ slotId: 'compressor' as const, bypassed: false, wetMix: 1 }]; // 64
    const synthChain = [{ slotId: 'eq' as const, bypassed: false, wetMix: 1 }]; // 0
    const busChains = {
      'bus-drums': [{ slotId: 'reverb' as const, bypassed: false, wetMix: 0.4 }], // 128
    };

    assert.equal(computeChainLatencySamples(kickChain), 64);

    const plan = computePluginDelayCompensation(
      [
        { id: 'kick', insertChain: kickChain },
        { id: 'synth', insertChain: synthChain },
      ],
      assignments,
      buses,
      busChains,
      48000
    );

    assert.equal(plan.maxPathLatencySamples, 192);
    const kickPdc = plan.tracks.find((t) => t.trackId === 'kick');
    const synthPdc = plan.tracks.find((t) => t.trackId === 'synth');
    assert.equal(kickPdc?.compensationDelaySamples, 0);
    assert.equal(synthPdc?.compensationDelaySamples, 192);
    assert.equal(synthPdc?.compensationDelayMs, 4);
  });
});

describe('Phase 6 mixerRouting — PR 060 mixer routing graph validation', () => {
  it('validates clean DAG routing and detects cycles, dangling references, and unreachable buses', () => {
    const master = buildDefaultMasterBus();
    const drumBus = createMixerBus('bus-drums', 'Drums', 'submix', MASTER_BUS_ID);
    const auxBus = createMixerBus('bus-rev', 'Reverb', 'aux', MASTER_BUS_ID);

    const validResult = validateMixerRoutingGraph(
      ['kick', 'bass'],
      assignTrackOutputBus([], [master, drumBus], 'kick', 'bus-drums'),
      [master, drumBus, auxBus],
      [
        {
          id: 's1',
          sourceId: 'kick',
          returnBusId: 'bus-rev',
          level: 0.4,
          preFader: false,
          muted: false,
        },
      ]
    );
    assert.equal(validResult.valid, true);
    assert.equal(validResult.hasCycles, false);

    // Inject bus cycle bus-a <-> bus-b
    const busA = createMixerBus('bus-a', 'Bus A', 'submix', 'bus-b');
    const busB = createMixerBus('bus-b', 'Bus B', 'submix', 'bus-a');
    const cyclic = validateMixerRoutingGraph(['t1'], assignTrackOutputBus([], [master, busA, busB], 't1', 'bus-a'), [
      master,
      busA,
      busB,
    ]);
    assert.equal(cyclic.valid, false);
    assert.equal(cyclic.hasCycles, true);
    assert.ok(cyclic.cycleNodes.includes('bus-a'));
    assert.ok(cyclic.unreachableToMaster.includes('bus-a'));

    const cycleOnly = detectRoutingCycles(
      new Map([
        ['a', ['b']],
        ['b', ['a']],
      ])
    );
    assert.equal(cycleOnly.hasCycles, true);
  });
});
