// The UI kit — small, theme-less primitives styled by the scoped sheet in
// styles.js (every class is prefixed da-).
import React, { useEffect, useState } from "../react.js";
import { copyText, pct } from "../core/format.js";
import { toast } from "../store/toast.js";
import { Icon } from "./Icon.jsx";

const join = (...parts) => parts.filter(Boolean).join(" ");

export function Spinner({ size = 16 }) {
  return <span className="da-spinner" style={{ width: size, height: size }} aria-hidden="true" />;
}

/**
 * variant: primary | default | ghost | danger | link
 */
export function Button({ variant = "default", size = "md", loading = false, icon, children, className, type = "button", disabled, ...rest }) {
  return (
    <button
      type={type}
      className={join("da-btn", "da-btn-" + variant, size !== "md" && "da-btn-" + size, loading && "da-btn-loading", className)}
      disabled={disabled || loading || undefined}
      aria-busy={loading || undefined}
      {...rest}
    >
      {loading ? <Spinner /> : icon ? <Icon name={icon} size={size === "sm" ? 15 : 17} /> : null}
      {children != null && children !== false && <span>{children}</span>}
    </button>
  );
}

export function IconButton({ icon, label, size = 16, className, type = "button", ...rest }) {
  return (
    <button type={type} className={join("da-iconbtn", className)} title={label} aria-label={label} {...rest}>
      <Icon name={icon} size={size} />
    </button>
  );
}

/** Status chip: tone muted | ok | warn | err | busy | accent. */
export function Pill({ tone = "muted", children, className }) {
  return (
    <span className={join("da-pill", className)} data-tone={tone}>
      <i className="da-pill-dot" aria-hidden="true" />
      {children}
    </span>
  );
}

export function Field({ label, hint, children, className, row = false }) {
  return (
    <label className={join("da-field", row && "da-field-row", className)}>
      {label && <span className="da-field-label">{label}</span>}
      {children}
      {hint && <span className="da-field-hint">{hint}</span>}
    </label>
  );
}

export function Input({ className, ...rest }) {
  return <input className={join("da-input", className)} {...rest} />;
}

export function Select({ className, children, ...rest }) {
  return (
    <span className="da-select-wrap">
      <select className={join("da-select", className)} {...rest}>
        {children}
      </select>
    </span>
  );
}

export function Checkbox({ label, className, ...rest }) {
  return (
    <label className={join("da-check", className)}>
      <input type="checkbox" {...rest} />
      <span>{label}</span>
    </label>
  );
}

export function CopyButton({ value, label = "Copy", size = "sm", variant = "default" }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return undefined;
    const t = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(t);
  }, [copied]);
  return (
    <Button
      size={size}
      variant={variant}
      icon={copied ? "check" : "copy"}
      onClick={async () => {
        const ok = await copyText(value);
        if (!ok) return toast.error("Could not copy — select the text and copy it manually");
        setCopied(true);
      }}
    >
      {copied ? "Copied" : label}
    </Button>
  );
}

export function Progress({ value, max, tone, label }) {
  const percent = max > 0 ? Math.min(100, Math.round((value / max) * 100)) : 0;
  return (
    <div className="da-progress" role="progressbar" aria-valuemin={0} aria-valuemax={max || 0} aria-valuenow={value || 0} data-tone={tone} title={label}>
      <div className="da-progress-bar" style={{ width: (max > 0 ? percent : 30) + "%" }} />
    </div>
  );
}

/** Disc usage: a bar + "used of total". Unknown quota → a quiet note. */
export function QuotaBar({ used, total, compact = false }) {
  if (!total) return <span className="da-muted">{compact ? "quota unknown" : "Quota unknown — sync the disc"}</span>;
  const p = pct(used, total);
  const tone = p >= 95 ? "err" : p >= 80 ? "warn" : "ok";
  return (
    <div className="da-quota">
      <div className="da-progress" data-tone={tone}>
        <div className="da-progress-bar" style={{ width: p + "%" }} />
      </div>
      <span className="da-quota-text">
        <strong>{p}%</strong>
        {!compact && <span className="da-muted"> · used of total</span>}
      </span>
    </div>
  );
}

export function EmptyState({ icon = "folder", title, hint, action, children }) {
  return (
    <div className="da-empty">
      <div className="da-empty-icon">
        <Icon name={icon} size={26} />
      </div>
      <h3>{title}</h3>
      {hint && <p>{hint}</p>}
      {children}
      {action && <div className="da-empty-action">{action}</div>}
    </div>
  );
}

export function Pagination({ total, offset, limit, onChange }) {
  if (!total) return null;
  const from = Math.min(offset + 1, total);
  const to = Math.min(offset + limit, total);
  return (
    <div className="da-pager">
      <span className="da-muted">
        {from}–{to} of {total}
      </span>
      <IconButton icon="chevron-left" label="Previous page" disabled={offset <= 0} onClick={() => onChange(Math.max(0, offset - limit))} />
      <IconButton icon="chevron-right" label="Next page" disabled={to >= total} onClick={() => onChange(offset + limit)} />
    </div>
  );
}

export function Alert({ tone = "info", icon, children, action, className }) {
  return (
    <div className={join("da-alert", className)} data-tone={tone} role={tone === "err" ? "alert" : "status"}>
      <Icon name={icon || (tone === "err" ? "alert" : "info")} size={17} />
      <div className="da-alert-body">{children}</div>
      {action}
    </div>
  );
}

/** The usual failure block under a failed load: message + retry. */
export function ErrorBox({ error, onRetry }) {
  return (
    <Alert tone="err" action={onRetry && <Button size="sm" icon="refresh" onClick={onRetry}>Retry</Button>}>
      <strong>Could not load data.</strong> {error?.message || String(error)}
    </Alert>
  );
}
