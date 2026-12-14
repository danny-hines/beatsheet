import { useLayoutEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";

/**
 * The native modal keeps focus inside and returns it to the opener. Mount outside
 * the desktop title bar's drag region so all of the dialog remains interactive.
 */
export function ModalBackdrop({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const downOutside = useRef(false);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    dialog.querySelector<HTMLElement>('[data-initial-focus="true"]')?.focus();
    return () => dialog.close();
  }, []);
  const close = () => {
    // Brief fields commit on blur. Escape must commit them before React removes them.
    const active = document.activeElement;
    if (active instanceof HTMLElement && ref.current?.contains(active)) active.blur();
    onClose();
  };
  return createPortal(
    <dialog
      ref={ref}
      className="modal-back"
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onKeyDown={(e) => e.stopPropagation()}
      onPointerDown={(e) => { downOutside.current = e.target === e.currentTarget; }}
      onClick={(e) => {
        // Dragging a text selection past the edge of the form isn't a dismissal.
        if (downOutside.current && e.target === e.currentTarget) close();
      }}
    >
      {children}
    </dialog>,
    document.body,
  );
}
