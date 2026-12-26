// Pick a target disc for a transfer (move / replicate), one file or many.
import React from "../react.js";
import { fmtSize } from "../core/format.js";
import { Modal } from "../ui/Modal.jsx";
import { Pill } from "../ui/primitives.jsx";
import { ProviderBadge, discStatusTone } from "./shared.jsx";

/**
 * excludeIds: discs every selected file already lives on (hidden — the back
 * would answer 409 replica_exists anyway).
 */
export function PickDisc({ open, title = "Choose a disc", hint, discs, excludeIds = [], busy, onClose, onPick }) {
  const options = (discs || []).filter((d) => !excludeIds.includes(d.id));
  return (
    <Modal open={open} title={title} onClose={onClose} width={480}>
      {hint && <p className="da-muted da-small" style={{ marginBottom: 12 }}>{hint}</p>}
      {options.length === 0 ? (
        <p className="da-muted">No other disc to use — connect another storage account first.</p>
      ) : (
        <div className="da-pick-list">
          {options.map((d) => (
            <button
              key={d.id}
              type="button"
              className="da-pick"
              onClick={() => onPick(d)}
              disabled={busy || d.status !== "active"}
              title={d.status !== "active" ? "This disc is " + d.status : undefined}
            >
              <ProviderBadge type={d.discType} />
              <span className="da-ellipsis">{d.name}</span>
              <span className="da-muted da-small">#{d.id}</span>
              {d.quota?.freeBytes != null && <span className="da-muted da-small">{fmtSize(d.quota.freeBytes)} free</span>}
              <span className="da-spacer" />
              <Pill tone={discStatusTone(d)}>{d.status}</Pill>
            </button>
          ))}
        </div>
      )}
    </Modal>
  );
}
