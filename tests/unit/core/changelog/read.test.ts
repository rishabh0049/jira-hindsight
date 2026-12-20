import { describe, expect, it } from 'vitest';
import { adf } from '@tests/support/builders';
import {
  fromIsSet,
  historyOrdinal,
  idString,
  isRecord,
  makeItemClassifier,
  measureField,
  measureHistoryString,
  readOwnId,
  readOwnString,
  readText,
  toIsSet,
  tokenCount,
} from '@/core/changelog/read';
import type { ParsedItem } from '@/core/changelog/read';
import type { FieldMap } from '@/core/types';

const FIELDS: FieldMap = {
  acFieldId: 'customfield_10050',
  estimateFieldIds: ['customfield_10016'],
  flaggedFieldId: 'customfield_10021',
  epicLinkFieldId: 'customfield_10014',
};

const item = (over: Partial<ParsedItem>): ParsedItem => ({
  kind: null,
  fieldKey: '',
  from: null,
  to: null,
  fromStr: null,
  toStr: null,
  ...over,
});

describe('read helpers — strict own-property readers', () => {
  it('readText trims, and a blank value is null (not the empty string)', () => {
    expect(readText({ a: '  x  ' }, 'a')).toBe('x');
    expect(readText({ a: '   ' }, 'a')).toBeNull();
    expect(readText({ a: '' }, 'a')).toBeNull();
    expect(readText({ a: 5 }, 'a')).toBeNull();
    expect(readText({}, 'a')).toBeNull();
  });

  it('idString trims strings, stringifies only FINITE numbers and rejects everything else', () => {
    expect(idString('  12 ')).toBe('12');
    expect(idString('   ')).toBeNull();
    expect(idString(12)).toBe('12');
    expect(idString(0)).toBe('0');
    expect(idString(Number.NaN)).toBeNull();
    expect(idString(Number.POSITIVE_INFINITY)).toBeNull();
    expect(idString(Number.NEGATIVE_INFINITY)).toBeNull();
    expect(idString(null)).toBeNull();
    expect(idString({})).toBeNull();
    expect(idString(true)).toBeNull();
  });

  it('readOwnId / readOwnString never read from a non-object or from the prototype chain', () => {
    expect(readOwnId(null, 'a')).toBeNull();
    expect(readOwnId(undefined, 'a')).toBeNull();
    expect(readOwnId('abc', 'length')).toBeNull(); // a string has a `length`, but it is not an object
    expect(readOwnId(42, 'toFixed')).toBeNull();
    expect(readOwnString('abc', 'length')).toBeNull();
    expect(readOwnString({}, 'toString')).toBeNull(); // Object.prototype.toString must never leak out
    expect(readOwnString(Object.create({ a: 'inherited' }), 'a')).toBeNull();
    expect(readOwnId({ a: 7 }, 'a')).toBe('7');
    expect(readOwnId({ a: ' 7 ' }, 'a')).toBe('7');
    expect(readOwnId({ a: Number.NaN }, 'a')).toBeNull();
    expect(readOwnString({ toString: 'real' }, 'toString')).toBe('real');
  });

  it('isRecord is true only for plain non-null, non-array objects', () => {
    expect(isRecord({})).toBe(true);
    expect(isRecord([])).toBe(false);
    expect(isRecord(null)).toBe(false);
    expect(isRecord('x')).toBe(false);
  });

  it('historyOrdinal uses the numeric id and falls back to the ORIGINAL INDEX for blank / non-numeric ids', () => {
    expect(historyOrdinal('10001', 3)).toBe(10001);
    expect(historyOrdinal(10002, 3)).toBe(10002);
    expect(historyOrdinal(' 7 ', 3)).toBe(7);
    expect(historyOrdinal(null, 7)).toBe(7);
    expect(historyOrdinal(undefined, 8)).toBe(8);
    expect(historyOrdinal('', 3)).toBe(3);
    expect(historyOrdinal('abc', 4)).toBe(4);
    expect(historyOrdinal(Number.NaN, 5)).toBe(5);
  });

  it('tokenCount counts whitespace-separated tokens (labels)', () => {
    expect(tokenCount(null)).toBe(0);
    expect(tokenCount('')).toBe(0);
    expect(tokenCount('   ')).toBe(0);
    expect(tokenCount('a')).toBe(1);
    expect(tokenCount('  a   b\tc\n')).toBe(3);
  });
});

