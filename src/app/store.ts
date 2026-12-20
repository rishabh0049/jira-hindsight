/**
 * Typed, validated reads over StoragePort. A stored value that fails its schema is CORRUPT (tampering, drift or
 * a partial write from an older schema) and surfaces as `CORRUPT_BLOCK` — never as trusted data.
 */
import type { z } from 'zod';
import { appError, fail, ok } from '../shared/result';
import type { Result } from '../shared/result';
import type { StoragePort } from './ports/storage';

export async function readValidated<S extends z.ZodType>(
  storage: StoragePort,
  key: string,
  schema: S,
): Promise<Result<z.infer<S> | undefined>> {
  const raw = await storage.get<unknown>(key);
  if (!raw.success) return raw;
  if (raw.data === undefined) return ok(undefined);
  const parsed = schema.safeParse(raw.data);
  if (!parsed.success) {
    return fail(
      appError('CORRUPT_BLOCK', 'Stored record failed validation.', {
        retryable: false,
        details: { key: key.split(':')[0] ?? 'unknown' },
      }),
    );
  }
  return ok(parsed.data);
}
