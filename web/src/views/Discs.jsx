// Discs — the connected storage accounts: usage, health, sync, edit, retire.
// Connect flows live here too: Yandex (device code, polled here), Google (a
// redirect that finishes in another tab), and raw credentials for the rest.
import React, { useEffect, useRef, useState } from "../react.js";
import { createDisc, deleteDisc, drainDisc, googleStartUrl, syncDisc, updateDisc, yandexPoll, yandexStart } from "../api/endpoints.js";
import { hasAdmin } from "../api/client.js";
import { loadDiscs, removeDisc, replaceDisc, useDiscs } from "../store/discsStore.js";
import { useSettings } from "../store/settingsStore.js";
import { confirm } from "../store/confirm.js";
import { toast } from "../store/toast.js";
import { fmtSize, timeAgo } from "../core/format.js";
import { Alert, Button, ErrorBox, Field, IconButton, Input, Pill, QuotaBar, Select, Spinner } from "../ui/primitives.jsx";
import { Modal } from "../ui/Modal.jsx";
import { PROVIDERS, ProviderBadge, discStatusTone } from "./shared.jsx";

const STATUSES = ["active", "full", "auth_error", "disabled"];

export default function Discs() {
  const { discs, loading, error, reload } = useDiscs();
  const settings = useSettings();
  const admin = hasAdmin();
  const [dialog, setDialog] = useState(null); // "yandex" | "google-pending" | "advanced" | { edit: disc }
  const [busyId, setBusyId] = useState(null);

  // Google finishes in another tab: when the user comes back, look again
  useEffect(() => {
    if (dialog !== "google-pending") return undefined;
    const onVisible = () => {
      if (document.visibilityState === "visible") loadDiscs({ force: true });
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [dialog]);

  const run = async (id, fn) => {
    setBusyId(id);
    try {
      await fn();
    } catch (err) {
      toast.error(err);
    } finally {
      setBusyId(null);
    }
  };

  const sync = (disc) =>
    run(disc.id, async () => {
      const updated = await syncDisc(disc.id);
      replaceDisc(updated);
      if (updated.status === "active") toast.success("Disc #" + disc.id + " synced");
      else toast.warn("Disc #" + disc.id + " is " + updated.status + (updated.lastError ? " — " + updated.lastError : ""));
    });

  const remove = (disc) =>
    run(disc.id, async () => {
      const ok = await confirm({
        title: "Disconnect disc #" + disc.id + "?",
        message: `“${disc.name || disc.accEmail}” is removed from disc. Files stored on it must be deleted first (or moved with “Drain”).`,
        confirmLabel: "Disconnect",
        danger: true,
      });
      if (!ok) return;
      await deleteDisc(disc.id);
      removeDisc(disc.id);
      toast.success("Disc #" + disc.id + " disconnected");
    });

  const drain = (disc) =>
    run(disc.id, async () => {
      const ok = await confirm({
        title: "Drain disc #" + disc.id + "?",
        message: "Every file on this disc is queued for a move to other discs. Nothing is deleted until each transfer finishes — see Transfers.",
        confirmLabel: "Queue the moves",
      });
      if (!ok) return;
      const res = await drainDisc(disc.id);
      toast.success(res.queued + " move" + (res.queued === 1 ? "" : "s") + " queued" + (res.blocked ? " · " + res.blocked + " blocked (no other disc with room)" : ""));
    });

  const connectGoogle = () => {
    if (!settings.adminToken) return toast.warn("Set the admin token in Settings first — the Google connect needs it.");
    window.open(googleStartUrl(settings.adminToken), "_blank", "noopener");
    setDialog("google-pending");
  };

  return (
    <div className="da-section">
      <div className="da-row da-wrap">
        <div className="da-section-title" style={{ margin: 0 }}>
          <span>Storage accounts</span>
          <small>{loading ? "loading…" : discs.length + " connected"}</small>
        </div>
        <span className="da-spacer" />
        {admin && (
          <>
            <Button icon="zap" onClick={() => setDialog("yandex")}>
              Connect Yandex Disk
            </Button>
            <Button icon="zap" onClick={connectGoogle}>
              Connect Google Drive
            </Button>
            <Button icon="plus" onClick={() => setDialog("advanced")}>
              Add by credentials
            </Button>
          </>
        )}
        <Button variant="ghost" icon="refresh" loading={loading} onClick={() => reload({ force: true })}>
          Refresh
        </Button>
      </div>

      {!admin && (
        <Alert tone="info">Read-only: connect, sync, edit and retire need the admin token (Settings).</Alert>
      )}
      {dialog === "google-pending" && (
        <Alert
          tone="info"
          icon="external"
          action={
            <Button size="sm" onClick={() => setDialog(null)}>
              Done
            </Button>
          }
        >
          Finish the Google sign-in in the opened tab. This list refreshes when you come back to it.
        </Alert>
      )}
      {error && <ErrorBox error={error} onRetry={() => reload({ force: true })} />}

      {loading && !discs.length ? (
        <Spinner />
      ) : discs.length === 0 && !error ? (
        <div className="da-empty">
          <div className="da-empty-icon">☁</div>
          <h3>No storage accounts</h3>
          <p>Connect a cloud account to start storing files. {admin ? "Yandex and Google connect in one click; Mail.ru and service accounts go through “Add by credentials”." : ""}</p>
        </div>
      ) : (
        <div className="da-grid da-grid-3">
          {discs.map((disc) => (
            <div key={disc.id} className="da-card da-disc-card">
              <div className="da-row">
                <ProviderBadge type={disc.discType} />
                <span className="da-spacer" />
                <Pill tone={discStatusTone(disc)}>{disc.status}</Pill>
                {admin && (
                  <IconButton icon="trash" label="Disconnect" onClick={() => remove(disc)} />
                )}
              </div>
              <div className="da-ellipsis da-disc-name" title={disc.name}>
                <strong>{disc.name || "unnamed"}</strong>
                <span className="da-muted"> #{disc.id}</span>
              </div>
              {disc.accEmail && disc.accEmail !== disc.name && (
                <div className="da-muted da-small da-ellipsis" title={disc.accEmail}>
                  {disc.accEmail}
                </div>
              )}
              <QuotaBar used={disc.quota?.usedBytes} total={disc.quota?.totalBytes} compact />
              <div className="da-muted da-small">
                {disc.quota?.totalBytes
                  ? fmtSize(disc.quota.usedBytes || 0) + " of " + fmtSize(disc.quota.totalBytes) + (disc.quota.freeBytes != null ? " · " + fmtSize(disc.quota.freeBytes) + " free" : "")
                  : "Quota unknown — sync the disc"}
              </div>
              {disc.lastError && (
                <div className="da-err-text da-break" title={disc.lastError}>
                  {disc.lastError}
                </div>
              )}
              <div className="da-muted da-small">
                {disc.authType} · priority {disc.priority} · synced {timeAgo(disc.lastSyncedAt)}
              </div>
              {admin && (
                <div className="da-row da-wrap da-disc-actions">
                  <Button size="sm" icon="refresh" loading={busyId === disc.id && !dialog} onClick={() => sync(disc)}>
                    Sync
                  </Button>
                  <Button size="sm" variant="ghost" icon="edit" onClick={() => setDialog({ edit: disc })}>
                    Edit
                  </Button>
                  <Button size="sm" variant="ghost" icon="transfer" onClick={() => drain(disc)}>
                    Drain
                  </Button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {dialog === "yandex" && (
        <YandexConnect
          onClose={() => setDialog(null)}
          onConnected={(disc) => {
            loadDiscs({ force: true });
            if (disc) replaceDisc(disc);
          }}
        />
      )}
      {dialog === "advanced" && <AdvancedConnect onClose={() => setDialog(null)} onCreated={() => loadDiscs({ force: true })} />}
      {dialog?.edit && <EditDisc disc={dialog.edit} onClose={() => setDialog(null)} />}
    </div>
  );
}

/** Device-code grant: show the code, poll until Yandex confirms. */
function YandexConnect({ onClose, onConnected }) {
  const [data, setData] = useState(null);
  const [state, setState] = useState("starting"); // starting | code | connected | error
  const [error, setError] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const polling = useRef(false);

  // each "start over" asks Yandex for a fresh device code
  useEffect(() => {
    let alive = true;
    yandexStart()
      .then((res) => {
        if (!alive) return;
        setData(res);
        setState("code");
      })
      .catch((err) => {
        if (!alive) return;
        setError(err);
        setState("error");
      });
    return () => {
      alive = false;
    };
  }, [attempt]);

  const startOver = () => {
    setError(null);
    setState("starting");
    setAttempt((n) => n + 1);
  };

  const interval = (data?.interval || 5) * 1000;
  useEffect(() => {
    if (state !== "code") return undefined;
    const t = setInterval(async () => {
      if (polling.current) return;
      polling.current = true;
      try {
        const res = await yandexPoll(data.deviceCode);
        if (res?.status === "connected") {
          setState("connected");
          clearInterval(t);
          toast.success("Yandex Disk connected" + (res.disc ? ": " + (res.disc.accEmail || res.disc.name) : ""));
          onConnected(res.disc);
        }
      } catch (err) {
        setState("error");
        setError(err);
        clearInterval(t);
      } finally {
        polling.current = false;
      }
    }, interval);
    return () => clearInterval(t);
  }, [state, data?.deviceCode, interval]);

  return (
    <Modal open title="Connect Yandex Disk" onClose={onClose} footer={<Button variant="ghost" onClick={onClose}>{state === "connected" ? "Close" : "Cancel"}</Button>}>
      {state === "starting" && <Spinner />}
      {state === "code" && data && (
        <div className="da-col">
          <p className="da-small">Open Yandex, sign in to the account to connect and enter this code:</p>
          <div className="da-wizard-code da-mono">{data.userCode}</div>
          <a href={data.verificationUrl} target="_blank" rel="noopener noreferrer" className="da-btn da-btn-primary">
            <span>Open {data.verificationUrl.replace(/^https?:\/\//, "")}</span>
          </a>
          <p className="da-muted da-small">Waiting for the confirmation… this dialog closes the list by itself once Yandex answers.</p>
        </div>
      )}
      {state === "connected" && <Alert tone="ok">Connected. The disc is synced and listed.</Alert>}
      {state === "error" && (
        <Alert tone="err" action={<Button size="sm" onClick={startOver}>Start over</Button>}>
          {(error?.code === "device_code_expired" ? "The code expired. " : error?.code === "access_denied" ? "The connect was refused. " : "") + (error?.message || String(error))}
        </Alert>
      )}
    </Modal>
  );
}

function EditDisc({ disc, onClose }) {
  const [form, setForm] = useState({
    name: disc.name || "",
    priority: disc.priority ?? 0,
    status: disc.status,
    rootFolderId: disc.rootFolderId || "",
    accPass: "",
    refreshToken: "",
  });
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const submit = async () => {
    setBusy(true);
    try {
      const patch = {
        name: form.name,
        priority: Number(form.priority) || 0,
        status: form.status,
        rootFolderId: form.rootFolderId,
      };
      if (form.accPass) patch.accPass = form.accPass;
      if (form.refreshToken) patch.creds = { refresh_token: form.refreshToken };
      const updated = await updateDisc(disc.id, patch);
      replaceDisc(updated);
      toast.success("Disc #" + disc.id + " updated");
      onClose();
    } catch (err) {
      toast.error(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      title={"Edit disc #" + disc.id}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" loading={busy} onClick={submit}>
            Save
          </Button>
        </>
      }
    >
      <div className="da-col">
        <Field label="Name">
          <Input value={form.name} onChange={set("name")} />
        </Field>
        <div className="da-grid da-grid-2">
          <Field label="Status">
            <Select value={form.status} onChange={set("status")}>
              {STATUSES.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Priority" hint="higher is picked first for uploads">
            <Input type="number" value={form.priority} onChange={set("priority")} />
          </Field>
        </div>
        <Field label="Root folder ID" hint="empty = the app folder the provider reports">
          <Input className="da-input-mono" value={form.rootFolderId} onChange={set("rootFolderId")} />
        </Field>
        {disc.authType === "oauth2" && (
          <Field label="Replace the refresh token" hint="leave empty to keep the current one">
            <Input className="da-input-mono" value={form.refreshToken} onChange={set("refreshToken")} autoComplete="off" />
          </Field>
        )}
        {disc.discType === "mailru" && (
          <Field label="Account password" hint="stored sealed; used to re-authenticate Mail.ru">
            <Input type="password" value={form.accPass} onChange={set("accPass")} autoComplete="new-password" />
          </Field>
        )}
      </div>
    </Modal>
  );
}

/** POST /discs with raw credentials: service accounts, Mail.ru, pre-made tokens. */
function AdvancedConnect({ onClose, onCreated }) {
  const [form, setForm] = useState({
    discType: "mailru",
    authType: "oauth2",
    refreshToken: "",
    clientEmail: "",
    privateKey: "",
    name: "",
    accEmail: "",
    accPass: "",
    rootFolderId: "",
    priority: "0",
  });
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const sa = form.authType === "service_account";

  const submit = async () => {
    setBusy(true);
    try {
      const creds = sa
        ? { client_email: form.clientEmail.trim(), private_key: form.privateKey }
        : { refresh_token: form.refreshToken.trim() };
      const disc = await createDisc({
        discType: form.discType,
        authType: form.authType,
        creds,
        name: form.name.trim() || undefined,
        accEmail: form.accEmail.trim() || undefined,
        accPass: form.accPass || undefined,
        rootFolderId: form.rootFolderId.trim() || undefined,
        priority: Number(form.priority) || 0,
      });
      onCreated();
      toast.success("Disc #" + disc.id + " added — status " + disc.status + (disc.lastError ? " (" + disc.lastError + ")" : ""));
      onClose();
    } catch (err) {
      toast.error(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      title="Add a disc by credentials"
      onClose={onClose}
      width={620}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" loading={busy} onClick={submit} disabled={sa ? !(form.clientEmail.trim() && form.privateKey.trim()) : !form.refreshToken.trim()}>
            Add disc
          </Button>
        </>
      }
    >
      <div className="da-col">
        <div className="da-grid da-grid-2">
          <Field label="Provider">
            <Select value={form.discType} onChange={set("discType")}>
              {PROVIDERS.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Authentication">
            <Select value={form.authType} onChange={set("authType")}>
              <option value="oauth2">OAuth 2 refresh token</option>
              <option value="service_account">Google service account (JSON)</option>
            </Select>
          </Field>
        </div>
        {sa ? (
          <>
            <Field label="client_email" hint="from the service-account JSON key file">
              <Input className="da-input-mono" value={form.clientEmail} onChange={set("clientEmail")} />
            </Field>
            <Field label="private_key" hint="BEGIN PRIVATE KEY … END PRIVATE KEY — literal \n is fine">
              <textarea className="da-input da-textarea" rows={5} value={form.privateKey} onChange={set("privateKey")} autoComplete="off" />
            </Field>
          </>
        ) : (
          <Field label="Refresh token">
            <Input className="da-input-mono" value={form.refreshToken} onChange={set("refreshToken")} autoComplete="off" />
          </Field>
        )}
        <div className="da-grid da-grid-2">
          <Field label="Name" hint="optional">
            <Input value={form.name} onChange={set("name")} />
          </Field>
          <Field label="Account email" hint="optional — the provider is asked when empty">
            <Input className="da-input-mono" value={form.accEmail} onChange={set("accEmail")} />
          </Field>
          <Field label="Account password" hint="Mail.ru only: kept sealed for re-auth">
            <Input type="password" value={form.accPass} onChange={set("accPass")} autoComplete="new-password" />
          </Field>
          <Field label="Priority">
            <Input type="number" value={form.priority} onChange={set("priority")} />
          </Field>
        </div>
        <Field label="Root folder ID" hint="optional">
          <Input className="da-input-mono" value={form.rootFolderId} onChange={set("rootFolderId")} />
        </Field>
      </div>
    </Modal>
  );
}
