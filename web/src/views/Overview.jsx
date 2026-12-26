// Overview — the landing page: is the server reachable, what is connected,
// what was stored lately, and what to set up next.
import React from "../react.js";
import { listFiles } from "../api/endpoints.js";
import { hasAdmin, hasApiKey } from "../api/client.js";
import { useAsync } from "../hooks.js";
import { useDiscs } from "../store/discsStore.js";
import { useSettings } from "../store/settingsStore.js";
import { fmtSize, timeAgo } from "../core/format.js";
import { navigate } from "../store/routerStore.js";
import { Alert, Button, ErrorBox, Pill, QuotaBar, Spinner } from "../ui/primitives.jsx";
import { FileIcon, ProviderBadge, discStatusTone } from "./shared.jsx";

export default function Overview() {
  const settings = useSettings();
  const discs = useDiscs();
  const recent = useAsync(() => listFiles({ limit: 8 }), [settings.baseUrl]);

  const total = recent.data?.total ?? 0;
  const quotaTotal = discs.discs.reduce((sum, d) => sum + (d.quota?.totalBytes || 0), 0);
  const quotaUsed = discs.discs.reduce((sum, d) => sum + (d.quota?.usedBytes || 0), 0);
  const active = discs.discs.filter((d) => d.status === "active").length;

  return (
    <div className="da-section">
      {!hasApiKey() && (
        <Alert
          tone="warn"
          action={
            <Button size="sm" onClick={() => navigate("/settings")}>
              Open Settings
            </Button>
          }
        >
          <strong>No API key set.</strong> Browsing works, but uploading needs a key — create one in <strong>API keys</strong> (admin token required) or ask for one, then add it in Settings.
        </Alert>
      )}
      {discs.error && (
        <Alert
          tone="err"
          action={
            <Button size="sm" onClick={() => navigate("/settings")}>
              Settings
            </Button>
          }
        >
          <strong>Cannot reach the disc server.</strong> {discs.error.message}
        </Alert>
      )}

      <div className="da-grid da-grid-4 da-stats">
        <div className="da-stat">
          <div className="da-stat-value">{total}</div>
          <div className="da-stat-label">files stored</div>
        </div>
        <div className="da-stat">
          <div className="da-stat-value">
            {active}
            <span className="da-muted"> / {discs.discs.length}</span>
          </div>
          <div className="da-stat-label">active discs</div>
        </div>
        <div className="da-stat">
          <div className="da-stat-value">{quotaTotal ? fmtSize(quotaUsed) : "—"}</div>
          <div className="da-stat-label">{quotaTotal ? "of " + fmtSize(quotaTotal) + " used" : "quota unknown — sync a disc"}</div>
        </div>
        <div className="da-stat">
          <div className="da-stat-value">{hasAdmin() ? "admin" : "user"}</div>
          <div className="da-stat-label">{hasAdmin() ? "admin token is set" : "no admin token — read-only for discs"}</div>
        </div>
      </div>

      <div className="da-row wrap da-wrap">
        <Button variant="primary" icon="upload" onClick={() => navigate("/upload")}>
          Upload
        </Button>
        <Button icon="folder" onClick={() => navigate("/files")}>
          Browse files
        </Button>
        <Button icon="cloud" onClick={() => navigate("/discs")}>
          Manage discs
        </Button>
      </div>

      <div className="da-section">
        <div className="da-section-title">
          <span>Discs</span>
          <small>{discs.loading ? "loading…" : discs.discs.length + " connected"}</small>
          <span className="da-spacer" />
          <Button size="sm" variant="ghost" icon="refresh" loading={discs.loading} onClick={() => discs.reload({ force: true })}>
            Refresh
          </Button>
        </div>
        {discs.loading && !discs.discs.length ? (
          <Spinner />
        ) : discs.discs.length === 0 ? (
          <div className="da-card da-muted">No storage accounts yet. Connect one from the Discs page.</div>
        ) : (
          <div className="da-grid da-grid-3">
            {discs.discs.map((disc) => (
              <div key={disc.id} className="da-card da-disc-mini">
                <div className="da-row">
                  <ProviderBadge type={disc.discType} />
                  <span className="da-spacer" />
                  <Pill tone={discStatusTone(disc)}>{disc.status}</Pill>
                </div>
                <div className="da-ellipsis" title={disc.accEmail || disc.name}>
                  {disc.name}
                </div>
                <QuotaBar used={disc.quota?.usedBytes} total={disc.quota?.totalBytes} compact />
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="da-section">
        <div className="da-section-title">
          <span>Recent files</span>
          <small>{recent.loading ? "loading…" : "latest " + (recent.data?.files?.length || 0) + " of " + total}</small>
          <span className="da-spacer" />
          <Button size="sm" variant="ghost" icon="refresh" loading={recent.loading} onClick={recent.reload}>
            Refresh
          </Button>
        </div>
        {recent.error ? (
          <ErrorBox error={recent.error} onRetry={recent.reload} />
        ) : recent.loading && !recent.data ? (
          <Spinner />
        ) : recent.data?.files?.length ? (
          <div className="da-table-wrap">
            <table className="da-table">
              <tbody>
                {recent.data.files.map((file) => (
                  <tr
                    key={file.publicId}
                    className="da-clickable"
                    onClick={() => navigate("/files", { q: undefined, discId: file.discId, path: file.path })}
                  >
                    <td className="da-cell-name">
                      <FileIcon file={file} />
                      <span className="da-ellipsis">{file.filename}</span>
                    </td>
                    <td className="da-muted da-small">{file.path}</td>
                    <td className="da-muted da-small">{fmtSize(file.sizeBytes)}</td>
                    <td className="da-muted da-small">{timeAgo(file.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="da-card da-muted">Nothing stored yet.</div>
        )}
      </div>
    </div>
  );
}
