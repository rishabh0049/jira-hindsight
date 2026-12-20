import { useMemo } from 'react';
import type { StatusMappingDTO } from '@shared/defs';
import { REAL_STAGE_IDS, STAGE_LABELS } from '@shared/vocab';
import type { RealStageId } from '@shared/vocab';
import { Badge } from '@ui/components/Badge';
import { Button } from '@ui/components/Button';
import { Card } from '@ui/components/Card';
import { DataTable } from '@ui/components/DataTable';
import type { Column } from '@ui/components/DataTable';
import { Select } from '@ui/components/Select';
import type { SelectOption } from '@ui/components/Select';
import { t } from '@ui/lib/i18n/messages';
import styles from './Settings.module.css';

const OPTIONS: readonly SelectOption<RealStageId>[] = REAL_STAGE_IDS.map((id) => ({
  value: id,
  label: STAGE_LABELS[id],
}));

export interface StageMappingProps {
  statuses: readonly StatusMappingDTO[];
  /** Saved overrides: used to know whether choosing the resolved stage means "no override". */
  savedOverrides: Readonly<Record<string, RealStageId>>;
  overrides: Readonly<Record<string, RealStageId>>;
  onChange: (next: Record<string, RealStageId>) => void;
  disabled: boolean;
  error?: string | undefined;
}

/** Pure: the override map after choosing `stage` for `row`. */
export function applyStageChoice(
  overrides: Readonly<Record<string, RealStageId>>,
  savedOverrides: Readonly<Record<string, RealStageId>>,
  row: Pick<StatusMappingDTO, 'id' | 'stage'>,
  stage: RealStageId,
): Record<string, RealStageId> {
  if (stage === row.stage && !Object.hasOwn(savedOverrides, row.id)) {
    return Object.fromEntries(Object.entries(overrides).filter(([id]) => id !== row.id));
  }
  return { ...overrides, [row.id]: stage };
}

export function StageMapping({
  statuses,
  savedOverrides,
  overrides,
  onChange,
  disabled,
  error,
}: StageMappingProps) {
  const columns = useMemo<Column<StatusMappingDTO>[]>(
    () => [
      {
        id: 'status',
        header: t('settings.mapping.col.status'),
        rowHeader: true,
        sortValue: (s) => s.name,
        cell: (s) => (
          <span className={styles.statusCell}>
            <span className={styles.truncate} title={s.name}>
              {s.name}
            </span>
            <span className={styles.muted}>{t(`settings.mapping.category.${s.category}`)}</span>
          </span>
        ),
      },
      {
        id: 'stage',
        header: t('settings.mapping.col.stage'),
        cell: (s) => (
          <Select<RealStageId>
            label={t('settings.mapping.stageFor', { status: s.name })}
            hideLabel
            value={overrides[s.id] ?? s.stage}
            options={OPTIONS}
            disabled={disabled}
            onChange={(stage) => {
              onChange(applyStageChoice(overrides, savedOverrides, s, stage));
            }}
          />
        ),
      },
      {
        id: 'state',
        header: t('settings.mapping.col.state'),
        cell: (s) =>
          Object.hasOwn(overrides, s.id) ? (
            <Badge tone="info">{t('settings.mapping.overridden')}</Badge>
          ) : s.unmapped ? (
            <Badge tone="warning">{t('settings.mapping.unmapped')}</Badge>
          ) : (
            <span className={styles.muted}>{t('settings.mapping.default')}</span>
          ),
      },
    ],
    [overrides, savedOverrides, onChange, disabled],
  );
  const hasOverrides = Object.keys(overrides).length > 0;
  return (
    <Card
      heading={t('settings.mapping.title')}
      headingLevel={3}
      actions={
        disabled ? null : (
          <Button
            variant="secondary"
            disabled={!hasOverrides}
            onClick={() => {
              onChange({});
            }}
          >
            {t('settings.mapping.reset')}
          </Button>
        )
      }
    >
      <p className={styles.hint}>{t('settings.mapping.intro')}</p>
      {error ? <p className={styles.errorText}>{error}</p> : null}
      <DataTable
        caption={t('settings.mapping.caption')}
        columns={columns}
        rows={statuses}
        rowKey={(s) => s.id}
        emptyMessage={t('settings.mapping.empty')}
        dense
      />
    </Card>
  );
}
