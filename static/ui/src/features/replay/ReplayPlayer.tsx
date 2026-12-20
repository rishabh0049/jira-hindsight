import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import type { ReplayDTO } from '@shared/defs';
import { DAY_MS, HOUR_MS } from '@shared/vocab';
import { useFormatters } from '@ui/lib/format';
import { t } from '@ui/lib/i18n/messages';
import { LOSS_BOUNDARIES, LOSS_STEPS } from '@ui/lib/lossRamp';
import { Banner } from '../../components/Banner';
import { Button } from '../../components/Button';
import { DataTable } from '../../components/DataTable';
import type { Column } from '../../components/DataTable';
import { ChevronIcon, PauseIcon, PlayIcon, RefreshIcon } from '../../components/Icons';
import { LiveRegion, useLiveMessage } from '../../components/LiveRegion';
import {
  buildLayout,
  createDotBuffer,
  createReplayEngine,
  dailySummary,
  MAX_RENDERED_EVENTS,
} from './replayEngine';
import type { DaySummary } from './replayEngine';
import styles from './Replay.module.css';

export const SPEEDS = [1, 4, 16] as const;
export type Speed = (typeof SPEEDS)[number];
/** At 1x the whole range plays in this many seconds. */
const BASE_SECONDS = 60;

export interface ReplayPlayerProps {
  data: ReplayDTO;
  lossThreshold: number;
  reducedMotion: boolean;
}

function scoreRange(step: number): string {
  const lo = step === 1 ? 0 : Math.round((LOSS_BOUNDARIES[step - 2] ?? 0) * 100);
  const hi = LOSS_BOUNDARIES[step - 1];
  return hi === undefined ? `${lo}+` : `${lo}–${Math.round(hi * 100) - 1}`;
}

