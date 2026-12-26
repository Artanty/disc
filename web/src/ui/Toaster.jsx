// Renders the toast store; mounted once in the app shell.
import React from "../react.js";
import { dismissToast, useToasts } from "../store/toast.js";
import { Icon } from "./Icon.jsx";
import { IconButton } from "./primitives.jsx";

const TONE_ICON = { success: "check", error: "alert", warn: "alert", info: "info" };

export function Toaster() {
  const items = useToasts();
  return (
    <div className="da-toaster" role="status" aria-live="polite">
      {items.map((t) => (
        <div key={t.id} className="da-toast" data-tone={t.tone}>
          <Icon name={TONE_ICON[t.tone] || "info"} size={17} />
          <div className="da-toast-body">
            <div className="da-toast-message">{t.message}</div>
            {t.detail && <div className="da-toast-detail">{t.detail}</div>}
          </div>
          <IconButton icon="x" label="Dismiss" size={14} onClick={() => dismissToast(t.id)} />
        </div>
      ))}
    </div>
  );
}
