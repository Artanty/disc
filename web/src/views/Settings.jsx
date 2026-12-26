// Settings — where this app talks to (server URL, keys), the theme, and what
// is actually running: build facts and the feature-slot diagnostics.
import React, { useState } from "../react.js";
import { BUILD } from "../config.js";
import { assetUrl, getMode } from "../runtime.js";
import { invalidateDiscs } from "../store/discsStore.js";
import { resetSettings, setSettings, useSettings } from "../store/settingsStore.js";
import { confirm } from "../store/confirm.js";
import { toast } from "../store/toast.js";
import { listDiscs } from "../api/endpoints.js";
import { FEATURE_SLOTS, SLOT_NOTES, rowKey } from "../feat/feat.js";
import { useFeatState } from "../feat/featStore.js";
import { fmtDate } from "../core/format.js";
import { Button, Field, Input, Pill, Select } from "../ui/primitives.jsx";

const STATUS_TONE = { ready: "ok", loading: "busy", failed: "err", "no-element": "warn" };

export default function Settings() {
  const settings = useSettings();
  const feat = useFeatState();
  const [form, setForm] = useState(() => fromSettings(settings));
  const [busy, setBusy] = useState(false);
  const dirty =
    form.baseUrl !== settings.baseUrl || form.apiKey !== settings.apiKey || form.adminToken !== settings.adminToken || form.theme !== settings.theme;
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const save = () => {
    const next = setSettings(form);
    invalidateDiscs();
    setForm(fromSettings(next));
    return next;
  };

  const test = async () => {
    setBusy(true);
    try {
      const next = save();
      const discs = await listDiscs();
      toast.success("Connected — " + discs.length + " disc" + (discs.length === 1 ? "" : "s") + " · " + next.baseUrl);
    } catch (err) {
      toast.error(err);
    } finally {
      setBusy(false);
    }
  };

  const reset = async () => {
    const ok = await confirm({
      title: "Reset settings?",
      message: "Server URL, API key and admin token go back to the defaults of this build.",
      confirmLabel: "Reset",
      danger: true,
    });
    if (!ok) return;
    const next = resetSettings();
    invalidateDiscs();
    setForm(fromSettings(next));
  };

  return (
    <div className="da-section">
      <div className="da-card">
        <div className="da-section-title">
          <span>Connection</span>
          <small>kept in this browser's localStorage — keys in plain text</small>
        </div>
        <div className="da-col">
          <Field label="disc server URL" hint="the back that stores and serves the files">
            <Input className="da-input-mono" type="url" value={form.baseUrl} onChange={set("baseUrl")} placeholder={BUILD.backendUrl} />
          </Field>
          <Field label="API key" hint="uploads and private files need it — create one under API keys">
            <Input className="da-input-mono" type="password" value={form.apiKey} onChange={set("apiKey")} autoComplete="off" placeholder="disc_…" />
          </Field>
          <Field label="Admin token" hint="discs, transfers, events, API keys — the safe PRJ_ADMIN_TOKEN row">
            <Input className="da-input-mono" type="password" value={form.adminToken} onChange={set("adminToken")} autoComplete="off" />
          </Field>
          <Field label="Theme">
            <Select value={form.theme} onChange={set("theme")}>
              <option value="auto">Follow the system</option>
              <option value="dark">Dark</option>
              <option value="light">Light</option>
            </Select>
          </Field>
          <div className="da-row da-wrap">
            <Button variant="primary" disabled={!dirty} onClick={() => (save(), toast.success("Settings saved"))}>
              Save
            </Button>
            <Button icon="zap" loading={busy} onClick={test}>
              Save & test
            </Button>
            <span className="da-spacer" />
            <Button variant="ghost" icon="refresh" onClick={reset}>
              Reset to defaults
            </Button>
          </div>
        </div>
      </div>

      <div className="da-card">
        <div className="da-section-title">
          <span>Feature slots</span>
          <small>what fills them is data: the deploy's feat.json over the baked rows</small>
        </div>
        <p className="da-muted da-small">
          Config file <code className="da-code">{assetUrl("feat.json")}</code> —{" "}
          {feat.runtime === "ready"
            ? "loaded"
            : feat.runtime === "failed"
              ? "not available (" + feat.runtimeDetail + ") — baked rows only"
              : "loading…"}
          {BUILD.featUrl ? (
            <>
              {" "}
              · feat host <code className="da-code">{BUILD.featUrl}</code>
            </>
          ) : (
            " · no FEAT_URL at build time: only deploy rows can add features"
          )}
        </p>
        <div className="da-table-wrap">
          <table className="da-table">
            <thead>
              <tr>
                <th>Slot</th>
                <th>Feature</th>
                <th>Element</th>
                <th>Source</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {FEATURE_SLOTS.map((slot) => {
                const rows = feat.rows.filter((f) => f.slot === slot);
                return [
                  <tr key={slot} className="da-slot-row">
                    <td colSpan={5}>
                      <code className="da-mono">{slot}</code> <span className="da-muted da-small">— {SLOT_NOTES[slot]}</span>
                    </td>
                  </tr>,
                  ...rows.map((f) => (
                    <tr key={rowKey(f)}>
                      <td className="da-muted">↳</td>
                      <td className="da-mono">
                        {f.id}@{f.version}
                      </td>
                      <td className="da-mono">{f.element || <span className="da-muted">script only</span>}</td>
                      <td className="da-small">{f.source === "baked" ? "baked at build" : "feat.json"}</td>
                      <td>
                        <Pill tone={STATUS_TONE[feat.status[rowKey(f)]] || "muted"}>{feat.status[rowKey(f)] || "pending"}</Pill>
                      </td>
                    </tr>
                  )),
                ];
              })}
            </tbody>
          </table>
        </div>
      </div>

      <div className="da-card">
        <div className="da-section-title">About this build</div>
        <dl className="da-kv">
          <dt>Version</dt>
          <dd className="da-mono">{BUILD.tag || "local build (no tag)"}</dd>
          <dt>Built</dt>
          <dd>{BUILD.builtAt ? fmtDate(BUILD.builtAt) : "—"}</dd>
          <dt>Mode</dt>
          <dd>{getMode()}</dd>
          <dt>Served from</dt>
          <dd className="da-mono">{assetUrl("").replace(/\/$/, "") + "/"}</dd>
          {BUILD.slot ? (
            <>
              <dt>Slot</dt>
              <dd className="da-mono">{BUILD.slot}</dd>
            </>
          ) : null}
          <dt>Default server</dt>
          <dd className="da-mono">{BUILD.backendUrl}</dd>
        </dl>
      </div>
    </div>
  );
}

function fromSettings(s) {
  return { baseUrl: s.baseUrl, apiKey: s.apiKey, adminToken: s.adminToken, theme: s.theme };
}