export function ReplayPlayer({ data, lossThreshold, reducedMotion }: ReplayPlayerProps) {
  const fmt = useFormatters();
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const { from, to } = data;
  const rendered = Math.min(data.events.length, MAX_RENDERED_EVENTS);
  const cut = data.truncated || data.events.length > MAX_RENDERED_EVENTS;

  const layout = useMemo(() => buildLayout(data.events.map((e) => e.edgeId)), [data.events]);
  const engine = useMemo(
    () => createReplayEngine(data.events, layout, { from, to }),
    [data.events, layout, from, to],
  );
  const buffer = useMemo(() => createDotBuffer(Math.max(1, engine.size)), [engine]);
  const days = useMemo(
    () => dailySummary(data.events.slice(0, MAX_RENDERED_EVENTS), from, to, lossThreshold),
    [data.events, from, to, lossThreshold],
  );

  const [time, setTime] = useState(from);
  const [playing, setPlaying] = useState(!reducedMotion);
  const [speed, setSpeed] = useState<Speed>(1);
  const [day, setDay] = useState(0);
  const [announcement, announce] = useLiveMessage();
  const timeRef = useRef(time);
  useEffect(() => {
    timeRef.current = time;
  }, [time]);
  // Reduced motion can switch on at any moment: it wins over a running animation immediately.
  const running = playing && !reducedMotion;

  useEffect(() => {
    if (!running) return undefined;
    const perMs = (to - from) / (BASE_SECONDS * 1000);
    let last: number | null = null;
    let id = 0;
    const tick = (ts: number): void => {
      const dt = last === null ? 0 : ts - last;
      last = ts;
      const next = Math.min(to, timeRef.current + dt * perMs * speed);
      timeRef.current = next;
      setTime(next);
      if (next >= to) setPlaying(false);
      else id = requestAnimationFrame(tick);
    };
    id = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(id);
    };
  }, [running, speed, from, to]);

  const clamp = (v: number): number => Math.min(to, Math.max(from, v));
  const seek = (v: number): void => {
    setPlaying(false);
    setTime(clamp(v));
  };
  const togglePlay = (): void => {
    if (running) setPlaying(false);
    else {
      if (time >= to) setTime(from);
      setPlaying(true);
    }
  };

  const onScrubKey = (e: KeyboardEvent<HTMLInputElement>): void => {
    const delta: Record<string, number> = {
      ArrowRight: HOUR_MS,
      ArrowUp: HOUR_MS,
      ArrowLeft: -HOUR_MS,
      ArrowDown: -HOUR_MS,
      PageUp: DAY_MS,
      PageDown: -DAY_MS,
    };
    const d = delta[e.key];
    if (d !== undefined) {
      e.preventDefault();
      seek(time + d);
    } else if (e.key === 'Home') {
      e.preventDefault();
      seek(from);
    } else if (e.key === 'End') {
      e.preventDefault();
      seek(to);
    }
  };

  const dayIndex = Math.min(day, days.length - 1);
  const current = days[dayIndex];
  const dayStart = from + dayIndex * DAY_MS;
  const stepDays = (delta: number): void => {
    const next = Math.min(days.length - 1, Math.max(0, dayIndex + delta));
    setDay(next);
    const d = days[next];
    if (d) {
      announce(
        `${t('replay.step.current', { day: next + 1, days: days.length, date: fmt.date(d.dayStart) })} ${t('replay.step.summary', { n: fmt.number(d.n), losses: fmt.number(d.losses) })}`,
      );
    }
  };

  const count = reducedMotion
    ? engine.dayDots(dayStart, dayStart + DAY_MS, buffer)
    : engine.visibleAt(time, buffer);
  const dots = [];
  for (let i = 0; i < count; i++) {
    const step = buffer.step[i] ?? 1;
    dots.push(
      <circle
        key={buffer.id[i]}
        cx={buffer.x[i] ?? 0}
        cy={buffer.y[i] ?? 0}
        r={2.5 + step * 0.8}
        opacity={buffer.opacity[i] ?? 1}
        className={`${styles[`dot${step}`]} ${step >= 4 ? styles.ring : ''}`}
      />,
    );
  }

  const shown = reducedMotion
    ? days.slice(0, dayIndex + 1).reduce((s, d) => s + d.n, 0)
    : engine.countThrough(time);

  const columns: Column<DaySummary>[] = [
    {
      id: 'day',
      header: t('replay.table.day'),
      rowHeader: true,
      cell: (d) => fmt.date(d.dayStart),
    },
    { id: 'n', header: t('replay.table.n'), align: 'end', cell: (d) => fmt.number(d.n) },
    {
      id: 'losses',
      header: t('replay.table.losses'),
      align: 'end',
      cell: (d) => fmt.number(d.losses),
    },
    {
      id: 'rate',
      header: t('replay.table.rate'),
      align: 'end',
      cell: (d) => (d.n === 0 ? t('common.dash') : fmt.rate(d.losses / d.n, d.n)),
    },
    {
      id: 'mean',
      header: t('replay.table.mean'),
      align: 'end',
      cell: (d) => (d.meanScore === null ? t('common.dash') : fmt.number(Math.round(d.meanScore))),
    },
  ];
  const table = (
    <DataTable
      caption={t('replay.table.caption')}
      columns={columns}
      rows={days}
      rowKey={(d) => String(d.dayStart)}
      dense
    />
  );

  const hintId = `rp-hint-${uid}`;
  const timeText = fmt.dateTime(time);

  return (
    <div className={styles.player}>
      {cut ? (
        <Banner tone="info" title={t('replay.truncated.title')}>
          {t('replay.truncated.body', {
            total: fmt.number(Math.max(data.total, data.events.length)),
            shown: fmt.number(rendered),
          })}
        </Banner>
      ) : null}

      <svg
        className={styles.svg}
        viewBox={`0 0 ${layout.width} ${layout.height}`}
        role="img"
        aria-label={t('replay.chart.label')}
        aria-describedby={`rp-desc-${uid}`}
        focusable="false"
      >
        <desc id={`rp-desc-${uid}`}>{t('replay.chart.desc')}</desc>
        {layout.lanes.map((l) => (
          <line key={l.edgeId} x1={l.x0} x2={l.x1} y1={l.y} y2={l.y} className={styles.lane} />
        ))}
        {layout.stages.map((s) => (
          <g key={s.id}>
            <rect
              x={s.x - 3}
              y={22}
              width={6}
              height={layout.height - 30}
              rx={2}
              className={styles.stageBar}
            />
            <text x={s.x} y={14} textAnchor="middle" className={styles.stageLabel}>
              {s.label}
            </text>
          </g>
        ))}
        {dots}
      </svg>

      <ul className={styles.legend} aria-label={t('replay.legend.label')}>
        {LOSS_STEPS.map((step) => (
          <li key={step}>
            <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
              <circle
                cx="8"
                cy="8"
                r={2.5 + step * 0.8}
                className={`${styles[`dot${step}`]} ${step >= 4 ? styles.ring : ''}`}
              />
            </svg>
            {t('replay.legend.step', { range: scoreRange(step) })}
          </li>
        ))}
      </ul>

      {reducedMotion ? (
        <section className={styles.stepper} aria-labelledby={`rp-step-${uid}`}>
          <h3 id={`rp-step-${uid}`} className={styles.subheading}>
            {t('replay.step.heading')}
          </h3>
          <p className={styles.muted}>{t('replay.step.notice')}</p>
          <div className={styles.row}>
            <Button
              iconBefore={<ChevronIcon direction="left" />}
              disabled={dayIndex <= 0}
              onClick={() => {
                stepDays(-1);
              }}
            >
              {t('replay.step.prev')}
            </Button>
            <Button
              iconAfter={<ChevronIcon direction="right" />}
              disabled={dayIndex >= days.length - 1}
              onClick={() => {
                stepDays(1);
              }}
            >
              {t('replay.step.next')}
            </Button>
          </div>
          <p>
            <strong>
              {t('replay.step.current', {
                day: dayIndex + 1,
                days: days.length,
                date: fmt.date(dayStart),
              })}
            </strong>
          </p>
          {current ? (
            <p>
              {t('replay.step.summary', {
                n: fmt.number(current.n),
                losses: fmt.number(current.losses),
              })}
            </p>
          ) : null}
          <p>{t('replay.counter', { shown: fmt.number(shown), total: fmt.number(engine.size) })}</p>
          {table}
          <LiveRegion message={announcement} />
        </section>
      ) : (
        <>
          <div className={styles.row} role="group" aria-label={t('replay.controls.label')}>
            <Button
              variant="primary"
              iconBefore={running ? <PauseIcon /> : time >= to ? <RefreshIcon /> : <PlayIcon />}
              onClick={togglePlay}
            >
              {running ? t('replay.pause') : time >= to ? t('replay.restart') : t('replay.play')}
            </Button>
            <div role="group" aria-label={t('replay.speed.label')} className={styles.speeds}>
              {SPEEDS.map((s) => (
                <Button
                  key={s}
                  size="sm"
                  variant={s === speed ? 'primary' : 'secondary'}
                  aria-pressed={s === speed}
                  aria-label={t('replay.speed.aria', { speed: s })}
                  onClick={() => {
                    setSpeed(s);
                  }}
                >
                  {t('replay.speed.option', { speed: s })}
                </Button>
              ))}
            </div>
          </div>
          <div className={styles.scrubber}>
            <label htmlFor={`rp-range-${uid}`}>{t('replay.scrubber.label')}</label>
            <input
              id={`rp-range-${uid}`}
              type="range"
              min={from}
              max={to}
              step={HOUR_MS}
              value={Math.round(time)}
              aria-valuetext={timeText}
              aria-describedby={hintId}
              onChange={(e) => {
                seek(Number(e.target.value));
              }}
              onKeyDown={onScrubKey}
            />
            <p id={hintId} className={styles.muted}>
              {t('replay.scrubber.hint')}
            </p>
          </div>
          <p className={styles.readout}>
            <span>{t('replay.time.now', { time: timeText })}</span>
            <span>
              {t('replay.counter', { shown: fmt.number(shown), total: fmt.number(engine.size) })}
            </span>
          </p>
          <details className={styles.details}>
            <summary>{t('replay.table.toggle')}</summary>
            {table}
          </details>
        </>
      )}
    </div>
  );
}
