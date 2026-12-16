import type { GoogleConfig } from '../config.js';
import { createGoogleDriveProvider } from './googleDrive.js';
import type { StorageProvider } from './types.js';

/** disc_type -> implementation. Backends plug in by registering; nothing else changes. */
export class ProviderRegistry {
  private providers = new Map<string, StorageProvider>();

  register(discType: string, provider: StorageProvider): void {
    this.providers.set(discType, provider);
  }

  get(discType: string): StorageProvider | undefined {
    return this.providers.get(discType);
  }

  /** every disc_type this process can serve */
  types(): string[] {
    return [...this.providers.keys()];
  }
}

export function defaultRegistry(google: GoogleConfig): ProviderRegistry {
  const registry = new ProviderRegistry();
  registry.register('google', createGoogleDriveProvider(google));
  return registry;
}
