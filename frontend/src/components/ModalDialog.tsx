import React, { useEffect, useId, useRef } from 'react';
import { AlertTriangle, X } from 'lucide-react';

interface ModalDialogProps {
  open: boolean;
  title: string;
  subtitle?: React.ReactNode;
  tone?: 'default' | 'danger';
  onClose: () => void;
  lightDismiss?: boolean;
  preventClose?: boolean;
  children: React.ReactNode;
  footer?: React.ReactNode;
  width?: number;
}

/**
 * Native <dialog> modal following modern-web-guidance:
 * - Uses showModal() for built-in top layer, inert background, focus containment, and Esc handling.
 * - Never adds redundant role="dialog" or aria-modal.
 * - Resets dialog.returnValue on close to avoid stale values.
 * - Supports safe pointer-bounds light-dismiss fallback when closedby is unsupported.
 * - Supports preventClose while busy to block Esc/backdrop/header close mid-flight.
 */
export function ModalDialog({
  open,
  title,
  subtitle,
  tone = 'default',
  onClose,
  lightDismiss = false,
  preventClose = false,
  children,
  footer,
  width,
}: ModalDialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const pressedOutsideRef = useRef(false);

  useEffect(() => {
    const dlg = ref.current;
    if (!dlg) return;
    if (open && !dlg.open) {
      dlg.showModal();
    } else if (!open && dlg.open) {
      dlg.close();
    }
  }, [open]);

  const isOutside = (e: React.PointerEvent<HTMLDialogElement>) => {
    const dlg = ref.current;
    if (!dlg) return false;
    const r = dlg.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };

  const canLightDismiss = lightDismiss && !preventClose;
  const closedByValue = preventClose ? 'none' : canLightDismiss ? 'any' : 'closerequest';

  return (
    <dialog
      ref={ref}
      className="app-dialog"
      aria-labelledby={titleId}
      style={width ? { width: `min(${width}px, 94vw)` } : undefined}
      {...({ closedby: closedByValue } as Record<string, string>)}
      onCancel={(e) => {
        if (preventClose) {
          e.preventDefault();
        }
      }}
      onClose={() => {
        if (ref.current) {
          ref.current.returnValue = '';
        }
        onClose();
      }}
      onPointerDown={(e) => {
        if (canLightDismiss && !('closedBy' in HTMLDialogElement.prototype)) {
          pressedOutsideRef.current = isOutside(e);
        } else {
          pressedOutsideRef.current = false;
        }
      }}
      onPointerUp={(e) => {
        if (canLightDismiss && !('closedBy' in HTMLDialogElement.prototype)) {
          if (pressedOutsideRef.current && isOutside(e)) {
            ref.current?.close();
          }
          pressedOutsideRef.current = false;
        }
      }}
    >
      <div className="dialog-header">
        <div className="dialog-header-main">
          {tone === 'danger' && (
            <span className="dialog-tone-icon danger" aria-hidden="true">
              <AlertTriangle size={15} />
            </span>
          )}
          <div className="dialog-heading-text">
            <h2 id={titleId} className="dialog-title">
              {title}
            </h2>
            {subtitle && <div className="dialog-subtitle">{subtitle}</div>}
          </div>
        </div>
        <button
          type="button"
          className="btn btn-ghost btn-sm dialog-close-btn"
          aria-label="关闭窗口"
          disabled={preventClose}
          onClick={() => {
            if (!preventClose) ref.current?.close();
          }}
        >
          <X size={15} />
        </button>
      </div>
      <div className="dialog-body">{children}</div>
      {footer && <div className="dialog-footer">{footer}</div>}
    </dialog>
  );
}
