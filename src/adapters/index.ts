import { createNodeAdapters } from './node';
import type { NodeAdapters } from './node';
import { createForgeAdapters } from './forge';
import type { CreateForgeAdaptersOptions, ForgeAdapters } from './forge';

export type Adapters = ForgeAdapters & NodeAdapters;

/** Every concrete port implementation the handlers need, in one call. */
export function createAdapters(options: CreateForgeAdaptersOptions = {}): Adapters {
  return { ...createForgeAdapters(options), ...createNodeAdapters() };
}

export { createForgeAdapters } from './forge';
export { createNodeAdapters } from './node';
export type { CreateForgeAdaptersOptions, ForgeAdapters } from './forge';
export type { NodeAdapters } from './node';
