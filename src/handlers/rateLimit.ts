/** Per-user in-memory token bucket (STRIDE: DoS). Per cold-start instance only — platform limits are the global backstop. */

/** Shared interactive budget for the Custom UI resolver and the Rovo/MCP router. */
export const INTERACTIVE_RATE = { burst: 30, perSecond: 10 } as const;

export interface RateLimiterOptions {
  burst: number;
  perSecond: number;
  now: () => number;
  /** Max tracked users; oldest entries are evicted beyond it (bounded memory). */
  maxKeys?: number;
}

export interface Take {
  allowed: boolean;
  retryAfterSec: number;
}

export class TokenBucketLimiter {
  private readonly buckets = new Map<string, { tokens: number; at: number }>();
  private readonly maxKeys: number;

  constructor(private readonly opts: RateLimiterOptions) {
    this.maxKeys = opts.maxKeys ?? 5000;
  }

  take(key: string): Take {
    const now = this.opts.now();
    const prev = this.buckets.get(key);
    const refilled = Math.min(
      this.opts.burst,
      (prev?.tokens ?? this.opts.burst) +
        (prev ? ((now - prev.at) / 1000) * this.opts.perSecond : 0),
    );
    this.buckets.delete(key);
    if (refilled >= 1) {
      this.buckets.set(key, { tokens: refilled - 1, at: now });
      this.evict();
      return { allowed: true, retryAfterSec: 0 };
    }
    this.buckets.set(key, { tokens: refilled, at: now });
    this.evict();
    return {
      allowed: false,
      retryAfterSec: Math.max(1, Math.ceil((1 - refilled) / this.opts.perSecond)),
    };
  }

  get size(): number {
    return this.buckets.size;
  }

  private evict(): void {
    while (this.buckets.size > this.maxKeys) {
      const oldest = this.buckets.keys().next();
      if (oldest.done === true) return;
      this.buckets.delete(oldest.value);
    }
  }
}
