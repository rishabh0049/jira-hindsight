import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

export const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));
export const DEFAULT_MANIFEST_PATH = resolve(REPO_ROOT, 'manifest.yml');

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type ManifestDoc = Record<string, unknown>;

export interface LoadedManifest {
  path: string;
  text: string;
  /** UTF-8 byte size of the file as deployed. */
  bytes: number;
  doc: ManifestDoc;
}

/** Strict YAML parse: duplicate keys are an error (they silently shadow modules otherwise). */
export function parseManifest(text: string): ManifestDoc {
  const doc: unknown = parse(text, { strict: true, uniqueKeys: true });
  if (typeof doc !== 'object' || doc === null || Array.isArray(doc)) {
    throw new Error('manifest.yml must contain a YAML mapping at the top level');
  }
  return doc as ManifestDoc;
}

export function loadManifest(path: string = DEFAULT_MANIFEST_PATH): LoadedManifest {
  const text = readFileSync(path, 'utf8');
  return { path, text, bytes: Buffer.byteLength(text, 'utf8'), doc: parseManifest(text) };
}

export function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Reads `doc[a][b]…` returning undefined when any hop is missing / not an object. */
export function getPath(doc: unknown, ...keys: string[]): unknown {
  let cur: unknown = doc;
  for (const k of keys) {
    if (!isRecord(cur)) return undefined;
    cur = cur[k];
  }
  return cur;
}

/** `modules.<name>` as an array of records (empty when absent). */
export function moduleList(doc: ManifestDoc, name: string): Record<string, unknown>[] {
  const v = getPath(doc, 'modules', name);
  return Array.isArray(v) ? (v as unknown[]).filter(isRecord) : [];
}
