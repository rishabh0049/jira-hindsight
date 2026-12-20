import { EmptyState } from '../components/EmptyState';
import { t } from '../lib/i18n/messages';

/** Temporary body for tabs owned by feature agents (Overview, Handoffs, Settings). */
export function TabPlaceholder({ name }: { name: string }) {
  return <EmptyState headingLevel={2} title={name} description={t('state.placeholder.body')} />;
}
