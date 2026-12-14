-- disc storage: connected accounts (discs), their files, API keys, audit events.
-- Written for MySQL 5.7: no CHECK constraints, no DEFAULT expressions, DATETIME not TIMESTAMP.

CREATE TABLE IF NOT EXISTS discs (
  id                BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  name              VARCHAR(120)    NULL COMMENT 'label; defaults to the local part of acc_email',
  acc_email         VARCHAR(255)    NOT NULL COMMENT 'account identity: Google account or service account email',
  acc_pass_enc      TEXT            NULL COMMENT 'AES-256-GCM sealed account password; unused by oauth2 discs',
  disc_type         VARCHAR(32)     NOT NULL COMMENT 'storage provider: google, yandex, dropbox, s3, ...',
  auth_type         VARCHAR(32)     NOT NULL COMMENT 'oauth2 | service_account',
  creds_enc         TEXT            NOT NULL COMMENT 'AES-256-GCM sealed provider credentials JSON',
  root_folder_id    VARCHAR(255)    NULL COMMENT 'remote folder the app writes into',
  avatar_id         CHAR(36)        NULL COMMENT 'files.public_id of the avatar image',
  quota_total_bytes BIGINT UNSIGNED NULL COMMENT 'from the provider; NULL = unknown',
  quota_used_bytes  BIGINT UNSIGNED NOT NULL DEFAULT 0,
  priority          INT             NOT NULL DEFAULT 0 COMMENT 'higher = preferred when auto-picking a disc',
  status            ENUM('active','full','auth_error','disabled') NOT NULL DEFAULT 'active',
  last_error        TEXT            NULL,
  last_synced_at    DATETIME        NULL,
  created_at        DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at        DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_discs_type_email (disc_type, acc_email),
  KEY idx_discs_type_status (disc_type, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS files (
  id             BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  public_id      CHAR(36)       NOT NULL COMMENT 'UUID exposed by the API',
  disc_id        BIGINT UNSIGNED NOT NULL,
  remote_file_id VARCHAR(255)   NOT NULL COMMENT 'provider file id (Google Drive fileId)',
  filename       VARCHAR(512)   NOT NULL,
  path           VARCHAR(1024)  NOT NULL DEFAULT '/' COMMENT 'logical folder path',
  host           VARCHAR(255)   NULL COMMENT 'API key that owns the file',
  mime_type      VARCHAR(255)   NULL,
  size_bytes     BIGINT UNSIGNED NOT NULL DEFAULT 0,
  sha256         CHAR(64)       NULL,
  visibility     ENUM('private','public') NOT NULL DEFAULT 'private' COMMENT 'public = downloadable without an API key',
  metadata       JSON           NULL,
  status         ENUM('uploading','active','deleted','failed') NOT NULL DEFAULT 'active',
  created_at     DATETIME       NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at     DATETIME       NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  deleted_at     DATETIME       NULL COMMENT 'set when the file was deleted on the provider',
  PRIMARY KEY (id),
  UNIQUE KEY uq_files_public_id (public_id),
  UNIQUE KEY uq_files_disc_remote (disc_id, remote_file_id),
  KEY idx_files_host_path (host, path(191)),
  KEY idx_files_status (status),
  KEY idx_files_sha256 (sha256),
  CONSTRAINT fk_files_disc FOREIGN KEY (disc_id) REFERENCES discs (id) ON DELETE RESTRICT ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS api_keys (
  id           BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  name         VARCHAR(120)    NOT NULL,
  host         VARCHAR(255)    NOT NULL COMMENT 'client this key belongs to; stamped onto files.host',
  key_hash     CHAR(64)        NOT NULL COMMENT 'sha256 of the plaintext key',
  key_prefix   CHAR(12)        NOT NULL COMMENT 'first chars of the plaintext, for listing',
  is_active    TINYINT(1)      NOT NULL DEFAULT 1,
  last_used_at DATETIME        NULL,
  created_at   DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  revoked_at   DATETIME        NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_api_keys_hash (key_hash),
  KEY idx_api_keys_host (host)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS disc_events (
  id         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  disc_id    BIGINT UNSIGNED NULL,
  file_id    BIGINT UNSIGNED NULL,
  api_key_id BIGINT UNSIGNED NULL,
  action     VARCHAR(32)     NOT NULL COMMENT 'connect | sync | upload | download | delete | disconnect',
  ok         TINYINT(1)      NOT NULL,
  message    TEXT            NULL,
  created_at DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_disc_events_disc_time (disc_id, created_at),
  CONSTRAINT fk_disc_events_disc FOREIGN KEY (disc_id) REFERENCES discs (id) ON DELETE SET NULL,
  CONSTRAINT fk_disc_events_file FOREIGN KEY (file_id) REFERENCES files (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
