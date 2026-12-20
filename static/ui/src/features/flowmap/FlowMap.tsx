import { useCallback, useId, useMemo, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent } from 'react';
import type { EdgeSummaryDTO, OverviewDTO } from '@shared/defs';
import { edgeLabel } from '@shared/vocab';
import type { EdgeId } from '@shared/vocab';
import { Card } from '@ui/components/Card';
import { LossPatternDefs } from '@ui/components/LossPatternDefs';
import { Switch } from '@ui/components/Switch';
import { cx } from '@ui/lib/cx';
import { useFormatters } from '@ui/lib/format';
import { t, tc } from '@ui/lib/i18n/messages';
import { LOSS_STEPS, lossPatternId } from '@ui/lib/lossRamp';
import type { LossStep } from '@ui/lib/lossRamp';
import { EdgeTable } from './EdgeTable';
import { OTHER_ID, computeLayout } from './layout';
import type { Ribbon } from './layout';
import { useMediaQuery } from './useMediaQuery';
import styles from './FlowMap.module.css';

export const COMPACT_QUERY = '(max-width: 720px)';

export interface FlowMapProps {
  stages: OverviewDTO['stages'];
  edges: readonly EdgeSummaryDTO[];
  onOpenEdge: (edgeId: EdgeId) => void;
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

const LEGEND_KEYS = {
  1: 'flowmap.legend.1',
  2: 'flowmap.legend.2',
  3: 'flowmap.legend.3',
  4: 'flowmap.legend.4',
  5: 'flowmap.legend.5',
} as const satisfies Record<LossStep, string>;

/**
 * Flow map. Colour is never the only channel: every ribbon carries a stroke pattern (dashed in forced-colors
 * mode) and a numeric label; the whole map has a real sortable table alternative that is ALWAYS in the DOM.
 */
export function FlowMap({ stages, edges, onOpenEdge }: FlowMapProps) {
  const f = useFormatters();
  const compact = useMediaQuery(COMPACT_QUERY);
  const [wantTable, setWantTable] = useState(false);
  const asTable = wantTable || compact;
  const [showOther, setShowOther] = useState(false);
  const [active, setActive] = useState<string | null>(null);
  const [tip, setTip] = useState<string | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const descId = useId();
  const otherId = useId();

  const layout = useMemo(
    () =>
      computeLayout(stages, edges, (e) =>
        t('flowmap.edge.label', { rate: f.percent(e.rate), n: f.number(e.n) }),
      ),
    [stages, edges, f],
  );
  const current =
    active !== null && layout.order.includes(active) ? active : (layout.order[0] ?? null);
  const tipRibbon = layout.ribbons.find((r) => r.id === tip);

  const showTip = useCallback((id: string): void => {
    if (hideTimer.current !== null) clearTimeout(hideTimer.current);
    hideTimer.current = null;
    setTip(id);
  }, []);
  const hideTip = useCallback((delay: number): void => {
    if (hideTimer.current !== null) clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => {
      setTip(null);
    }, delay);
  }, []);

  const move = (from: string, delta: number | 'first' | 'last'): void => {
    const order = layout.order;
    const index = order.indexOf(from);
    const next =
      delta === 'first'
        ? 0
        : delta === 'last'
          ? order.length - 1
          : Math.min(order.length - 1, Math.max(0, index + delta));
    const id = order[next];
    if (id === undefined) return;
    setActive(id);
    // Never interpolate server-provided ids into a selector: compare the attribute instead.
    for (const el of svgRef.current?.querySelectorAll<SVGGElement>('[data-edge]') ?? []) {
      if (el.dataset.edge === id) {
        el.focus();
        break;
      }
    }
  };

  const onKeyDown = (event: KeyboardEvent<SVGGElement>, id: string, activate: () => void): void => {
    switch (event.key) {
      case 'ArrowRight':
      case 'ArrowDown':
        event.preventDefault();
        move(id, 1);
        break;
      case 'ArrowLeft':
      case 'ArrowUp':
        event.preventDefault();
        move(id, -1);
        break;
      case 'Home':
        event.preventDefault();
        move(id, 'first');
        break;
      case 'End':
        event.preventDefault();
        move(id, 'last');
        break;
      case 'Enter':
      case ' ':
        event.preventDefault();
        activate();
        break;
      case 'Escape':
        if (tip !== null) {
          event.stopPropagation();
          setTip(null);
        }
        break;
      default:
    }
  };

