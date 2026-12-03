import type { MixerBusKind, MixerBusNode, TrackBusAssignment } from '../types/daw';

export const MASTER_BUS_ID = 'bus-master';

/**
 * Creates the canonical Master output bus node.
 */
export function buildDefaultMasterBus(): MixerBusNode {
  return {
    id: MASTER_BUS_ID,
    name: 'Master Out',
    kind: 'master',
    outputBusId: null,
    volume: 1.0,
    pan: 0,
    mute: false,
    solo: false,
    color: '#F472B6',
  };
}

/**
 * Creates a submix or aux return bus defaulting output routing to Master Out.
 */
export function createMixerBus(
  id: string,
  name: string,
  kind: Exclude<MixerBusKind, 'master'> = 'submix',
  outputBusId: string = MASTER_BUS_ID
): MixerBusNode {
  return {
    id,
    name: name.trim() || 'Bus',
    kind,
    outputBusId,
    volume: 0.85,
    pan: 0,
    mute: false,
    solo: false,
    color: kind === 'aux' ? '#2DD4BF' : '#8B5CF6',
  };
}

/**
 * Assigns a track output bus safely, preventing missing bus IDs by falling back to Master Out.
 */
export function assignTrackOutputBus(
  assignments: TrackBusAssignment[],
  buses: MixerBusNode[],
  trackId: string,
  targetBusId: string
): TrackBusAssignment[] {
  const validBusId = buses.some((b) => b.id === targetBusId) ? targetBusId : MASTER_BUS_ID;
  const filtered = assignments.filter((a) => a.trackId !== trackId);
  return [...filtered, { trackId, outputBusId: validBusId }];
}

/**
 * Resolves the complete chain of bus IDs from a track to its terminal master sink,
 * guarding against cyclic references.
 */
export function resolveTrackEffectiveRoute(
  trackId: string,
  assignments: TrackBusAssignment[],
  buses: MixerBusNode[]
): { path: string[]; effectiveGain: number; mutedByBus: boolean } {
  const busMap = new Map(buses.map((b) => [b.id, b]));
  const assigned = assignments.find((a) => a.trackId === trackId)?.outputBusId ?? MASTER_BUS_ID;
  const path: string[] = [];
  const visited = new Set<string>();
  let cursor: string | null = busMap.has(assigned) ? assigned : MASTER_BUS_ID;
  let effectiveGain = 1;
  let mutedByBus = false;

  while (cursor && !visited.has(cursor)) {
    visited.add(cursor);
    path.push(cursor);
    const node = busMap.get(cursor);
    if (!node) break;
    if (node.mute) mutedByBus = true;
    effectiveGain *= Math.max(0, Math.min(1.5, node.volume));
    cursor = node.outputBusId;
  }

  return {
    path,
    effectiveGain: mutedByBus ? 0 : Math.round(effectiveGain * 10000) / 10000,
    mutedByBus,
  };
}
