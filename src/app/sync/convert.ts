/**
 * Boundary conversions between the zod-validated storage shapes and the branded/readonly core types.
 * Brands are applied ONLY here (after validation), never ad hoc elsewhere.
 */
import { asIssueId } from '../../core/types';
import type { FieldMap, Instance } from '../../core/types';
import type { Catalog, ChunkRecord } from '../records';

type StoredInstance = ChunkRecord['instances'][number];

export function toStoredInstance(i: Instance): StoredInstance {
  return {
    issueId: i.issueId,
    at: i.at,
    from: i.from,
    to: i.to,
    closed: i.closed,
    bulk: i.bulk,
    exposed: i.exposed,
    signals: [...i.signals],
    questions: i.questions,
    reassignCount: i.reassignCount,
    score: i.score,
    present: i.present,
    detect: i.detect,
    ...(i.bk === undefined ? {} : { bk: i.bk }),
  };
}

export function fromStoredInstance(s: StoredInstance): Instance {
  return {
    issueId: asIssueId(s.issueId),
    at: s.at,
    from: s.from,
    to: s.to,
    closed: s.closed,
    bulk: s.bulk,
    exposed: s.exposed,
    signals: s.signals,
    questions: s.questions,
    reassignCount: s.reassignCount,
    score: s.score,
    present: s.present,
    detect: s.detect,
    ...(s.bk === undefined ? {} : { bk: s.bk }),
  };
}

export function toFieldMap(c: Catalog['fieldMap']): FieldMap {
  return {
    estimateFieldIds: c.estimateFieldIds,
    ...(c.acFieldId === undefined ? {} : { acFieldId: c.acFieldId }),
    ...(c.flaggedFieldId === undefined ? {} : { flaggedFieldId: c.flaggedFieldId }),
    ...(c.epicLinkFieldId === undefined ? {} : { epicLinkFieldId: c.epicLinkFieldId }),
  };
}
