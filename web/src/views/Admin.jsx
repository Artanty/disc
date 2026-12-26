// Admin tables: Transfers (the background move/copy jobs), Events (the audit
// log), API keys. All three need the admin token (the back checks it itself).
import React, { useState } from "../react.js";
import { createApiKey, listApiKeys, listEvents, listTransfers, revokeApiKey, tickTransfers } from "../api/endpoints.js";
import { useAsync, useInterval, useLocalPref } from "../hooks.js";
import { useDiscs } from "../store/discsStore.js";
import { navigate, useRoute } from "../store/routerStore.js";
import { confirm } from "../store/confirm.js";
import { toast } from "../store/toast.js";
import { fmtDate, jobState, timeAgo, truncate } from "../core/format.js";
import { intOr } from "../core/router.js";
import { Alert, Button, Checkbox, CopyButton, EmptyState, ErrorBox, Field, Input, Pill, Select, Spinner } from "../ui/primitives.jsx";
import { discTitle } from "./shared.jsx";

const JOB_STATES = ["", "queued", "copying", "verifying", "cleanup", "done", "failed", "cancelled"];

export function Transfers() {
  const { query } = useRoute();
  const state = query.state || "";
  const limit = Math.min(intOr(query.limit, 50, 1), 500);
  const [auto, setAuto] = useLocalPref("disc.transfers.auto", true);
  const jobs = useAsync(() => listTransfers({ limit, state: state || undefined }), [limit, state]);
  const { discs } = useDiscs();

  const running = (jobs.data?.jobs || []).some((j) => !["done", "failed", "cancelled"].includes(j.state));
  useInterval(() => jobs.reload(), auto && running ? 4000 : null);

  const tick = async () => {
    try {
      const res = await tickTransfers();
      toast.info(res.processed ? "One job ran." : "Nothing to run.");
      jobs.reload();
    } catch (err) {
      toast.error(err);
    }
  };

  return (
    <div className="da-section">
      <div className="da-toolbar">
        <Select value={state} onChange={(e) => navigate("/transfers", { state: e.target.value || undefined }, { merge: true, replace: true })} aria-label="State">
          {JOB_STATES.map((s) => (
            <option key={s || "all"} value={s}>
              {s ? "State: " + s : "All states"}
            </option>
          ))}
        </Select>
        <Checkbox label="Auto-refresh" checked={!!auto} onChange={(e) => setAuto(e.target.checked)} />
        <span className="da-grow" />
        <Button size="sm" icon="play" onClick={tick}>
          Run one job now
        </Button>
        <Button size="sm" variant="ghost" icon="refresh" loading={jobs.loading} onClick={jobs.reload}>
          Refresh
        </Button>
      </div>

      {jobs.error ? (
        <ErrorBox error={jobs.error} onRetry={jobs.reload} />
      ) : jobs.loading && !jobs.data ? (
        <Spinner />
      ) : jobs.data?.jobs?.length ? (
        <>
          <div className="da-table-wrap">
            <table className="da-table">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Kind</th>
                  <th>State</th>
                  <th>File</th>
                  <th>Target disc</th>
                  <th className="da-num">Tries</th>
                  <th>Last error</th>
                  <th>Updated</th>
                </tr>
              </thead>
              <tbody>
                {jobs.data.jobs.map((job) => {
                  const [tone, label] = jobState(job.state);
                  return (
                    <tr key={job.id}>
                      <td className="da-muted">{job.id}</td>
                      <td>{job.kind}</td>
                      <td>
                        <Pill tone={tone}>{label}</Pill>
                      </td>
                      <td className="da-mono" title="internal file id">file #{job.fileId}</td>
                      <td className="da-ellipsis">{discTitle(discs.find((d) => d.id === job.targetDiscId))}</td>
                      <td className="da-num">{job.attempts}</td>
                      <td className="da-err-text da-ellipsis" title={job.lastError || ""}>
                        {truncate(job.lastError, 70) || "—"}
                      </td>
                      <td className="da-muted da-small" title={fmtDate(job.updatedAt)}>
                        {timeAgo(job.updatedAt)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="da-row">
            <span className="da-muted da-small">Jobs run on the server (worker or cron). This page only shows them and can nudge one.</span>
            <span className="da-spacer" />
            <Select value={String(limit)} onChange={(e) => navigate("/transfers", { limit: Number(e.target.value) }, { merge: true, replace: true })} aria-label="Rows">
              {[25, 50, 100, 200].map((n) => (
                <option key={n} value={n}>
                  {n} rows
                </option>
              ))}
            </Select>
          </div>
        </>
      ) : (
        <EmptyState icon="transfer" title="No transfer jobs" hint="Moves and copies queued from the Files page appear here." />
      )}
    </div>
  );
}

export function Events() {
  const { query } = useRoute();
  const discId = query.discId ? Number(query.discId) : undefined;
  const limit = Math.min(intOr(query.limit, 50, 1), 500);
  const events = useAsync(() => listEvents({ discId, limit }), [discId, limit]);
  const { discs } = useDiscs();

  return (
    <div className="da-section">
      <div className="da-toolbar">
        <Select value={discId ?? ""} onChange={(e) => navigate("/events", { discId: e.target.value ? Number(e.target.value) : undefined }, { merge: true, replace: true })} aria-label="Disc">
          <option value="">All discs</option>
          {discs.map((d) => (
            <option key={d.id} value={d.id}>
              {discTitle(d)}
            </option>
          ))}
        </Select>
        <Select value={String(limit)} onChange={(e) => navigate("/events", { limit: Number(e.target.value) }, { merge: true, replace: true })} aria-label="Rows">
          {[50, 100, 200, 500].map((n) => (
            <option key={n} value={n}>
              Latest {n}
            </option>
          ))}
        </Select>
        <span className="da-grow" />
        <Button size="sm" variant="ghost" icon="refresh" loading={events.loading} onClick={events.reload}>
          Refresh
        </Button>
      </div>

      {events.error ? (
        <ErrorBox error={events.error} onRetry={events.reload} />
      ) : events.loading && !events.data ? (
        <Spinner />
      ) : events.data?.events?.length ? (
        <div className="da-table-wrap">
          <table className="da-table">
            <thead>
              <tr>
                <th>When</th>
                <th>Disc</th>
                <th>Action</th>
                <th>OK</th>
                <th>Message</th>
              </tr>
            </thead>
            <tbody>
              {events.data.events.map((ev) => (
                <tr key={ev.id}>
                  <td className="da-muted da-small" title={fmtDate(ev.createdAt)}>
                    {timeAgo(ev.createdAt)}
                  </td>
                  <td className="da-small">{ev.discId ? discTitle(discs.find((d) => d.id === ev.discId)) : <span className="da-muted">—</span>}</td>
                  <td>
                    <span className="da-mono">{ev.action}</span>
                  </td>
                  <td>
                    <Pill tone={ev.ok ? "ok" : "err"}>{ev.ok ? "ok" : "failed"}</Pill>
                  </td>
                  <td className="da-break da-small">{ev.message || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <EmptyState icon="activity" title="No events" hint="Uploads, downloads, syncs and connects are logged here." />
      )}
    </div>
  );
}

export function Keys() {
  const keys = useAsync(() => listApiKeys(), []);
  const [form, setForm] = useState({ name: "", host: "" });
  const [created, setCreated] = useState(null); // the key is shown ONCE
  const [busy, setBusy] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await createApiKey({ name: form.name.trim(), host: form.host.trim() });
      setCreated(res.apiKey);
      setForm({ name: "", host: "" });
      keys.reload();
    } catch (err) {
      toast.error(err);
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (key) => {
    const ok = await confirm({
      title: "Revoke “" + key.name + "”?",
      message: "Anything using this key stops working at once. A key cannot be restored.",
      confirmLabel: "Revoke",
      danger: true,
    });
    if (!ok) return;
    try {
      await revokeApiKey(key.id);
      toast.success("Key revoked");
      keys.reload();
    } catch (err) {
      toast.error(err);
    }
  };

  return (
    <div className="da-section">
      {created && (
        <Alert
          tone="ok"
          icon="key"
          className="da-key-reveal"
          action={
            <Button size="sm" variant="ghost" onClick={() => setCreated(null)}>
              I saved it
            </Button>
          }
        >
          <strong>Key for “{created.name}”</strong> — shown only once:
          <div className="da-row da-gap-sm da-key-value">
            <code className="da-code">{created.key}</code>
            <CopyButton value={created.key} variant="primary" />
          </div>
        </Alert>
      )}

      <form className="da-card" onSubmit={submit}>
        <div className="da-section-title">Create an API key</div>
        <div className="da-row da-wrap">
          <Field label="Name" className="da-grow">
            <Input required maxLength={120} placeholder="laptop, ci-bot…" value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} />
          </Field>
          <Field label="Host" hint="owner of the key's private files" className="da-grow">
            <Input required maxLength={255} placeholder="my-app" value={form.host} onChange={(e) => setForm((f) => ({ ...f, host: e.target.value }))} />
          </Field>
          <Button type="submit" variant="primary" icon="key" loading={busy}>
            Create key
          </Button>
        </div>
      </form>

      {keys.error ? (
        <ErrorBox error={keys.error} onRetry={keys.reload} />
      ) : keys.loading && !keys.data ? (
        <Spinner />
      ) : keys.data?.length ? (
        <div className="da-table-wrap">
          <table className="da-table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Host</th>
                <th>Key</th>
                <th>Status</th>
                <th>Last used</th>
                <th>Created</th>
                <th className="da-num" aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {keys.data.map((key) => (
                <tr key={key.id}>
                  <td>{key.name}</td>
                  <td className="da-mono">{key.host}</td>
                  <td className="da-mono">{key.keyPrefix}…</td>
                  <td>
                    <Pill tone={key.isActive ? "ok" : "muted"}>{key.isActive ? "active" : "revoked"}</Pill>
                  </td>
                  <td className="da-muted da-small">{key.lastUsedAt ? timeAgo(key.lastUsedAt) : "never"}</td>
                  <td className="da-muted da-small">{fmtDate(key.createdAt)}</td>
                  <td>
                    <div className="da-cell-actions">
                      {key.isActive && (
                        <Button size="sm" variant="ghost" icon="trash" onClick={() => revoke(key)}>
                          Revoke
                        </Button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <EmptyState icon="key" title="No API keys" hint="Create one above, then add it in Settings to upload." />
      )}
    </div>
  );
}
