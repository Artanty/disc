// Modal + the confirmation host. Everything renders INSIDE the app's root
// element (no portals): all disc styles are scoped to .disc-app, and a portal
// to <body> would drop the dialog into the host page's stylesheet.
import React, { useEffect, useRef } from "../react.js";
import { answerConfirm, useConfirmDialog } from "../store/confirm.js";
import { Button, IconButton } from "./primitives.jsx";

export function Modal({ open, title, onClose, children, footer, width = 560, className = "" }) {
  const dialogRef = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => {
      if (e.key === "Escape" && !e.defaultPrevented) {
        e.preventDefault();
        onClose?.();
      }
    };
    document.addEventListener("keydown", onKey);
    const previous = document.activeElement;
    dialogRef.current?.focus?.();
    return () => {
      document.removeEventListener("keydown", onKey);
      if (previous && previous.focus && typeof previous.focus === "function") previous.focus();
    };
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div
      className="da-modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose?.();
      }}
    >
      <div
        className={"da-modal " + className}
        role="dialog"
        aria-modal="true"
        aria-label={typeof title === "string" ? title : undefined}
        style={{ width, maxWidth: "min(96vw, " + width + "px)" }}
        ref={dialogRef}
        tabIndex={-1}
      >
        <div className="da-modal-head">
          <h3>{title}</h3>
          <IconButton icon="x" label="Close" onClick={() => onClose?.()} />
        </div>
        <div className="da-modal-body">{children}</div>
        {footer && <div className="da-modal-foot">{footer}</div>}
      </div>
    </div>
  );
}

export function ConfirmHost() {
  const dialog = useConfirmDialog();
  return (
    <Modal
      open={!!dialog}
      title={dialog?.title || "Please confirm"}
      onClose={() => answerConfirm(false)}
      width={440}
      footer={
        <>
          <Button variant="ghost" onClick={() => answerConfirm(false)}>
            {dialog?.cancelLabel || "Cancel"}
          </Button>
          <Button variant={dialog?.danger ? "danger" : "primary"} onClick={() => answerConfirm(true)}>
            {dialog?.confirmLabel || "Confirm"}
          </Button>
        </>
      }
    >
      <div className="da-confirm-message">{dialog?.message}</div>
    </Modal>
  );
}