  const ariaFor = (r: Ribbon): string => {
    const e = r.edge;
    const extra =
      (e.rank > 0 ? t('flowmap.edge.rank', { rank: e.rank }) : '') +
      (e.lowVolume ? t('flowmap.edge.lowVolume') : '');
    // WCAG 2.5.3 (label in name): the accessible name must contain the visible text, so it leads the description.
    return `${r.label.text}. ${t('flowmap.edge.aria', {
      edge: edgeLabel(e.id),
      rate: f.rateWithCi(e.rate, e.ci, e.n),
      volume: f.number(Math.round(e.volumePerWeek * 10) / 10),
      extra,
    })}`;
  };

  const ribbonNode = (r: Ribbon) => {
    const isCurrent = current === r.id;
    return (
      <g
        key={r.id}
        className={styles.edge}
        role="button"
        tabIndex={isCurrent ? 0 : -1}
        aria-label={ariaFor(r)}
        aria-haspopup="dialog"
        data-edge={r.id}
        onClick={() => {
          setActive(r.id);
          onOpenEdge(r.id);
        }}
        onKeyDown={(event) => {
          onKeyDown(event, r.id, () => {
            onOpenEdge(r.id);
          });
        }}
        onFocus={() => {
          setActive(r.id);
          showTip(r.id);
        }}
        onBlur={() => {
          hideTip(0);
        }}
        onMouseEnter={() => {
          showTip(r.id);
        }}
        onMouseLeave={() => {
          hideTip(150);
        }}
      >
        <path d={r.d} className={styles.ring} strokeWidth={r.width + 8} fill="none" />
        <path
          d={r.d}
          className={cx(styles.ribbon, styles[`dash${r.step}`])}
          strokeWidth={r.width}
          stroke={`url(#${lossPatternId(r.step)})`}
          fill="none"
        />
        <g className={styles.label}>
          <rect
            x={r.label.x - r.label.w / 2}
            y={r.label.y - r.label.h / 2}
            width={r.label.w}
            height={r.label.h}
            rx={4}
          />
          <text x={r.label.x} y={r.label.y} textAnchor="middle" dominantBaseline="central">
            {r.label.text}
          </text>
        </g>
      </g>
    );
  };

  const other = layout.other;
  const otherCount = other?.edges.length ?? 0;
  const tableEdges = useMemo(() => [...edges], [edges]);

