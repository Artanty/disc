// One file, in full: inline preview (when the back can render it), metadata,
// replicas, a new version, and the transfer/delete actions.
import React, { useEffect, useRef, useState } from "../react.js";
import { deleteFile, listReplicas, transferFile, uploadFile } from "../api/endpoints.js";
import { fileUrl, hasAdmin, hasApiKey } from "../api/client.js";
import { downloadBlob } from "../api/download.js";
import { downloadFile } from "../api/download.js";
import { useAsync } from "../hooks.js";
import { confirm } from "../store/confirm.js";
import { toast } from "../store/toast.js";
import { copyText, fileKind, fmtDate, fmtSize, isPreviewable, readTextHead, truncate } from "../core/format.js";
import { Modal } from "../ui/Modal.jsx";
import { Alert, Button, CopyButton, Pill, Progress, Spinner } from "../ui/primitives.jsx";
import { PickDisc } from "./PickDisc.jsx";
import { discTitle } from "./shared.jsx";

/** Above this a preview would pull the whole file into memory — download instead. */
export const PREVIEW_MAX = 64 * 1024 * 1024;

/**
 * Bytes of a stored file, loaded for a preview: public files stream straight
 * from the back, private ones go with the headers. Returns the blob and an
 * object URL for it (revoked when the file changes or the preview unmounts).
 */
function useStoredBlob(file) {
  const [blob, setBlob] = useState(null);
  const [error, setError] = useState(null);
  const [url, setUrl] = useState(null);
  const created = useRef("");

  useEffect(() => {
    let alive = true;
    let objectUrl = "";
    setBlob(null);
    setUrl(null);
    setError(null);
    downloadBlob(file)
      .then((bytes) => {
        if (!alive) return;
        objectUrl = URL.createObjectURL(bytes);
        created.current = objectUrl;
        setBlob(bytes);
        setUrl(objectUrl);
      })
      .catch((err) => alive && setError(err));
    return () => {
      alive = false;
      if (created.current) URL.revokeObjectURL(created.current);
      created.current = "";
    };
  }, [file.publicId]);
  return { blob, url, error };
}

/** The head of a text file — the point is a glance, not an editor. */
function TextPreview({ blob }) {
  const [head, setHead] = useState(null);
  useEffect(() => {
    let alive = true;
    setHead(null);
    readTextHead(blob).then(
      (result) => alive && setHead(result),
      () => alive && setHead({ text: "", truncated: false }),
    );
    return () => {
      alive = false;
    };
  }, [blob]);
  if (!head) return <Spinner />;
  return (
    <pre className="da-preview-text">
      {head.text}
      {head.truncated ? "\n…" : ""}
    </pre>
  );
}

function Preview({ file }) {
  const { blob, url, error } = useStoredBlob(file);
  const kind = fileKind(file.mimeType, file.filename);

  if (error) return <Alert tone="err">Preview failed: {error.message}</Alert>;
  if (!url || !blob) return <Spinner />;
  if (kind === "image") return <img className="da-preview" src={url} alt={file.filename} />;
  if (kind === "video") return <video className="da-preview" src={url} controls preload="metadata" />;
  if (kind === "audio") return <audio className="da-preview-audio" src={url} controls />;
  if (kind === "pdf") return <iframe className="da-preview da-preview-pdf" src={url} title={file.filename} />;
  if (kind === "text") return <TextPreview blob={blob} />;
  return <a href={url} target="_blank" rel="noopener noreferrer">Open</a>;
}

