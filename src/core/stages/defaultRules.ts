/**
 * Default status-name → stage rules (plan/04 §2), evaluated in order against the normalised status name
 * (NFKC, lower-case, whitespace-collapsed, apostrophes folded). First match wins.
 *
 * Deliberate refinement of the plan table: the review rule is `\bpr\b` (whole word) rather than `pr\b`, so it can
 * never fire on the tail of a longer word; "improvement" / "approach" / "progress" do not match either form.
 * Second refinement: Jira's stock Scrum statuses "Selected for Development" / "Ready for Development" mean "queued,
 * not started" (the plan lists `selected` and `ready for dev` under define) but contain "develop", which the build
 * rule (5) would claim first, so an anchored define rule precedes release/verify/review/build.
 * Substring semantics are otherwise kept exactly as specified (e.g. "Retest" → verify); admins fix any
 * false-positive with a per-status override (precedence 1).
 */
import type { RealStageId } from '../../shared/vocab';

export interface StageRule {
  readonly stage: RealStageId;
  readonly pattern: RegExp;
}

export const DEFAULT_STAGE_RULES: readonly StageRule[] = [
  {
    stage: 'done',
    pattern:
      /^(?:done|closed|resolved|complete(?:d)?|cancel(?:l)?ed|won'?t do|rejected|duplicate)$/,
  },
  { stage: 'define', pattern: /^(?:selected for development|ready for development)\b/ },
  { stage: 'release', pattern: /release|deploy|staging|ready for (?:prod|launch)|launch|shipping/ },
  { stage: 'verify', pattern: /test|qa|verif|validat|uat|acceptance|ready for qa/ },
  { stage: 'review', pattern: /review|\bpr\b|peer|approval/ },
  { stage: 'build', pattern: /in progress|doing|develop|implement|build|coding|wip|active/ },
  {
    stage: 'define',
    pattern:
      /backlog|to ?do|open|new|triage|analys|refine|define|design|proposed|selected|ready for dev|icebox|reopened/,
  },
];
