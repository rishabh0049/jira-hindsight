import { useId, useMemo } from 'react';
import type { WeeklyPointDTO } from '@shared/defs';
import { CONSTANTS } from '@shared/vocab';
import { useFormatters } from '@ui/lib/format';
import { t } from '@ui/lib/i18n/messages';
import { Card } from '../../components/Card';
import { DataTable } from '../../components/DataTable';
import { VisuallyHidden } from '../../components/VisuallyHidden';
import type { Column } from '../../components/DataTable';
import { chartGeometry, compareLatestWeeks, wilson } from './trendsModel';
import styles from './Trends.module.css';

export interface TrendChartProps {
  label: string;
  points: readonly WeeklyPointDTO[];
}

export function TrendChart({ label, points }: TrendChartProps) {
  const fmt = useFormatters();
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const titleId = `tc-title-${uid}`;
  const descId = `tc-desc-${uid}`;
  const hatchId = `tc-hatch-${uid}`;
  const geo = useMemo(() => chartGeometry(points, CONSTANTS.MIN_SUPPORT), [points]);
  const cmp = useMemo(() => compareLatestWeeks(points), [points]);
  const hasPartial = points.some((p) => p.partial);
  const withData = points.some((p) => p.n > 0);

  const columns: Column<WeeklyPointDTO>[] = [
    {
      id: 'week',
      header: t('trends.table.week'),
      rowHeader: true,
      cell: (p) => fmt.date(p.weekStart),
    },
    { id: 'n', header: t('trends.table.n'), align: 'end', cell: (p) => fmt.number(p.n) },
    { id: 'k', header: t('trends.table.k'), align: 'end', cell: (p) => fmt.number(p.k) },
    {
      id: 'rate',
      header: t('trends.table.rate'),
      align: 'end',
      cell: (p) => fmt.rate(p.rate, p.n),
    },
    {
      id: 'ci',
      header: t('trends.table.ci'),
      align: 'end',
      cell: (p) => (p.n > 0 ? fmt.ciRange(wilson(p.k, p.n)) : t('common.dash')),
    },
    {
      id: 'partial',
      header: t('trends.table.partial'),
      cell: (p) => (p.partial ? t('common.yes') : t('common.no')),
    },
  ];

  let comparison: string;
  if (cmp === null) comparison = t('trends.compare.notEnough');
  else {
    const delta = Math.abs(cmp.deltaPts);
    const key =
      Math.round(delta) === 0
        ? 'trends.compare.flat'
        : cmp.deltaPts > 0
          ? 'trends.compare.up'
          : 'trends.compare.down';
    comparison = t(key, {
      week: fmt.date(cmp.latest.weekStart),
      rate: fmt.percent(cmp.latest.rate),
      n: fmt.number(cmp.latest.n),
      delta: fmt.number(Math.round(delta)),
      unit: Math.round(delta) === 1 ? 'point' : 'points',
      priorRate: fmt.percent(cmp.prior.rate),
      priorN: fmt.number(cmp.prior.n),
    });
  }

  return (
    <Card
      as="article"
      headingLevel={3}
      heading={
        <span className="hs-truncate" title={label}>
          {label}
        </span>
      }
      className={styles.chartCard}
    >
      {withData ? (
        <svg
          className={styles.svg}
          viewBox={`0 0 ${geo.width} ${geo.height}`}
          role="img"
          aria-labelledby={`${titleId} ${descId}`}
          focusable="false"
        >
          <title id={titleId}>{t('trends.chart.aria', { label, count: points.length })}</title>
          <desc id={descId}>{t('trends.chart.desc')}</desc>
          <defs>
            <pattern
              id={hatchId}
              width="6"
              height="6"
              patternUnits="userSpaceOnUse"
              patternTransform="rotate(45)"
            >
              <line x1="0" y1="0" x2="0" y2="6" className={styles.hatchLine} />
            </pattern>
          </defs>
          {geo.yTicks.map((tick) => (
            <g key={tick.value}>
              <line
                x1={geo.plot.left}
                x2={geo.plot.right}
                y1={tick.y}
                y2={tick.y}
                className={styles.gridLine}
              />
              <text x={geo.plot.left - 4} y={tick.y + 3} textAnchor="end" className={styles.axis}>
                {fmt.percent(tick.value)}
              </text>
            </g>
          ))}
          {geo.xTicks.map((tick, i) => (
            <text
              key={tick.at}
              x={tick.x}
              y={geo.height - 6}
              textAnchor={i === 0 && geo.xTicks.length > 1 ? 'start' : 'end'}
              className={styles.axis}
            >
              {fmt.date(tick.at)}
            </text>
          ))}
          {geo.hatch ? (
            <rect
              x={geo.hatch.x}
              y={geo.hatch.y}
              width={geo.hatch.width}
              height={geo.hatch.height}
              fill={`url(#${hatchId})`}
              className={styles.hatch}
            />
          ) : null}
          <path d={geo.bandPath} className={styles.band} />
          <path d={geo.linePath} className={styles.line} />
          {geo.partialPath ? <path d={geo.partialPath} className={styles.partialLine} /> : null}
          {geo.dots.map((d) => (
            <circle
              key={d.point.weekStart}
              cx={d.x}
              cy={d.y}
              r={3}
              className={d.lowN || d.partial ? styles.dotHollow : styles.dot}
            />
          ))}
        </svg>
      ) : (
        <p className={styles.muted}>{t('trends.chart.noPoints')}</p>
      )}
      <p className={styles.compare}>{comparison}</p>
      {hasPartial ? <p className={styles.muted}>{t('trends.compare.partialNote')}</p> : null}
      <details className={styles.details}>
        <summary>
          {t('trends.table.toggle')}
          <VisuallyHidden>{`: ${label}`}</VisuallyHidden>
        </summary>
        <DataTable
          caption={t('trends.table.caption', { label })}
          columns={columns}
          rows={points}
          rowKey={(p) => String(p.weekStart)}
          dense
        />
      </details>
    </Card>
  );
}
