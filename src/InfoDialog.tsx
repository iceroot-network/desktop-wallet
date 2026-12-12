import { useEffect, useId, useRef } from "react";
import type { ReactNode, RefObject } from "react";
import { createPortal } from "react-dom";

/**
 * A modal dialog in a layer of its own on the document body, so no transform or overflow of the
 * flow around the button that opened it confines it. The layer takes `theme`, the theme of the
 * page around that button, since it renders outside that page. While it is open every other
 * element of the body is inert; closing it, or its page going away, takes inert off only the
 * elements it made inert, so what was inert before it opened stays inert. Focus starts on its
 * title and returns to `returnFocus` when that button is still on the page and not inert. Escape,
 * like the close button, dismisses the dialog unless a save is in progress.
 */
export function InfoDialog({ title, closeLabel, className, theme, returnFocus, onClose, children, primaryAction, busy }: { title: string; closeLabel: string; className: string; theme: string | undefined; returnFocus: RefObject<HTMLButtonElement | null>; onClose: () => void; children?: ReactNode; primaryAction?: ReactNode; busy?: boolean }) {
  const titleId = useId();
  const layer = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    const behind = Array.from(document.body.children).filter(element => element !== layer.current && !element.hasAttribute("inert"));
    for (const element of behind) element.setAttribute("inert", "");
    heading.current?.focus({ preventScroll: true });
    return () => {
      for (const element of behind) element.removeAttribute("inert");
      const button = returnFocus.current;
      if (button?.isConnected && !button.closest("[inert]")) button.focus();
    };
  }, [returnFocus]);
  useEffect(() => {
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape" && !busy) onClose(); };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [onClose, busy]);
  return createPortal(<div ref={layer} className="modal-backdrop" data-theme={theme}>
    <section className={`modal ${className}`} role="dialog" aria-modal="true" aria-labelledby={titleId}>
      <div className="modal-body">
        <div className="modal-heading"><h2 id={titleId} ref={heading} tabIndex={-1}>{title}</h2></div>
        {children}
        <div className="modal-actions">
          <button type="button" disabled={busy} className={primaryAction ? "button button-secondary" : "button button-primary"} onClick={onClose}>{closeLabel}</button>
          {primaryAction}
        </div>
      </div>
    </section>
  </div>, document.body);
}
