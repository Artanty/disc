/** Shared examples for the OpenAPI metadata — what /openapi.json shows as sample responses. */

export const API_KEY_AUTH = { header: 'X-API-Key', template: '{{disc_api_key}}' };
export const ADMIN_AUTH = { header: 'X-Admin-Token', template: '{{disc_admin_token}}' };

export const DISC_EXAMPLE = {
  id: 1,
  name: 'someone',
  accEmail: 'someone@gmail.com',
  accPassSet: false,
  discType: 'google',
  authType: 'oauth2',
  rootFolderId: '0AK…',
  avatarId: null,
  avatarUrl: null,
  quota: { totalBytes: 16106127360, usedBytes: 524288000, freeBytes: 15581838560 },
  priority: 0,
  status: 'active',
  lastError: null,
  lastSyncedAt: '2026-12-14T20:00:00Z',
  createdAt: '2026-12-14T19:00:00Z',
  updatedAt: '2026-12-14T20:00:00Z',
};

export const FILE_EXAMPLE = {
  id: 7,
  publicId: '3f1c9a52-6d3e-4a71-9d0b-2f6f5f0f6a11',
  discId: 1,
  filename: 'cat.jpg',
  path: '/avatars',
  host: 'my-app',
  mimeType: 'image/jpeg',
  sizeBytes: 20480,
  sha256: 'b6a0d…',
  visibility: 'private',
  status: 'active',
  metadata: null,
  createdAt: '2026-12-14T20:01:00Z',
  updatedAt: '2026-12-14T20:01:00Z',
  deletedAt: null,
  downloadUrl: '/files/3f1c9a52-6d3e-4a71-9d0b-2f6f5f0f6a11/download',
};

export const API_KEY_EXAMPLE = {
  id: 3,
  name: 'my-app server',
  host: 'my-app',
  keyPrefix: 'disc_Kd92a1b',
  isActive: true,
  lastUsedAt: null,
  createdAt: '2026-12-14T20:02:00Z',
  revokedAt: null,
};

export const CONNECTED_DISC_EXAMPLE = {
  disc: { id: 1, accEmail: 'someone@gmail.com', discType: 'google', authType: 'oauth2', status: 'active' },
};
