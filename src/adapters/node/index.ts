import type { CompressorPort, CryptoPort } from '../../app/ports';
import { createNodeCompressor } from './compressor';
import type { NodeCompressorOptions } from './compressor';
import { createNodeCrypto } from './crypto';

export {
  createNodeCompressor,
  CompressionError,
  DEFAULT_MAX_DECOMPRESSED_BYTES,
} from './compressor';
export type { CompressionErrorCode, NodeCompressorOptions } from './compressor';
export { createNodeCrypto, hmacHex, randomHex, sha256Hex, timingSafeEqual } from './crypto';

export interface NodeAdapters {
  crypto: CryptoPort;
  compressor: CompressorPort;
}

export function createNodeAdapters(
  options: { compressor?: NodeCompressorOptions } = {},
): NodeAdapters {
  return {
    crypto: createNodeCrypto(),
    compressor: createNodeCompressor(options.compressor),
  };
}
