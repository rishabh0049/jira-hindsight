import { describe, expect, it } from 'vitest';
import type { TrendsDTO } from '@shared/defs';
import { toCsv } from '@ui/lib/download';
import { trendsFixture } from '../../../tests/mocks/fixtures';
import { CSV_HEADER, exportMeta, settingsHash, trendsCsvRows, trendsJson } from './exportModel';

/** Minimal RFC 4180 parser (quotes, doubled quotes, CRLF) used to prove `toCsv` round-trips. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += String(c);
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      row.push(cell);
      cell = '';
    } else if (c === '\r' && text[i + 1] === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      i++;
    } else cell += String(c);
  }
  row.push(cell);
  rows.push(row);
  return rows;
}

const settings = { windowHours: 72, lossThreshold: 25, lookbackDays: 90 };

describe('export model', () => {
  const data = trendsFixture({ mode: 'live', weeks: 8 });
  const meta = exportMeta('PROJ', data, settings);

  it('CSV round-trips: header, row count, numbers, snapshot seq and settings in every row', () => {
    const rows = trendsCsvRows(data, meta);
    const parsed = parseCsv(toCsv(rows));
    expect(parsed[0]).toEqual([...CSV_HEADER]);
    const expected = 1 + data.overall.length + data.byEdge.reduce((s, e) => s + e.points.length, 0);
    expect(parsed).toHaveLength(expected);
    const idx = (name: (typeof CSV_HEADER)[number]): number => CSV_HEADER.indexOf(name);
    for (const [i, r] of parsed.slice(1).entries()) {
      const src = rows[i + 1] ?? [];
      expect(r).toHaveLength(CSV_HEADER.length);
      expect(r[idx('snapshot_seq')]).toBe(String(data.seq));
      expect(r[idx('settings_hash')]).toBe(meta.settingsHash);
      expect(r[idx('window_hours')]).toBe('72');
      expect(Number(r[idx('n')])).toBe(src[idx('n')]);
      expect(Number(r[idx('rate')])).toBeCloseTo(Number(src[idx('rate')]), 6);
      expect(Number(r[idx('ci_low')])).toBeLessThanOrEqual(Number(r[idx('rate')]) + 1e-9);
      expect(Number(r[idx('ci_high')])).toBeGreaterThanOrEqual(Number(r[idx('rate')]) - 1e-9);
      expect(['true', 'false']).toContain(r[idx('partial')]);
    }
    expect(parsed.at(-1)?.[idx('partial')]).toBe('true');
  });

  it('neutralises CSV injection and still round-trips commas, quotes and newlines in labels', () => {
    const evil: TrendsDTO = {
      ...data,
      overall: [],
      byEdge: [
        {
          edgeId: 'define>build',
          label: '=HYPERLINK("http://evil","x"),\nsecond line',
          points: data.overall.slice(0, 1),
        },
        { edgeId: 'build>review', label: '@SUM(A1)', points: data.overall.slice(0, 1) },
        { edgeId: 'build>agent', label: '+1+1', points: data.overall.slice(0, 1) },
        { edgeId: 'review>verify', label: '-2+3', points: data.overall.slice(0, 1) },
      ],
    };
    const parsed = parseCsv(toCsv(trendsCsvRows(evil, meta)));
    const labelCol = CSV_HEADER.indexOf('label');
    const labels = parsed.slice(1).map((r) => r[labelCol]);
    expect(labels[0]).toBe('\'=HYPERLINK("http://evil","x"),\nsecond line');
    expect(labels[1]).toBe("'@SUM(A1)");
    expect(labels[2]).toBe("'+1+1");
    expect(labels[3]).toBe("'-2+3");
    for (const l of labels) expect(/^[=+\-@]/.test(l ?? '')).toBe(false);
    expect(parsed.every((r) => r.length === CSV_HEADER.length)).toBe(true);
  });

  it('JSON carries snapshot, settings, hash, proof and per-edge totals', () => {
    const j = trendsJson(data, meta) as {
      meta: {
        snapshot: { seq: number; source: string };
        settings: unknown;
        settingsHash: string;
        minSupport: number;
      };
      edges: { totals: { n: number; k: number }; points: unknown[] }[];
      proof: unknown;
    };
    expect(j.meta.snapshot.seq).toBe(data.seq);
    expect(j.meta.settings).toEqual(settings);
    expect(j.meta.settingsHash).toBe(meta.settingsHash);
    expect(j.meta.minSupport).toBe(15);
    expect(j.proof).toEqual(data.proof);
    const first = data.byEdge[0];
    expect(j.edges[0]?.totals.n).toBe(first?.points.reduce((s, p) => s + p.n, 0));
    expect(JSON.parse(JSON.stringify(j))).toEqual(j);
  });

  it('settings hash is stable, order-insensitive for maps, and changes with settings', () => {
    expect(settingsHash(null)).toBe('unknown');
    const a = settingsHash({
      ...settings,
      issueTypes: ['Bug', 'Story'],
      statusOverrides: { '1': 'build', '2': 'review' },
    });
    const b = settingsHash({
      ...settings,
      issueTypes: ['Story', 'Bug'],
      statusOverrides: { '2': 'review', '1': 'build' },
    });
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{8}$/);
    expect(settingsHash({ ...settings, lossThreshold: 30 })).not.toBe(settingsHash(settings));
    const noSettings = exportMeta('PROJ', data, null);
    expect(trendsCsvRows(data, noSettings)[1]?.slice(-3)).toEqual([null, null, null]);
  });
});
