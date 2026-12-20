/**
 * Deterministic handoff-note template (plan/04 §8 "Brief" step 7).
 *
 * Security/privacy invariant (I-1, SEC-06): the note is built ONLY from fixed vocabulary — stage labels, feature
 * labels, tier names and fixed sentences. Anything else handed in (a string that is not one of those labels) is
 * ignored, so ticket text or a prompt-injection string can never reach a copy-pasted note, even through a caller bug.
 */
import { FEATURE_LABELS, STAGE_LABELS } from '../constants';
import type { RiskTier } from '../../shared/defs';

export interface NoteFacts {
  fromLabel: string;
  toLabel: string;
  /** Labels of checklist items that are missing right now. */
  missing: readonly string[];
  /** Labels of checklist items that are in place. */
  present: readonly string[];
  tier: RiskTier;
  baseline: boolean;
}

const STAGE_LABEL_SET: ReadonlySet<string> = new Set(Object.values(STAGE_LABELS));
const FEATURE_LABEL_SET: ReadonlySet<string> = new Set(Object.values(FEATURE_LABELS));

const FALLBACK_FROM = 'the current stage';
const FALLBACK_TO = 'the next stage';

export const NOTE_ALREADY_DONE = 'Already done';
export const NOTE_NO_STAGE = 'No handoff brief: this status is not mapped to a stage';

const TIER_TEXT: Readonly<Record<RiskTier, string>> = {
  High: 'High',
  Medium: 'Medium',
  Low: 'Low',
  Baseline: 'Not rated (generic checklist, not yet learned from this team)',
  None: 'Not applicable',
};

function allowed(labels: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const l of labels) {
    if (!FEATURE_LABEL_SET.has(l) || seen.has(l)) continue;
    seen.add(l);
    out.push(l);
  }
  return out;
}

export function handoffNote(facts: NoteFacts): string {
  if (facts.tier === 'None') return NOTE_ALREADY_DONE;
  const from = STAGE_LABEL_SET.has(facts.fromLabel) ? facts.fromLabel : FALLBACK_FROM;
  const to = STAGE_LABEL_SET.has(facts.toLabel) ? facts.toLabel : FALLBACK_TO;
  const missing = allowed(facts.missing);
  const present = allowed(facts.present);
  const lines = [`Handoff: ${from} → ${to}`, `Context-loss risk: ${TIER_TEXT[facts.tier]}`];
  lines.push(
    missing.length > 0
      ? `Please add before handing over: ${missing.join(', ')}`
      : facts.baseline
        ? 'Nothing from the generic checklist is missing'
        : 'Nothing known to be missing',
  );
  if (present.length > 0) lines.push(`Already in place: ${present.join(', ')}`);
  if (facts.baseline) lines.push('Checklist: baseline (not yet learned from this team’s history)');
  return lines.join('\n');
}
