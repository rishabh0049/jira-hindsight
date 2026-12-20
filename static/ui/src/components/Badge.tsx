import type { ReactNode } from 'react';
import type { RiskTier } from '@shared/defs';
import { t } from '@ui/lib/i18n/messages';
import { cx } from '@ui/lib/cx';
import type { LossStep } from '@ui/lib/lossRamp';
import { CheckIcon, ErrorIcon, InfoIcon, WarningIcon } from './Icons';
import styles from './Badge.module.css';

export type BadgeTone =
  | 'neutral'
  | 'info'
  | 'success'
  | 'warning'
  | 'danger'
  | 'loss1'
  | 'loss2'
  | 'loss3'
  | 'loss4'
  | 'loss5';

export interface BadgeProps {
  tone?: BadgeTone;
  /** Visible text. REQUIRED: a badge never relies on colour (or an icon) alone. */
  children: ReactNode;
  /** Override the tone's default icon. */
  icon?: ReactNode;
  className?: string | undefined;
}

const DEFAULT_ICON: Record<BadgeTone, () => ReactNode> = {
  neutral: () => <InfoIcon size={12} />,
  info: () => <InfoIcon size={12} />,
  success: () => <CheckIcon size={12} />,
  warning: () => <WarningIcon size={12} />,
  danger: () => <ErrorIcon size={12} />,
  loss1: () => <InfoIcon size={12} />,
  loss2: () => <WarningIcon size={12} />,
  loss3: () => <WarningIcon size={12} />,
  loss4: () => <WarningIcon size={12} />,
  loss5: () => <ErrorIcon size={12} />,
};

export function Badge({ tone = 'neutral', children, icon, className }: BadgeProps) {
  return (
    <span className={cx(styles.root, styles[tone], className)}>
      <span className={styles.icon}>{icon ?? DEFAULT_ICON[tone]()}</span>
      <span>{children}</span>
    </span>
  );
}

const TIER_TONE: Record<RiskTier, BadgeTone> = {
  High: 'loss5',
  Medium: 'loss3',
  Low: 'success',
  Baseline: 'neutral',
  None: 'neutral',
};

/** Tone for a loss-ramp step (1..5). */
export function lossTone(step: LossStep): BadgeTone {
  return `loss${step}` as BadgeTone;
}

export interface TierBadgeProps {
  tier: RiskTier;
  className?: string | undefined;
}

/** Risk tier as icon + text ("High risk", "Baseline checklist", ...). */
export function TierBadge({ tier, className }: TierBadgeProps) {
  const icon = tier === 'None' ? <InfoIcon size={12} /> : undefined;
  return (
    <Badge tone={TIER_TONE[tier]} className={className} {...(icon ? { icon } : {})}>
      {t(`tier.${tier}`)}
    </Badge>
  );
}
