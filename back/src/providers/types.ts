import type { Readable } from 'node:stream';
import type { AuthType, Creds } from '../types.js';

/** What a provider needs to know about a disc to act on it. */
export interface DiscRef {
  id: number;
  discType: string;
  authType: AuthType;
  creds: Creds;
  /** remote folder uploads go into; null = the account root */
  rootFolderId: string | null;
}

export interface InspectResult {
  accEmail: string;
  /** null = the provider does not tell */
  quotaTotalBytes: number | null;
  quotaUsedBytes: number | null;
}

export interface UploadInput {
  folderId: string | null;
  filename: string;
  mimeType: string;
  body: Readable;
  /** known when the bytes already sat on disk; null when streaming blind */
  sizeBytes: number | null;
}

export interface UploadResult {
  remoteFileId: string;
  sizeBytes: number | null;
  mimeType: string | null;
}

export interface OpenedFile {
  stream: Readable;
  sizeBytes: number | null;
  mimeType: string | null;
  filename: string | null;
}

/**
 * One storage backend (Google Drive, later yandex / dropbox / s3). Implementations throw
 * ProviderError; they never touch the database and never see HTTP.
 */
export interface StorageProvider {
  /** Prove the credentials work and report who the account is and how much room it has. */
  inspect(disc: DiscRef): Promise<InspectResult>;
  /** Find or create the app folder in the account's own drive; returns its remote id. */
  ensureFolder(disc: DiscRef, name: string): Promise<string>;
  upload(disc: DiscRef, input: UploadInput): Promise<UploadResult>;
  /** Resolves once the bytes are confirmed readable; the stream is handed over unpiped. */
  openRead(disc: DiscRef, remoteFileId: string): Promise<OpenedFile>;
  /** Deleting something that is already gone is not an error. */
  remove(disc: DiscRef, remoteFileId: string): Promise<void>;
  /** Optional goodbye when the disc is removed here — e.g. ask the provider to forget the token. */
  disconnect?(disc: DiscRef): Promise<void>;
}