function Replicas({ file, discs }) {
  const reps = useAsync(() => listReplicas(file.publicId), [file.publicId]);
  if (!hasAdmin()) return null;
  return (
    <div className="da-section">
      <div className="da-section-title">
        <span>Copies</span>
        <small>{reps.loading ? "loading…" : (reps.data?.length || 0) + " on disc"}</small>
      </div>
      {reps.error ? (
        <Alert tone="err">{reps.error.message}</Alert>
      ) : reps.data?.length ? (
        <table className="da-table">
          <thead>
            <tr>
              <th>Disc</th>
              <th>State</th>
              <th>Size</th>
              <th>SHA-256</th>
            </tr>
          </thead>
          <tbody>
            {reps.data.map((r) => (
              <tr key={r.id}>
                <td>{discTitle(discs.find((d) => d.id === r.discId))}</td>
                <td>
                  <Pill tone={r.state === "active" ? "ok" : r.state === "stale" ? "warn" : "muted"}>{r.state}</Pill>
                </td>
                <td>{fmtSize(r.sizeBytes)}</td>
                <td className="da-mono">{truncate(r.sha256, 18)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        !reps.loading && <p className="da-muted da-small">No replica rows.</p>
      )}
    </div>
  );
}

/** ?overwrites=<publicId>: same logical file, new bytes, on the same disc. */
function NewVersion({ file, onChanged }) {
  const [state, setState] = useState({ status: "idle", progress: 0 });
  const controller = useRef(null);

  const pick = async (e) => {
    const next = e.target.files?.[0];
    e.target.value = "";
    if (!next) return;
    const c = new AbortController();
    controller.current = c;
    setState({ status: "uploading", progress: 0 });
    try {
      const updated = await uploadFile({
        file: next,
        discId: file.discId,
        visibility: file.visibility,
        path: file.path,
        overwrites: file.publicId,
        signal: c.signal,
        onProgress: (loaded, total) => total && setState((s) => ({ ...s, progress: loaded / total })),
      });
      setState({ status: "idle", progress: 0 });
      toast.success("New version stored: " + updated.filename);
      onChanged?.(updated);
    } catch (err) {
      setState({ status: "idle", progress: 0 });
      if (err?.name !== "AbortError") toast.error(err);
    }
  };

  return (
    <div className="da-row da-wrap">
      <input type="file" hidden id={"da-newver-" + file.publicId} onChange={pick} />
      {state.status === "uploading" ? (
        <>
          <Progress value={state.progress} max={1} />
          <span className="da-muted da-small">{Math.round(state.progress * 100)}%</span>
          <Button size="sm" onClick={() => controller.current?.abort()}>
            Cancel
          </Button>
        </>
      ) : (
        <Button size="sm" icon="upload" onClick={() => document.getElementById("da-newver-" + file.publicId)?.click()}>
          Upload a new version
        </Button>
      )}
    </div>
  );
}

/** The shareable download URL of a public file (a private one has none to share). */
const publicLinkOf = (file) => (file.visibility === "public" ? fileUrl(file) : "");

export function FileDetails({ file, discs, onClose, onChanged }) {
  const [pick, setPick] = useState(null); // "move" | "replicate"
  const [busy, setBusy] = useState(false);
  const admin = hasAdmin();
  const previewable = isPreviewable(file.mimeType, file.filename);

  const transfer = async (target) => {
    setBusy(true);
    try {
      await transferFile(pick, file.publicId, target.id);
      toast.success((pick === "move" ? "Move" : "Copy") + " to disc #" + target.id + " queued");
      setPick(null);
    } catch (err) {
      toast.error(err);
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    const ok = await confirm({
      title: "Delete this file?",
      message: `“${file.filename}” is deleted from every disc that holds a copy. This cannot be undone.`,
      confirmLabel: "Delete",
      danger: true,
    });
    if (!ok) return;
    try {
      await deleteFile(file.publicId);
      toast.success("Deleted " + file.filename);
      onClose();
      onChanged?.();
    } catch (err) {
      toast.error(err);
    }
  };

  return (
    <>
      <Modal
        open
        title={file.filename}
        onClose={onClose}
        width={780}
        footer={
          <>
            <Button variant="primary" icon="download" onClick={() => downloadFile(file).catch((err) => toast.error(err))}>
              Download
            </Button>
            {file.visibility === "public" && <CopyButton variant="default" value={publicLinkOf(file)} label="Copy link" />}
            {admin && (
              <>
                <Button icon="transfer" onClick={() => setPick("replicate")}>
                  Copy to disc
                </Button>
                <Button icon="folder" onClick={() => setPick("move")}>
                  Move
                </Button>
              </>
            )}
            <span className="da-spacer" />
            <Button variant="danger" icon="trash" onClick={remove}>
              Delete
            </Button>
          </>
        }
      >
        <div className="da-col">
          {previewable && file.sizeBytes <= PREVIEW_MAX ? (
            <Preview key={file.publicId} file={file} />
          ) : (
            <p className="da-muted da-small">
              {previewable ? "Too large to preview — download it instead." : "No inline preview for this type."}
            </p>
          )}

          <dl className="da-kv">
            <dt>Size</dt>
            <dd>{fmtSize(file.sizeBytes)}</dd>
            <dt>Disc</dt>
            <dd>{discTitle(discs.find((d) => d.id === file.discId))}</dd>
            <dt>Path</dt>
            <dd className="da-mono">{file.path}</dd>
            <dt>Type</dt>
            <dd className="da-mono">{file.mimeType || "unknown"}</dd>
            <dt>Visibility</dt>
            <dd>
              <Pill tone={file.visibility === "public" ? "accent" : "muted"}>{file.visibility}</Pill>
            </dd>
            <dt>Status</dt>
            <dd>
              <Pill tone={file.status === "active" ? "ok" : file.status === "deleted" ? "err" : "warn"}>{file.status}</Pill>
            </dd>
            <dt>Created</dt>
            <dd>{fmtDate(file.createdAt)}</dd>
            <dt>Updated</dt>
            <dd>{fmtDate(file.updatedAt)}</dd>
            {file.deletedAt && (
              <>
                <dt>Deleted</dt>
                <dd>{fmtDate(file.deletedAt)}</dd>
              </>
            )}
            <dt>Public ID</dt>
            <dd className="da-row da-gap-sm">
              <span className="da-mono">{file.publicId}</span>
              <Button size="sm" variant="ghost" icon="copy" onClick={() => copyText(file.publicId).then((ok) => ok && toast.success("Copied"))} aria-label="Copy public ID" />
            </dd>
            <dt>SHA-256</dt>
            <dd className="da-mono da-break">{file.sha256 || "—"}</dd>
            {file.metadata && Object.keys(file.metadata).length > 0 && (
              <>
                <dt>Metadata</dt>
                <dd className="da-mono da-break">{JSON.stringify(file.metadata)}</dd>
              </>
            )}
          </dl>

          {file.status !== "deleted" && (
            <>
              <Replicas file={file} discs={discs} />
              {hasApiKey() && <NewVersion file={file} onChanged={(f) => onChanged?.("updated", f)} />}
            </>
          )}
        </div>
      </Modal>
      <PickDisc
        open={!!pick}
        title={pick === "move" ? "Move to disc" : "Copy to disc"}
        hint={pick === "move" ? "The transfer runs in the background — see Transfers." : "A replica is queued — see Transfers."}
        discs={discs}
        excludeIds={[file.discId]}
        busy={busy}
        onClose={() => setPick(null)}
        onPick={transfer}
      />
    </>
  );
}