describe('read helpers — text measurement', () => {
  it('measureField: absent ⇒ empty, plain strings are trimmed, ADF documents are rendered in full mode', () => {
    expect(measureField(null)).toEqual({ len: 0, hasAC: false });
    expect(measureField(undefined)).toEqual({ len: 0, hasAC: false });
    expect(measureField('  hello  ')).toEqual({ len: 5, hasAC: false });
    expect(measureField(adf.doc(adf.p('Acceptance criteria: x'), adf.codeBlock('code')))).toEqual({
      len: 'Acceptance criteria: x\ncode'.length,
      hasAC: true,
    });
  });

  it('measureHistoryString: plain text is measured as is (trimmed)', () => {
    expect(measureHistoryString(null)).toEqual({ len: 0, hasAC: false });
    expect(measureHistoryString('  abc  ')).toEqual({ len: 3, hasAC: false });
    expect(measureHistoryString('given a when b then c').hasAC).toBe(true);
  });

  const ADF_JSON = JSON.stringify(adf.doc(adf.p('hello'), adf.codeBlock('abcdefghij')));

  it('an ADF document sent as a JSON STRING is rendered (code included), also behind leading whitespace', () => {
    const rendered = 'hello\nabcdefghij';
    expect(measureHistoryString(ADF_JSON).len).toBe(rendered.length);
    expect(measureHistoryString(`\n  \t${ADF_JSON}`).len).toBe(rendered.length);
  });

  it('JSON that is not an ADF document is measured as raw text (no accidental ADF rendering)', () => {
    const plainJson = '{"a":"bbbbbbbbbbbbbbbbbbbb"}';
    expect(measureHistoryString(plainJson).len).toBe(plainJson.length);
    // a stray `"type":"doc"` far beyond the first 200 characters is not a hint
    const late = `{"x":"${'y'.repeat(250)}","type":"doc","content":[]}`;
    expect(measureHistoryString(late).len).toBe(late.length);
    // starts with `[`, not `{`: raw text even though it contains an ADF document
    const arrayWrapped = `[${ADF_JSON}]`;
    expect(measureHistoryString(arrayWrapped).len).toBe(arrayWrapped.length);
    // looks like ADF JSON but is truncated/invalid: falls back to the raw text, never throws
    const broken = '{"type":"doc","content":[';
    expect(measureHistoryString(broken).len).toBe(broken.length);
  });
});

describe('makeItemClassifier', () => {
  const classify = makeItemClassifier(FIELDS);

  it('non-record items are rejected (null), arrays included', () => {
    for (const junk of [null, undefined, 'status', 7, [], [{ fieldId: 'status' }]]) {
      expect(classify(junk)).toBeNull();
    }
  });

  it('system fields classify by fieldId, then by (lower-cased, NFKC) display name', () => {
    expect(classify({ fieldId: 'status', from: '1', to: '2' })?.kind).toBe('status');
    expect(classify({ field: 'Fix Version' })?.kind).toBe('fixVersion');
    expect(classify({ field: '  ＬＡＢＥＬＳ ' })?.kind).toBe('labels'); // full-width, padded
    expect(classify({ fieldId: 'whatever', field: 'Assignee' })?.kind).toBe('assignee');
    expect(classify({ fieldId: 'issuekey' })?.kind).toBe('move');
    expect(classify({ field: 'unknown field' })?.kind).toBeNull();
    expect(classify({})?.kind).toBeNull();
  });

  it('catalogue ids win: AC, estimate, flagged and epic-link fields by id', () => {
    expect(classify({ fieldId: 'customfield_10050', fieldtype: 'custom' })?.kind).toBe('ac');
    expect(classify({ fieldId: 'customfield_10016', fieldtype: 'custom' })?.kind).toBe('estimate');
    expect(classify({ fieldId: 'customfield_10021', fieldtype: 'custom' })?.kind).toBe('flag');
    expect(classify({ fieldId: 'customfield_10014', fieldtype: 'custom' })?.kind).toBe('parent');
  });

  it('a CUSTOM field can never impersonate a system field, by id or by name', () => {
    expect(classify({ fieldId: 'status', fieldtype: 'custom' })?.kind).toBeNull();
    expect(classify({ fieldId: 'labels', fieldtype: 'CUSTOM' })?.kind).toBeNull();
    expect(classify({ field: 'Status', fieldtype: 'custom' })?.kind).toBeNull();
    // …except the two custom fields that are recognised by name
    expect(classify({ field: 'Flagged', fieldtype: 'custom' })?.kind).toBe('flag');
    expect(classify({ field: 'Epic Link', fieldtype: 'custom' })?.kind).toBe('parent');
  });

  it('fieldKey is the fieldId, else the normalised display name (never a placeholder)', () => {
    expect(classify({ fieldId: 'parent', field: 'Parent' })?.fieldKey).toBe('parent');
    expect(classify({ field: 'Epic Link', fieldtype: 'custom' })?.fieldKey).toBe('epic link');
    expect(classify({})?.fieldKey).toBe('');
  });

  it('from/to/fromString/toString are read as OWN properties only', () => {
    const parsed = classify({
      fieldId: 'status',
      from: 1,
      to: '2',
      fromString: 'A',
      toString: 'B',
    });
    expect(parsed).toMatchObject({ from: '1', to: '2', fromStr: 'A', toStr: 'B' });
    const bare = classify({ fieldId: 'status' });
    expect(bare).toMatchObject({ from: null, to: null, fromStr: null, toStr: null });
  });
});

describe('fromIsSet / toIsSet', () => {
  it('a side is set when its id OR its display string holds a non-blank value', () => {
    expect(fromIsSet(item({ from: '1' }))).toBe(true);
    expect(fromIsSet(item({ fromStr: 'x' }))).toBe(true);
    expect(fromIsSet(item({ fromStr: '   ' }))).toBe(false);
    expect(fromIsSet(item({}))).toBe(false);
    expect(toIsSet(item({ to: '1' }))).toBe(true);
    expect(toIsSet(item({ toStr: 'x' }))).toBe(true);
    expect(toIsSet(item({ toStr: '\t ' }))).toBe(false);
    expect(toIsSet(item({}))).toBe(false);
  });
});
