// Maps user-facing settings to Normalizer configuration (shared by the engine
// and the popup's simulation layer).

import type { EffectiveUser, Settings } from './messages';
import type { NormalizerConfig } from './normalizer';

/** Hysteresis between the gate opening and closing levels (dB). */
export const GATE_HYSTERESIS_DB = 5;

export function normalizerConfig(s: Settings): Partial<NormalizerConfig> {
  return {
    targetDb: s.targetDb,
    minGainDb: -s.maxCutDb,
    maxGainDb: s.maxBoostDb,
    attackMs: s.attackMs,
    releaseMs: s.releaseMs,
    gateOpenDb: s.gateDb,
    gateCloseDb: s.gateDb - GATE_HYSTERESIS_DB,
  };
}

/** Per-user overrides relative to the global config, or null when there are none. */
export function userOverrides(s: Settings, e: EffectiveUser): Partial<NormalizerConfig> | null {
  const o: Partial<NormalizerConfig> = {};
  if (e.targetDb !== s.targetDb) o.targetDb = e.targetDb;
  if (e.maxBoostDb !== s.maxBoostDb) o.maxGainDb = e.maxBoostDb;
  if (e.maxCutDb !== s.maxCutDb) o.minGainDb = -e.maxCutDb;
  return Object.keys(o).length ? o : null;
}
