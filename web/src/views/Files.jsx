// Files — browse one folder (or a whole disc), find, inspect and move what is
// stored. The list is the back's: newest first, paged (limit ≤ 200). The name
// filter and the sort work on the loaded page — the back has no search route.
// Sub-folders are derived from a recursive listing of the newest files.
import React, { useEffect, useMemo, useRef, useState } from "../react.js";
import { deleteFile, listFiles, transferFile } from "../api/endpoints.js";
import { fileUrl, hasAdmin } from "../api/client.js";
import { downloadFile } from "../api/download.js";
import { useAsync, useLocalPref } from "../hooks.js";
import { useDiscs } from "../store/discsStore.js";
import { navigate, useRoute } from "../store/routerStore.js";
import { confirm } from "../store/confirm.js";
import { toast } from "../store/toast.js";
import { fileKind, fmtSize, timeAgo } from "../core/format.js";
import { intOr, parentPath } from "../core/router.js";
import { Alert, Button, Checkbox, EmptyState, ErrorBox, IconButton, Input, Pagination, Pill, Select, Spinner } from "../ui/primitives.jsx";
import { FileDetails } from "./FileDetails.jsx";
import { PickDisc } from "./PickDisc.jsx";
import { FileIcon, discTitle } from "./shared.jsx";

const STATUS_OPTIONS = [
  ["", "Active (default)"],
  ["uploading", "Uploading"],
  ["failed", "Failed"],
  ["deleted", "Deleted"],
  ["all", "All"],
];

// "" is the back's own order (newest first); the rest sort the loaded page
const SORTS = [
  ["", "Newest"],
  ["name", "Name"],
  ["size", "Size"],
  ["updated", "Updated"],
];

const collate = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

