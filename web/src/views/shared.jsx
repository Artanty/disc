// Pieces shared by several views.
import React from "../react.js";
import { discStatus, fileKind, iconFor, providerLabel, fmtSize } from "../core/format.js";
import { Select } from "../ui/primitives.jsx";

export const PROVIDERS = ["google", "yandex", "mailru"];

const LOGO = { google: "G", yandex: "Y", mailru: "M", unknown: "?" };

export function ProviderBadge({ type }) {
  return (
    <span className="da-provider">
      <i className="da-provider-logo" data-type={type || "unknown"} aria-hidden="true">
        {LOGO[type] || LOGO.unknown}
      </i>
      {providerLabel(type)}
    </span>
  );
}

/** "#12 · Yandex Disk · name" for tables and selects. */
export function discTitle(disc) {
  if (!disc) return "unknown disc";
  return "#" + disc.id + " · " + providerLabel(disc.discType) + (disc.name ? " · " + disc.name : "");
}

export function discStatusTone(disc) {
  const [tone] = discStatus(disc.status);
  return tone;
}

/**
 * Target disc picker. value undefined = auto (the back's router picks an active
 * disc with room). Only discs that can take an upload are listed as choices.
 */
export function DiscSelect({ discs, value, onChange, allowAuto = true, autoLabel = "Auto — the back picks a disc", excludeId, includeInactive = false, ...rest }) {
  const options = (discs || []).filter((d) => d.id !== excludeId && (includeInactive || d.status === "active"));
  return (
    <Select value={value == null ? "" : String(value)} onChange={(e) => onChange(e.target.value === "" ? undefined : Number(e.target.value))} {...rest}>
      {allowAuto && <option value="">{autoLabel}</option>}
      {options.map((d) => (
        <option key={d.id} value={d.id}>
          {discTitle(d)}
          {d.status !== "active" ? " (" + discStatus(d.status)[1] + ")" : ""}
        </option>
      ))}
    </Select>
  );
}

export function FileIcon({ file, large = false }) {
  return (
    <span className={large ? "da-kind da-kind-lg" : "da-kind"} data-kind={fileKind(file.mimeType, file.filename)} aria-hidden="true">
      {iconFor(file.mimeType, file.filename)}
    </span>
  );
}

export function SizeCell({ value }) {
  return <span className="da-num">{fmtSize(value)}</span>;
}
