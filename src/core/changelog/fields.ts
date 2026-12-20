/**
 * Field-catalogue facts (`GET /rest/api/3/field`) needed to read changelogs and issue fields (plan/04 §3-§4).
 *
 * Everything is matched by field NAME once, here, and afterwards by field ID (EC-15: ids survive renames; a deleted
 * field simply drops out of the catalogue and becomes "not detectable"). Candidate ids are ordered numerically so
 * the choice is deterministic when a site has several look-alike fields (e.g. two "Story Points" fields).
 */
import type { FieldMap } from '../types';
import type { RawFieldMeta } from '../raw';

function norm(name: string): string {
  return name.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
}

/** Orders `customfield_10016` / `customfield_9` numerically, anything else lexically after them. */
function compareFieldIds(a: string, b: string): number {
  const na = /^customfield_(\d+)$/.exec(a);
  const nb = /^customfield_(\d+)$/.exec(b);
  if (na?.[1] !== undefined && nb?.[1] !== undefined) {
    const d = Number(na[1]) - Number(nb[1]);
    if (d !== 0) return d;
  } else if (na?.[1] !== undefined) {
    return -1;
  } else if (nb?.[1] !== undefined) {
    return 1;
  }
  return a < b ? -1 : a > b ? 1 : 0;
}

const AC_NAME = /\bacceptance criteri(?:a|on)\b/;
const ESTIMATE_NAME = /^(?:story points?|story point estimate|original story points?)$/;
const EPIC_LINK_SCHEMA = 'com.pyxis.greenhopper.jira:gh-epic-link';

/** Estimate fields must be numeric when the schema says anything at all. */
function isNumeric(f: RawFieldMeta): boolean {
  const type = f.schema?.type;
  return type === undefined || type === 'number';
}

export function buildFieldMap(fields: readonly RawFieldMeta[]): FieldMap {
  const ac: string[] = [];
  const estimate: string[] = [];
  const flagged: string[] = [];
  const epic: string[] = [];

  const list: readonly unknown[] = Array.isArray(fields) ? fields : [];
  for (const candidate of list) {
    if (typeof candidate !== 'object' || candidate === null) continue;
    const f = candidate as RawFieldMeta;
    if (typeof f.id !== 'string' || f.id.trim() === '' || typeof f.name !== 'string') continue;
    const id = f.id.trim();
    const name = norm(f.name);
    const custom = f.custom === true || id.startsWith('customfield_');

    if (custom && AC_NAME.test(name)) ac.push(id);
    if (custom && ESTIMATE_NAME.test(name) && isNumeric(f)) estimate.push(id);
    if (custom && name === 'flagged') flagged.push(id);
    if (custom && (name === 'epic link' || f.schema?.custom === EPIC_LINK_SCHEMA)) epic.push(id);
  }

  ac.sort(compareFieldIds);
  estimate.sort(compareFieldIds);
  flagged.sort(compareFieldIds);
  epic.sort(compareFieldIds);

  const acFieldId = ac[0];
  const flaggedFieldId = flagged[0];
  const epicLinkFieldId = epic[0];
  return {
    estimateFieldIds: [...new Set(estimate)],
    ...(acFieldId !== undefined ? { acFieldId } : {}),
    ...(flaggedFieldId !== undefined ? { flaggedFieldId } : {}),
    ...(epicLinkFieldId !== undefined ? { epicLinkFieldId } : {}),
  };
}
