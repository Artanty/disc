-- 003: transfer_jobs — persisted saga rows the worker drains: replicate
-- (backup copy), move (repoint primary, drop source), rebalance (move for
-- disc retirement). State survives crashes; a job never deletes its source
-- before the target replica is verified.
CREATE TABLE IF NOT EXISTS transfer_jobs (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  file_id BIGINT UNSIGNED NOT NULL,
  source_replica_id BIGINT UNSIGNED NULL,
  target_disc_id BIGINT UNSIGNED NOT NULL,
  kind ENUM('replicate','move','rebalance') NOT NULL,
  state ENUM('queued','copying','verifying','cleanup','done','failed','cancelled')
    NOT NULL DEFAULT 'queued',
  attempts TINYINT UNSIGNED NOT NULL DEFAULT 0,
  last_error TEXT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_tj_state (state, updated_at),
  KEY idx_tj_target (target_disc_id, state),
  CONSTRAINT fk_tj_file FOREIGN KEY (file_id) REFERENCES files(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
