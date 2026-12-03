import type {
  EffectBypassKeyframe,
  EffectChainSlot,
  EffectSlotId,
  MixerBusKind,
  MixerBusNode,
  SendRouteConfig,
  TrackBusAssignment,
} from '../types/daw';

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

/**
 * Adds or updates an aux send route between a track/bus source and an aux return bus.
 */
export function upsertTrackSend(
  sends: SendRouteConfig[],
  send: SendRouteConfig
): SendRouteConfig[] {
  const clampedLevel = Math.max(0, Math.min(1.5, Number.isFinite(send.level) ? send.level : 0));
  const normalized: SendRouteConfig = { ...send, level: clampedLevel };
  const idx = sends.findIndex((s) => s.id === send.id);
  if (idx === -1) return [...sends, normalized];
  return sends.map((s, i) => (i === idx ? normalized : s));
}

/**
 * Removes an aux send route by id.
 */
export function removeTrackSend(sends: SendRouteConfig[], sendId: string): SendRouteConfig[] {
  return sends.filter((s) => s.id !== sendId);
}

/**
 * Computes effective linear send feed into an aux return bus, accounting for
 * pre-fader vs post-fader tapping, source mute, send mute, and return bus gain.
 */
export function computeSendContribution(
  send: SendRouteConfig,
  sourceState: { volume: number; mute: boolean },
  returnBus?: MixerBusNode | null
): number {
  if (send.muted) return 0;
  if (returnBus?.mute) return 0;
  // Post-fader sends obey source track mute and track fader volume; pre-fader sends tap before fader
  if (!send.preFader && sourceState.mute) return 0;

  const tapGain = send.preFader ? 1.0 : Math.max(0, Math.min(1.5, sourceState.volume));
  const sendGain = Math.max(0, Math.min(1.5, send.level));
  const returnGain = returnBus ? Math.max(0, Math.min(1.5, returnBus.volume)) : 1.0;
  return Math.round(tapGain * sendGain * returnGain * 10000) / 10000;
}

export const DEFAULT_EFFECT_CHAIN_ORDER: EffectSlotId[] = [
  'eq',
  'compressor',
  'distortion',
  'chorus',
  'delay',
  'reverb',
];

export function createDefaultEffectChain(): EffectChainSlot[] {
  return DEFAULT_EFFECT_CHAIN_ORDER.map((slotId) => ({
    slotId,
    bypassed: false,
    wetMix: 1.0,
  }));
}

/**
 * Reorders an insert effect chain cleanly without mutating the source array.
 */
export function reorderEffectChain(
  chain: EffectChainSlot[],
  fromIndex: number,
  toIndex: number
): EffectChainSlot[] {
  if (
    fromIndex < 0 ||
    fromIndex >= chain.length ||
    toIndex < 0 ||
    toIndex >= chain.length ||
    fromIndex === toIndex
  ) {
    return [...chain];
  }
  const next = [...chain];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return next;
}

/**
 * Evaluates step-wise bypass state for an insert slot at playhead timeSec.
 */
export function evaluateEffectBypassAtTime(
  keyframes: EffectBypassKeyframe[],
  slotId: EffectSlotId,
  timeSec: number,
  fallbackBypass: boolean = false
): boolean {
  const relevant = keyframes
    .filter((k) => k.slotId === slotId && k.timeSec <= timeSec)
    .sort((a, b) => a.timeSec - b.timeSec);
  if (relevant.length === 0) return fallbackBypass;
  return relevant[relevant.length - 1].bypassed;
}
