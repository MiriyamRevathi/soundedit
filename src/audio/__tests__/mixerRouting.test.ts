import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  MASTER_BUS_ID,
  assignTrackOutputBus,
  buildDefaultMasterBus,
  createMixerBus,
  resolveTrackEffectiveRoute,
} from '../mixerRouting.ts';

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