export default function Files() {
  const { query } = useRoute();
  const { discs } = useDiscs();
  const [viewPref, setViewPref] = useLocalPref("disc.files.view", "list");
  const view = viewPref === "grid" ? "grid" : "list";

  const discId = query.discId ? Number(query.discId) || undefined : undefined;
  const path = query.path || "/";
  const recursive = query.recursive === "1";
  const status = query.status || "";
  const visibility = query.visibility || "";
  const offset = intOr(query.offset, 0, 0);
  const limit = Math.min(intOr(query.limit, 50, 1), 200);
  const q = query.q || "";
  const sort = query.sort || "";
  const dir = query.dir === "desc" ? "desc" : "asc";

  // every filter change is a URL change (deep links, back/forward work)
  const set = (patch, { replace = true, history = false } = {}) => navigate("/files", patch, { merge: true, replace: replace && !history });

  const listing = useAsync(
    () =>
      listFiles({
        discId,
        path,
        recursive: recursive ? "1" : undefined,
        status: status || undefined,
        visibility: visibility || undefined,
        limit,
        offset: offset || undefined,
      }),
    [discId, path, recursive, status, visibility, limit, offset],
  );

  // the newest files across the whole selection → the folder names under `path`
  const folderKey = [discId || "", status, visibility].join("|");
  const folderCache = useRef(new Map());
  const folders = useAsync(async () => {
    const cached = folderCache.current.get(folderKey);
    if (cached) return cached;
    const res = await listFiles({
      discId,
      status: status || undefined,
      visibility: visibility || undefined,
      recursive: "1",
      limit: 200,
      offset: 0,
    });
    const entry = { paths: res.files.map((f) => f.path), truncated: res.total > 200 };
    folderCache.current.set(folderKey, entry);
    return entry;
  }, [folderKey]);

  const childFolders = useMemo(() => {
    const base = path === "/" ? "/" : path + "/";
    const counts = new Map();
    for (const p of folders.data?.paths || []) {
      if (!p.startsWith(base) || p === path) continue;
      const rest = p.slice(base.length);
      if (!rest) continue;
      const name = rest.split("/")[0];
      counts.set(name, (counts.get(name) || 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => collate.compare(a[0], b[0]));
  }, [folders.data, path]);

  const rows = useMemo(() => {
    let out = listing.data?.files || [];
    if (q) {
      const needle = q.toLowerCase();
      out = out.filter((f) => f.filename.toLowerCase().includes(needle));
    }
    if (sort) {
      const sign = dir === "desc" ? -1 : 1;
      out = [...out].sort((a, b) => {
        if (sort === "name") return sign * collate.compare(a.filename, b.filename);
        if (sort === "size") return sign * (a.sizeBytes - b.sizeBytes);
        return sign * (Date.parse(a.updatedAt || 0) - Date.parse(b.updatedAt || 0));
      });
    }
    return out;
  }, [listing.data, q, sort, dir]);

  const [selected, setSelected] = useState(() => new Set());
  const [details, setDetails] = useState(null);
  const [pick, setPick] = useState(null); // "move" | "replicate"
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setSelected(new Set());
  }, [listing.data]);

  const selectedRows = () => (listing.data?.files || []).filter((f) => selected.has(f.publicId));
  const toggle = (id) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const togglePage = () => {
    const page = rows.map((f) => f.publicId);
    const all = page.length && page.every((id) => selected.has(id));
    setSelected(all ? new Set() : new Set(page));
  };

  const bulkDelete = async () => {
    const targets = selectedRows();
    const ok = await confirm({
      title: "Delete " + targets.length + " file" + (targets.length > 1 ? "s" : "") + "?",
      message: "Every copy on every disc is removed. This cannot be undone.",
      confirmLabel: "Delete",
      danger: true,
    });
    if (!ok) return;
    let failed = 0;
    for (const f of targets) {
      try {
        await deleteFile(f.publicId);
      } catch (err) {
        failed++;
        toast.error(err);
      }
    }
    if (targets.length - failed) toast.success((targets.length - failed) + " deleted");
    setSelected(new Set());
    listing.reload();
  };

  const bulkDownload = async () => {
    for (const f of selectedRows()) {
      try {
        await downloadFile(f);
      } catch (err) {
        toast.error(err);
        break;
      }
    }
  };

  const runTransfer = async (mode, target, filesArg) => {
    setBusy(true);
    let queued = 0;
    let failed = 0;
    for (const f of filesArg) {
      if (f.discId === target.id) continue;
      try {
        await transferFile(mode, f.publicId, target.id);
        queued++;
      } catch (err) {
        failed++;
        toast.error(err);
      }
    }
    setBusy(false);
    setPick(null);
    if (queued) setSelected(new Set()); // queued: nothing left to do with these rows here
    if (queued) toast.success((mode === "move" ? "Move" : "Copy") + " of " + queued + " file" + (queued > 1 ? "s" : "") + " queued — see Transfers");
    else if (!failed) toast.info("Already on that disc");
  };

  const crumbs = useMemo(() => {
    const out = [{ name: "root", path: "/" }];
    let acc = "";
    for (const seg of path.split("/").filter(Boolean)) {
      acc += "/" + seg;
      out.push({ name: seg, path: acc });
    }
    return out;
  }, [path]);

  const pageIds = rows.map((f) => f.publicId);
  const allSelected = pageIds.length > 0 && pageIds.every((id) => selected.has(id));
  const someSelected = pageIds.some((id) => selected.has(id));
  const total = listing.data?.total ?? 0;
  const filtersOn = !!(discId || recursive || status || visibility || q);

  return (
    <div className="da-files" data-view={view}>
      <div className="da-row da-wrap da-breadcrumbs">
        <IconButton icon="arrow-up" label="Parent folder" disabled={path === "/"} onClick={() => set({ path: parentPath(path) === "/" ? undefined : parentPath(path), offset: undefined }, { history: true })} />
        {crumbs.map((c, i) => (
          <React.Fragment key={c.path}>
            {i > 0 && <span className="da-crumb-sep">/</span>}
            <a
              href="#"
              onClick={(e) => {
                e.preventDefault();
                set({ path: c.path, offset: undefined }, { history: true });
              }}
              className={i === crumbs.length - 1 ? "da-crumb da-crumb-current" : "da-crumb"}
            >
              {c.name}
            </a>
          </React.Fragment>
        ))}
        {recursive && <Pill tone="accent">including subfolders</Pill>}
        <span className="da-spacer" />
        <IconButton icon="refresh" label="Refresh" onClick={listing.reload} />
        <IconButton icon="list" label="List view" className={view === "list" ? "da-on" : ""} onClick={() => setViewPref("list")} />
        <IconButton icon="grid" label="Grid view" className={view === "grid" ? "da-on" : ""} onClick={() => setViewPref("grid")} />
      </div>

      <div className="da-toolbar">
        <Select value={discId ?? ""} onChange={(e) => set({ discId: e.target.value ? Number(e.target.value) : undefined, offset: undefined, path: undefined })} aria-label="Disc">
          <option value="">All discs</option>
          {discs.map((d) => (
            <option key={d.id} value={d.id}>
              {discTitle(d)}
            </option>
          ))}
        </Select>
        <Select value={status} onChange={(e) => set({ status: e.target.value, offset: undefined })} aria-label="Status">
          {STATUS_OPTIONS.map(([v, label]) => (
            <option key={v} value={v}>
              {label}
            </option>
          ))}
        </Select>
        <Select value={visibility} onChange={(e) => set({ visibility: e.target.value, offset: undefined })} aria-label="Visibility">
          <option value="">All visibilities</option>
          <option value="private">Private</option>
          <option value="public">Public</option>
        </Select>
        <Checkbox label="Subfolders" checked={recursive} onChange={(e) => set({ recursive: e.target.checked ? "1" : undefined, offset: undefined })} title="List files from every folder below this one" />
        <span className="da-grow" />
        <Input type="search" placeholder="Filter by name" title="Filters the loaded page by name" value={q} onChange={(e) => set({ q: e.target.value })} aria-label="Filter by name" />
        <Select value={sort} onChange={(e) => set({ sort: e.target.value })} aria-label="Sort">
          {SORTS.map(([v, label]) => (
            <option key={v} value={v}>
              {v ? "Sort: " + label : "Order: " + label}
            </option>
          ))}
        </Select>
        {sort && (
          <IconButton icon="arrow-up" label={dir === "asc" ? "Ascending — click to reverse" : "Descending — click to reverse"} onClick={() => set({ dir: dir === "asc" ? "desc" : "asc" })} className={dir === "desc" ? "da-flip" : ""} />
        )}
      </div>

      {childFolders.length > 0 && (
        <div className="da-row da-wrap da-folders">
          <span className="da-muted da-small">Folders:</span>
          {childFolders.map(([name, count]) => (
            <button
              key={name}
              type="button"
              className="da-folder"
              onClick={() => set({ path: (path === "/" ? "" : path) + "/" + name, offset: undefined }, { history: true })}
              title={count + " file" + (count > 1 ? "s" : "")}
            >
              📁 {name} <span className="da-muted">{count}</span>
            </button>
          ))}
          {folders.data?.truncated && <span className="da-muted da-small">· from the newest 200 files</span>}
        </div>
      )}

      {listing.error ? (
        <ErrorBox error={listing.error} onRetry={listing.reload} />
      ) : (
        <>
          {selected.size > 0 && (
            <div className="da-bulkbar">
              <strong>{selected.size} selected</strong>
              <Button size="sm" icon="download" onClick={bulkDownload}>
                Download
              </Button>
              {hasAdmin() && (
                <>
                  <Button size="sm" icon="folder" onClick={() => setPick("move")}>
                    Move
                  </Button>
                  <Button size="sm" icon="copy" onClick={() => setPick("replicate")}>
                    Copy to disc
                  </Button>
                </>
              )}
              <Button size="sm" variant="danger" icon="trash" onClick={bulkDelete}>
                Delete
              </Button>
              <span className="da-spacer" />
              <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
                Clear
              </Button>
            </div>
          )}

          {listing.loading && !listing.data ? (
            <Spinner />
          ) : total === 0 ? (
            <EmptyState
              icon="folder"
              title={filtersOn ? "Nothing matches" : "This folder is empty"}
              hint={filtersOn ? "Widen the filters, or clear them to see everything." : "Upload files here, or turn on “Subfolders”."}
              action={
                filtersOn ? (
                  <Button onClick={() => navigate("/files", { replace: true })}>Clear filters</Button>
                ) : (
                  <Button variant="primary" icon="upload" onClick={() => navigate("/upload")}>
                    Upload
                  </Button>
                )
              }
            />
          ) : rows.length === 0 ? (
            <EmptyState icon="search" title="No file on this page matches the filter" hint="Try another page or a shorter name filter." />
          ) : view === "grid" ? (
            <div className="da-file-grid">
              {rows.map((f) => (
                <FileTile key={f.publicId} file={f} selected={selected.has(f.publicId)} onToggle={() => toggle(f.publicId)} onOpen={() => setDetails(f)} />
              ))}
            </div>
          ) : (
            <div className="da-table-wrap">
              <table className="da-table da-file-table">
                <thead>
                  <tr>
                    <th className="da-cell-check">
                      <input type="checkbox" checked={allSelected} ref={(el) => {
                        if (el) el.indeterminate = someSelected && !allSelected;
                      }} onChange={togglePage} aria-label="Select this page" />
                    </th>
                    <th>Name</th>
                    <th>Disc</th>
                    <th className="da-num">Size</th>
                    <th>Visibility</th>
                    <th>Updated</th>
                    <th className="da-num" aria-label="Actions" />
                  </tr>
                </thead>
                <tbody>
                  {rows.map((f) => (
                    <FileRow
                      key={f.publicId}
                      file={f}
                      discs={discs}
                      selected={selected.has(f.publicId)}
                      showPath={(recursive || !discId) && f.path !== "/"}
                      onToggle={() => toggle(f.publicId)}
                      onOpen={() => setDetails(f)}
                    />
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div className="da-row da-file-foot">
            <span className="da-muted da-small">
              {total} file{total === 1 ? "" : "s"}
              {q || sort ? " · filtered/sorted on this page" : ""}
            </span>
            <span className="da-spacer" />
            <Select value={String(limit)} onChange={(e) => set({ limit: Number(e.target.value), offset: undefined })} aria-label="Rows per page">
              {[25, 50, 100, 200].map((n) => (
                <option key={n} value={n}>
                  {n} per page
                </option>
              ))}
            </Select>
            <Pagination total={total} offset={offset} limit={limit} onChange={(next) => set({ offset: next || undefined })} />
          </div>
        </>
      )}

      {details && <FileDetails file={details} discs={discs} onClose={() => setDetails(null)} onChanged={listing.reload} />}
      <PickDisc
        open={!!pick}
        title={pick === "move" ? "Move to disc" : "Copy to disc"}
        hint={"For the " + selected.size + " selected file" + (selected.size > 1 ? "s" : "") + ". The transfers run in the background — see Transfers."}
        discs={discs}
        busy={busy}
        onClose={() => setPick(null)}
        onPick={(disc) => runTransfer(pick, disc, selectedRows())}
      />
    </div>
  );
}

function FileRow({ file, discs, selected, showPath, onToggle, onOpen }) {
  return (
    <tr className={selected ? "da-selected" : ""}>
      <td className="da-cell-check">
        <input type="checkbox" checked={selected} onChange={onToggle} aria-label={"Select " + file.filename} />
      </td>
      <td className="da-cell-icon">
        <FileIcon file={file} />
        <a
          href="#"
          className="da-ellipsis da-file-name"
          title={file.filename}
          onClick={(e) => {
            e.preventDefault();
            onOpen();
          }}
        >
          {file.filename}
        </a>
        {file.status !== "active" && (
          <Pill tone={file.status === "deleted" ? "err" : "warn"}>
            {file.status}
          </Pill>
        )}
        {showPath && (
          <span className="da-muted da-small da-ellipsis da-file-path">
            {file.path === "/" ? "/" : file.path + "/"}
          </span>
        )}
      </td>
      <td className="da-muted da-small da-ellipsis">{discTitle(discs.find((d) => d.id === file.discId))}</td>
      <td className="da-num">{fmtSize(file.sizeBytes)}</td>
      <td>
        <Pill tone={file.visibility === "public" ? "accent" : "muted"}>{file.visibility}</Pill>
      </td>
      <td className="da-muted da-small" title={file.updatedAt}>
        {timeAgo(file.updatedAt)}
      </td>
      <td>
        <div className="da-cell-actions">
          {file.status !== "deleted" && (
            <IconButton icon="download" label="Download" size={15} onClick={() => downloadFile(file).catch((err) => toast.error(err))} />
          )}
          {file.visibility === "public" && file.status !== "deleted" && (
            <IconButton icon="external" label="Open public link" size={15} onClick={() => window.open(fileUrl(file), "_blank", "noopener")} />
          )}
          <IconButton icon="eye" label="Details" size={15} onClick={onOpen} />
        </div>
      </td>
    </tr>
  );
}

function FileTile({ file, selected, onToggle, onOpen }) {
  const isImage = fileKind(file.mimeType, file.filename) === "image";
  const thumb = isImage && file.visibility === "public" ? fileUrl(file, { inline: "1" }) : "";
  return (
    <div className={"da-file-tile" + (selected ? " da-selected" : "")}>
      <input type="checkbox" checked={selected} onChange={onToggle} aria-label={"Select " + file.filename} />
      <button type="button" className="da-file-thumb" onClick={onOpen} title={file.filename}>
        {thumb ? <img src={thumb} alt="" loading="lazy" /> : <FileIcon file={file} large />}
      </button>
      <button type="button" className="da-file-tile-name da-ellipsis" onClick={onOpen} title={file.filename}>
        {file.filename}
      </button>
      <span className="da-muted da-small">
        {fmtSize(file.sizeBytes)} · {timeAgo(file.updatedAt)}
      </span>
    </div>
  );
}
