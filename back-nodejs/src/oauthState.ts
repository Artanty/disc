import { randomBytes } from 'node:crypto';

/**
 * Pending /auth/google/start -> callback handshakes. The `state` value ties the two
 * requests together, so a forged callback cannot connect an account to this service.
 * Single process, in memory — a restart just means starting the connect again.
 */
export class OauthStateStore {
  private pending = new Map<string, number>();

  constructor(private readonly ttlMs: number) {}

  issue(): string {
    const state = randomBytes(24).toString('hex');
    this.pending.set(state, Date.now() + this.ttlMs);
    this.sweep();
    return state;
  }

  /** True exactly once for a live state; expired and replayed states are refused. */
  consume(state: unknown): boolean {
    if (typeof state !== 'string') return false;
    const until = this.pending.get(state);
    if (until === undefined) return false;
    this.pending.delete(state);
    return Date.now() <= until;
  }

  private sweep(): void {
    const now = Date.now();
    for (const [state, until] of this.pending) {
      if (until < now) this.pending.delete(state);
    }
  }
}
