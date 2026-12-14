import { HttpError } from '../errors.js';
import type { DiscStatus } from '../types.js';

/** A provider (Google Drive, ...) refused or failed. `status`/`code` are what the API answers. */
export class ProviderError extends HttpError {
  /** disc status this failure implies; null = keep the current one (transient or unknown) */
  readonly discStatus: DiscStatus | null;

  constructor(status: number, code: string, message: string, discStatus: DiscStatus | null, details?: unknown) {
    super(status, code, message, details);
    this.name = 'ProviderError';
    this.discStatus = discStatus;
  }
}
