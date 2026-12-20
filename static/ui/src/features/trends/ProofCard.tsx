import type { ProofArmDTO, ProofDTO } from '@shared/defs';
import { CONSTANTS } from '@shared/vocab';
import { useFormatters } from '@ui/lib/format';
import { t } from '@ui/lib/i18n/messages';
import { Badge } from '../../components/Badge';
import { Card } from '../../components/Card';
import { EmptyState } from '../../components/EmptyState';
import { VisuallyHidden } from '../../components/VisuallyHidden';
import styles from './Trends.module.css';

const MIN = CONSTANTS.MIN_SUPPORT;

/** FR-09: hidden (explained) when either arm has fewer than MIN_SUPPORT handoffs. */
export function proofAvailable(proof: ProofDTO | null): proof is ProofDTO {
  return proof !== null && proof.exposed.n >= MIN && proof.unexposed.n >= MIN;
}

export function ProofCard({ proof }: { proof: ProofDTO | null }) {
  const fmt = useFormatters();
  const label = <Badge tone="info">{t('trends.proof.label')}</Badge>;

  if (!proofAvailable(proof)) {
    return (
      <Card heading={t('trends.proof.heading')} headingLevel={2} className={styles.proof}>
        <EmptyState
          headingLevel={3}
          title={t('trends.proof.empty.title')}
          description={t('trends.proof.empty.body', { min: MIN })}
        />
        <p className={styles.proofLabel}>{label}</p>
      </Card>
    );
  }

  const arm = (a: ProofArmDTO): { rate: string; ci: string } => ({
    rate: fmt.rate(a.rate, a.n),
    ci: a.ci ? fmt.ciRange(a.ci) : t('common.dash'),
  });
  const ex = arm(proof.exposed);
  const un = arm(proof.unexposed);
  const [lo, hi] = proof.riskDifferenceCi;
  const read =
    hi < 0
      ? 'trends.proof.read.lower'
      : lo > 0
        ? 'trends.proof.read.higher'
        : 'trends.proof.read.unclear';
  const pts = (v: number): string => fmt.number(Math.round(v * 100));

  return (
    <Card heading={t('trends.proof.heading')} headingLevel={2} className={styles.proof}>
      <p>{t('trends.proof.intro')}</p>
      <table className={styles.proofTable}>
        <VisuallyHidden as="caption">{t('trends.proof.caption')}</VisuallyHidden>
        <thead>
          <tr>
            <th scope="col">{t('trends.proof.group')}</th>
            <th scope="col">{t('trends.proof.rate')}</th>
            <th scope="col">{t('trends.proof.ci')}</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <th scope="row">{t('trends.proof.exposed')}</th>
            <td>{ex.rate}</td>
            <td>{ex.ci}</td>
          </tr>
          <tr>
            <th scope="row">{t('trends.proof.unexposed')}</th>
            <td>{un.rate}</td>
            <td>{un.ci}</td>
          </tr>
        </tbody>
      </table>
      <p>
        <strong>
          {t('trends.proof.diff', {
            diff: pts(proof.riskDifference),
            low: pts(lo),
            high: pts(hi),
          })}
        </strong>{' '}
        {t(read)}
      </p>
      <p className={styles.proofLabel}>{label}</p>
    </Card>
  );
}
