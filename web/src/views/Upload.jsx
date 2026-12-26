// Upload — drag & drop, file picker or pasted links; each entry goes to a
// chosen disc (or "auto"), with a visibility and a logical path. The queue
// itself lives in store/uploadQueue.js and survives navigation.
import React, { useEffect, useRef, useState } from "../react.js";
import { hasApiKey } from "../api/client.js";
import { useLocalPref } from "../hooks.js";
import { useDiscs } from "../store/discsStore.js";
import { navigate } from "../store/routerStore.js";
import { toast } from "../store/toast.js";
import {
  addUploads,
  cancelAllUploads,
  cancelUpload,
  clearFinished,
  patchUpload,
  removeUpload,
  retryUpload,
  startAllPending,
  startUploads,
  useUploads,
} from "../store/uploadQueue.js";
import { fmtSize } from "../core/format.js";
import { itemsFromClipboard, itemsFromDataTransfer } from "../core/drop.js";
import { Alert, Button, Checkbox, Field, IconButton, Input, Progress, Select } from "../ui/primitives.jsx";
import { FileIcon } from "./shared.jsx";

const emptyDefaults = () => ({ discId: "", visibility: "private", path: "/" });

export default function Upload() {
  const items = useUploads();
  const { discs } = useDiscs();
  const [stored, setStored] = useLocalPref("disc.upload.defaults", emptyDefaults());
  const defaults = { ...emptyDefaults(), ...(stored || {}) };
  const [autoStart, setAutoStart] = useLocalPref("disc.upload.autoStart", true);
  const [over, setOver] = useState(false);
  const [link, setLink] = useState("");
  const fileInput = useRef(null);
  const dragDepth = useRef(0);

  const add = (list) => {
    if (!list.length) {
      toast.warn("Nothing to upload — drop files or http(s) links");
      return;
    }
    const created = addUploads(list, defaults);
    if (autoStart) startUploads(created.map((it) => it.id));
  };

  // pasted files and links land in the queue while this view is open (through
  // a ref: the handler is bound once, the defaults it applies keep changing)
  const addRef = useRef(null);
  addRef.current = add;
  useEffect(() => {
    const onPaste = (e) => {
      // pasting INTO a field is the user filling that field, not a drop
      if (e.target && e.target.closest && e.target.closest("input, textarea, select, [contenteditable]")) return;
      addRef.current(itemsFromClipboard(e.clipboardData));
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, []);

  const pending = items.filter((it) => it.status === "queued" || it.status === "error" || it.status === "cancelled").length;
  const uploading = items.filter((it) => it.status === "uploading").length;
  const done = items.filter((it) => it.status === "done").length;

  return (
    <div
      className="da-upload"
      onDragEnter={(e) => {
        e.preventDefault();
        dragDepth.current++;
        setOver(true);
      }}
      onDragOver={(e) => e.preventDefault()}
      onDragLeave={() => {
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (!dragDepth.current) setOver(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        dragDepth.current = 0;
        setOver(false);
        add(itemsFromDataTransfer(e.dataTransfer));
      }}
    >
      <input
        ref={fileInput}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          const files = Array.from(e.target.files || []).map((f) => ({ kind: "file", file: f, name: f.name, size: f.size, mime: f.type }));
          e.target.value = "";
          add(files);
        }}
      />

      {over && <div className="da-drop-overlay">Drop to upload</div>}

      {!hasApiKey() && (
        <Alert
          tone="warn"
          action={
            <Button size="sm" onClick={() => navigate("/settings")}>
              Settings
            </Button>
          }
        >
          <strong>Uploads need an API key.</strong> You can queue files now, but they will not start until a key is set.
        </Alert>
      )}

      <div className={"da-dropzone" + (over ? " da-over" : "")} onClick={() => fileInput.current?.click()} role="button" tabIndex={0} onKeyDown={(e) => (e.key === "Enter" || e.key === " " ? fileInput.current?.click() : null)}>
        <span className="da-drop-icon">⇪</span>
        <div>
          <strong>Drop files, images, videos or links here</strong>
          <div className="da-muted da-small">or click to pick files · or paste a link anywhere on this page (Ctrl/⌘+V)</div>
        </div>
      </div>

      <div className="da-card">
        <div className="da-section-title">Upload by link</div>
        <form
          className="da-row"
          onSubmit={(e) => {
            e.preventDefault();
            if (!link.trim()) return;
            add([{ kind: "url", url: link.trim(), name: "", size: null, mime: "" }]);
            setLink("");
          }}
        >
          <Input type="url" required placeholder="https://example.com/file.mp4 — the server fetches and stores it" value={link} onChange={(e) => setLink(e.target.value)} />
          <Button type="submit" variant="primary" icon="link" disabled={!link.trim()}>
            Add link
          </Button>
        </form>
      </div>

      <div className="da-card">
        <div className="da-section-title">
          <span>Target</span>
          <small>applied to new entries</small>
        </div>
        <div className="da-grid da-grid-4">
          <Field label="Disc">
            <Select value={defaults.discId} onChange={(e) => setStored({ ...defaults, discId: e.target.value })}>
              <option value="">Auto — the back picks a disc</option>
              {discs.map((d) => (
                <option key={d.id} value={d.id}>
                  #{d.id} · {d.name}
                  {d.status !== "active" ? " (" + d.status + ")" : ""}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Visibility">
            <Select value={defaults.visibility} onChange={(e) => setStored({ ...defaults, visibility: e.target.value })}>
              <option value="private">Private</option>
              <option value="public">Public</option>
            </Select>
          </Field>
          <Field label="Path" hint="logical folder, e.g. /photos/2026">
            <Input value={defaults.path} onChange={(e) => setStored({ ...defaults, path: e.target.value })} placeholder="/" />
          </Field>
          <Field label="Behaviour">
            <Checkbox label="Start uploads immediately" checked={!!autoStart} onChange={(e) => setAutoStart(e.target.checked)} />
          </Field>
        </div>
      </div>

      <div className="da-section">
        <div className="da-section-title">
          <span>Queue</span>
          <small>
            {done} done · {uploading} uploading · {pending} waiting{items.length ? " · " + items.length + " total" : ""}
          </small>
          <span className="da-spacer" />
          {pending > 0 && (
            <Button size="sm" variant="primary" icon="upload" onClick={startAllPending}>
              Start all
            </Button>
          )}
          {uploading > 0 && (
            <Button size="sm" icon="x" onClick={cancelAllUploads}>
              Cancel all
            </Button>
          )}
          {done > 0 && (
            <Button size="sm" variant="ghost" onClick={clearFinished}>
              Clear finished
            </Button>
          )}
        </div>
        {items.length === 0 ? (
          <div className="da-empty">
            <div className="da-empty-icon">⇪</div>
            <h3>Nothing queued</h3>
            <p>Drop files or links above. Dragged page images and video links work too — the server downloads them.</p>
          </div>
        ) : (
          <div className="da-upload-list">
            {items.map((item) => (
              <UploadRow key={item.id} item={item} discs={discs} defaults={defaults} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

const STATUS_LABEL = { queued: "waiting", uploading: "uploading", done: "stored", error: "failed", cancelled: "cancelled" };
const STATUS_TONE = { queued: "muted", uploading: "busy", done: "ok", error: "err", cancelled: "muted" };

function UploadRow({ item, discs, defaults }) {
  const editable = item.status === "queued" || item.status === "error" || item.status === "cancelled";
  return (
    <div className="da-upload-item" data-status={item.status}>
      <FileIcon file={{ mimeType: item.mime, filename: item.name }} />
      <div className="da-upload-main">
        <div className="da-row">
          <span className="da-ellipsis da-upload-name" title={item.kind === "url" ? item.url : item.name}>
            {item.name}
          </span>
          {item.kind === "url" && <span className="da-pill">link</span>}
          {item.size != null && <span className="da-muted da-small">{fmtSize(item.size)}</span>}
          <span className="da-spacer" />
          <span className="da-pill" data-tone={STATUS_TONE[item.status]}>
            {item.status === "uploading" && item.progress >= 1 ? "storing…" : STATUS_LABEL[item.status]}
          </span>
        </div>
        {item.kind === "url" && (
          <div className="da-muted da-small da-ellipsis" title={item.url}>
            {item.url}
          </div>
        )}
        {editable && (
          <div className="da-row da-wrap da-upload-target">
            <Select value={item.discId} onChange={(e) => patchUpload(item.id, { discId: e.target.value })} aria-label="Target disc">
              <option value="">Auto disc</option>
              {discs.map((d) => (
                <option key={d.id} value={d.id}>
                  #{d.id} · {d.name}
                </option>
              ))}
            </Select>
            <Select value={item.visibility} onChange={(e) => patchUpload(item.id, { visibility: e.target.value })} aria-label="Visibility">
              <option value="private">Private</option>
              <option value="public">Public</option>
            </Select>
            <Input value={item.path} onChange={(e) => patchUpload(item.id, { path: e.target.value })} aria-label="Path" placeholder="/" />
            <Button size="sm" variant="ghost" onClick={() => patchUpload(item.id, defaults)}>
              Use target
            </Button>
          </div>
        )}
        {item.status === "uploading" && (
          <div className="da-row">
            <Progress value={item.progress} max={1} />
            <span className="da-muted da-small da-pct">{Math.round(item.progress * 100)}%</span>
          </div>
        )}
        {item.status === "error" && <div className="da-err-text">{item.error?.message || String(item.error)}</div>}
        {item.status === "done" && item.result && (
          <div className="da-row da-small">
            <span className="da-muted">
              {item.result.path} · {fmtSize(item.result.sizeBytes)} · {item.result.visibility}
            </span>
            <Button
              size="sm"
              variant="link"
              onClick={() => navigate("/files", { discId: item.result.discId, path: item.result.path })}
            >
              Show in files
            </Button>
          </div>
        )}
      </div>
      <div className="da-upload-actions">
        {/*
          cancel only stops the bytes: once the body is sent the server finishes
          the store even if the client walks away, so the button goes away
        */}
        {item.status === "uploading" && item.kind === "file" && item.progress < 1 && (
          <IconButton icon="x" label="Cancel upload" onClick={() => cancelUpload(item.id)} />
        )}
        {editable && <IconButton icon="play" label="Start upload" onClick={() => startUploads([item.id])} />}
        {item.status === "error" && <IconButton icon="refresh" label="Retry" onClick={() => retryUpload(item.id)} />}
        {(item.status === "done" || item.status === "error" || item.status === "cancelled" || item.status === "queued") && (
          <IconButton icon="trash" label="Remove from queue" onClick={() => removeUpload(item.id)} />
        )}
      </div>
    </div>
  );
}
