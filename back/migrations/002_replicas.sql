-- 002: file_replicas — one row per physical copy of a file. files.disc_id/
-- remote_file_id stay the primary pointer; replicas are additive so reads
-- can fall back and transfers can retire a disc without touching `files`.
CREATE TABLE IF NOT EXISTS file_replicas (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  file_id BIGINT UNSIGNED NOT NULL,
  disc_id BIGINT UNSIGNED NOT NULL,
  remote_file_id VARCHAR(512) NOT NULL,
  size_bytes BIGINT UNSIGNED NOT NULL DEFAULT 0,
  sha256 CHAR(64) NULL,
  state ENUM('copying','active','stale','failed') NOT NULL DEFAULT 'copying',
  last_checked_at DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_replica (disc_id, remote_file_id),
  KEY idx_replicas_file (file_id),
  CONSTRAINT fk_replicas_file FOREIGN KEY (file_id) REFERENCES files(id) ON DELETE CASCADE,
  CONSTRAINT fk_replicas_disc FOREIGN KEY (disc_id) REFERENCES discs(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
