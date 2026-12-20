/**
 * Hand-rolled RFC 4648 base64 (standard alphabet, `=` padding) so `core` needs neither Node's `Buffer` nor the
 * browser-only `btoa`. The decoder is STRICT and canonical: wrong length, characters outside the alphabet, padding
 * anywhere but the end, and non-zero trailing bits all return `null`, so `base64Encode(base64Decode(s)) === s`.
 */
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const PAD = 61; // '='

export function base64Encode(bytes: Uint8Array): string {
  const out = new Uint8Array(Math.ceil(bytes.length / 3) * 4);
  let o = 0;
  let acc = 0;
  let bits = 0;
  for (const b of bytes) {
    acc = (acc << 8) | b;
    bits += 8;
    while (bits >= 6) {
      bits -= 6;
      out[o++] = ALPHABET.charCodeAt((acc >> bits) & 63);
    }
    acc &= (1 << bits) - 1;
  }
  if (bits > 0) out[o++] = ALPHABET.charCodeAt((acc << (6 - bits)) & 63);
  while (o < out.length) out[o++] = PAD;
  return new TextDecoder().decode(out);
}

/** Value of a base64 character code, or -1 when it is not in the alphabet. */
function sextet(code: number): number {
  if (code >= 65 && code <= 90) return code - 65; // A-Z
  if (code >= 97 && code <= 122) return code - 71; // a-z → 26..51
  if (code >= 48 && code <= 57) return code + 4; // 0-9 → 52..61
  if (code === 43) return 62; // +
  if (code === 47) return 63; // /
  return -1;
}

export function base64Decode(text: string): Uint8Array | null {
  const n = text.length;
  if (n % 4 !== 0) return null;
  let pad = 0;
  if (n > 0 && text.charCodeAt(n - 1) === PAD) pad = text.charCodeAt(n - 2) === PAD ? 2 : 1;
  const out = new Uint8Array((n / 4) * 3 - pad);
  const dataChars = n - pad;
  let o = 0;
  let acc = 0;
  let bits = 0;
  for (let i = 0; i < dataChars; i++) {
    const v = sextet(text.charCodeAt(i));
    if (v < 0) return null; // includes '=' appearing before the final quantum
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[o++] = (acc >> bits) & 255;
      acc &= (1 << bits) - 1;
    }
  }
  return acc === 0 ? out : null; // leftover bits must be zero (canonical encoding)
}
