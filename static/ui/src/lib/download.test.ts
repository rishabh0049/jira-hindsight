import { describe, expect, it, vi } from 'vitest';
import { downloadBlob, downloadCsv, downloadJson, safeFileName, toCsv } from './download';

/** Minimal RFC 4180 parser used only to prove the round trip. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text.charAt(i);
    if (quoted) {
      if (c === '"' && text.charAt(i + 1) === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      row.push(cell);
      cell = '';
    } else if (c === '\r' && text.charAt(i + 1) === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      i++;
    } else cell += c;
  }
  row.push(cell);
  rows.push(row);
  return rows;
}

describe('toCsv', () => {
  it('round-trips awkward values', () => {
    const rows = [
      ['a', 'b,c', 'say "hi"', 'line1\nline2', 'cr\r\nlf', '', 'ünï, 😀'],
      ['1', 'x'],
    ];
    expect(parseCsv(toCsv(rows))).toEqual(rows);
  });
  it('serialises numbers, booleans, null', () => {
    expect(toCsv([[1.5, -2, true, false, null, undefined, Number.NaN, Infinity]])).toBe(
      '1.5,-2,true,false,,,,',
    );
  });
  it.each(['=1+1', '+SUM(A1)', '-2+3', '@cmd', '\tx', '\rx'])(
    'neutralises formula prefix %j',
    (v) => {
      const cell = parseCsv(toCsv([[v]]))[0]?.[0] ?? '';
      expect(cell).toBe(`'${v}`);
    },
  );
  it('does not alter safe text; empty input is empty', () => {
    expect(toCsv([['plain', 'a-b', 'x=1']])).toBe('plain,a-b,x=1');
    expect(toCsv([])).toBe('');
  });
});

describe('downloads', () => {
  it('safeFileName sanitises', () => {
    expect(safeFileName('../../etc/passwd')).not.toMatch(/[/\\]|^\./);
    expect(safeFileName('  trends 2026.csv ')).toBe('trends_2026.csv');
    expect(safeFileName('   ')).toBe('download');
  });
  it('clicks an anchor with the download attribute and revokes the URL later', () => {
    vi.useFakeTimers();
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      expect(this.download).toBe('a_b.csv');
      expect(this.href).toContain('blob:');
    });
    const revoke = vi.spyOn(URL, 'revokeObjectURL');
    downloadBlob('a b.csv', new Blob(['x']));
    expect(click).toHaveBeenCalledTimes(1);
    expect(document.querySelector('a[download]')).toBeNull();
    vi.advanceTimersByTime(10_001);
    expect(revoke).toHaveBeenCalled();
    vi.useRealTimers();
  });
  it('downloadCsv / downloadJson build the right blobs', async () => {
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    const blobs: Blob[] = [];
    vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => {
      blobs.push(b as Blob);
      return 'blob:x';
    });
    downloadCsv('t.csv', [['a', '=b']]);
    downloadJson('t.json', { a: 1 });
    expect(blobs[0]?.type).toContain('text/csv');
    expect(await blobs[0]?.text()).toContain("a,'=b");
    expect(JSON.parse((await blobs[1]?.text()) ?? '')).toEqual({ a: 1 });
  });
});