  return (
    <Card
      heading={t('flowmap.title')}
      headingLevel={2}
      actions={
        compact ? null : (
          <Switch
            label={t('flowmap.toggle')}
            checked={wantTable}
            showState={false}
            onChange={setWantTable}
          />
        )
      }
    >
      <p id={descId} className={styles.describe}>
        {t('flowmap.describe')}
      </p>
      <div className={styles.mapWrap} hidden={asTable}>
        <p className={styles.keys}>{t('flowmap.keys')}</p>
        <div className={styles.canvas}>
          <svg
            ref={svgRef}
            className={styles.svg}
            viewBox={`0 0 ${layout.width} ${layout.height}`}
            role="group"
            aria-label={t('flowmap.group')}
            aria-describedby={descId}
          >
            <LossPatternDefs />
            {layout.agentLane ? (
              <g className={styles.lane} role="presentation">
                <rect
                  x={layout.agentLane.x}
                  y={layout.agentLane.y}
                  width={layout.agentLane.w}
                  height={layout.agentLane.h}
                  rx={6}
                />
                <text
                  x={layout.agentLane.x + 12}
                  y={layout.agentLane.y + layout.agentLane.h / 2}
                  dominantBaseline="central"
                >
                  {t('flowmap.agentLane')}
                </text>
              </g>
            ) : null}
            {layout.nodes.map((n) => (
              <g key={n.id} className={styles.node} role="presentation">
                <rect x={n.x} y={n.y} width={n.w} height={n.h} rx={3} />
                <text x={n.x + n.w / 2} y={n.y - 14} textAnchor="middle">
                  {n.label.length > 14 ? <title>{n.label}</title> : null}
                  {truncate(n.label, 14)}
                </text>
              </g>
            ))}
            {layout.ribbons.filter((r) => r.lane === 'main').map(ribbonNode)}
            {layout.ribbons.filter((r) => r.lane === 'agent').map(ribbonNode)}
            {other ? (
              <g
                data-edge={OTHER_ID}
                className={cx(styles.edge, styles.other)}
                role="button"
                tabIndex={current === OTHER_ID ? 0 : -1}
                aria-expanded={showOther}
                aria-controls={otherId}
                aria-label={`${tc('flowmap.other.label', otherCount, { count: f.number(otherCount) })}. ${tc('flowmap.other.aria', otherCount, { count: f.number(otherCount) })}`}
                onClick={() => {
                  setActive(OTHER_ID);
                  setShowOther((v) => !v);
                }}
                onFocus={() => {
                  setActive(OTHER_ID);
                }}
                onKeyDown={(event) => {
                  onKeyDown(event, OTHER_ID, () => {
                    setShowOther((v) => !v);
                  });
                }}
              >
                <rect x={other.x} y={other.y} width={other.w} height={other.h} rx={6} />
                <text x={other.x + 12} y={other.y + other.h / 2} dominantBaseline="central">
                  {tc('flowmap.other.label', otherCount, { count: f.number(otherCount) })}
                </text>
              </g>
            ) : null}
            <g className={styles.legend} role="presentation">
              <text x={layout.width - 8} y={14} textAnchor="end" className={styles.legendTitle}>
                {t('flowmap.legend.title')}
              </text>
              {LOSS_STEPS.map((step, i) => {
                const x = layout.width - 8 - (5 - i) * 112;
                return (
                  <g key={step}>
                    <rect
                      x={x}
                      y={22}
                      width={22}
                      height={12}
                      rx={2}
                      fill={`url(#${lossPatternId(step)})`}
                      className={styles.swatch}
                    />
                    <text x={x + 28} y={28} dominantBaseline="central">
                      {t(LEGEND_KEYS[step])}
                    </text>
                  </g>
                );
              })}
            </g>
          </svg>
          {tipRibbon ? (
            <div
              className={styles.tip}
              aria-hidden="true"
              style={
                {
                  '--tt-x': `${(tipRibbon.label.x / layout.width) * 100}%`,
                  '--tt-y': `${(tipRibbon.label.y / layout.height) * 100}%`,
                } as CSSProperties
              }
              onMouseEnter={() => {
                showTip(tipRibbon.id);
              }}
              onMouseLeave={() => {
                hideTip(150);
              }}
            >
              <strong>{edgeLabel(tipRibbon.id)}</strong>
              <span>{f.rateWithCi(tipRibbon.edge.rate, tipRibbon.edge.ci, tipRibbon.edge.n)}</span>
              <span>
                {t('flowmap.tip.lost', {
                  k: f.number(tipRibbon.edge.k),
                  n: f.number(tipRibbon.edge.n),
                })}
              </span>
              <span>
                {t('flowmap.tip.volume', {
                  volume: f.number(Math.round(tipRibbon.edge.volumePerWeek * 10) / 10),
                })}
              </span>
              <span>
                {t('flowmap.tip.score', {
                  score: f.number(Math.round(tipRibbon.edge.meanScore * 10) / 10),
                })}
              </span>
              {tipRibbon.edge.rank > 0 ? (
                <span>{t('flowmap.tip.rank', { rank: tipRibbon.edge.rank })}</span>
              ) : null}
            </div>
          ) : null}
        </div>
        {other ? (
          <div id={otherId} hidden={!showOther} className={styles.otherList}>
            <h3 className={styles.otherHeading}>{t('flowmap.other.heading')}</h3>
            <p className={styles.keys}>{t('flowmap.other.hint')}</p>
            <ul className={styles.plainList}>
              {other.edges.map((e) => (
                <li key={e.id}>
                  <button
                    type="button"
                    className={styles.linkButton}
                    aria-haspopup="dialog"
                    onClick={() => {
                      onOpenEdge(e.id);
                    }}
                  >
                    {t('flowmap.other.item', {
                      edge: edgeLabel(e.id),
                      rate: f.rate(e.rate, e.n),
                    })}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
      <div className={cx(styles.tableWrap, !asTable && styles.srOnly)}>
        <EdgeTable edges={tableEdges} onOpen={onOpenEdge} />
      </div>
    </Card>
  );
}
