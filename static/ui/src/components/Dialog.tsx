import { useEffect, useId, useLayoutEffect, useRef } from 'react';
import type { ReactNode, RefObject } from 'react';
import { createPortal } from 'react-dom';
import { t } from '@ui/lib/i18n/messages';
import { cx } from '@ui/lib/cx';
import { IconButton } from './IconButton';
import { CloseIcon } from './Icons';
import styles from './Dialog.module.css';

export interface DialogProps {
  open: boolean;
  onClose: () => void;
  /** Rendered in the `<h2>` that names the dialog. */
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  /** Sticky footer (buttons). */
  footer?: ReactNode;
  /** `dialog` = centred modal, `drawer` = right-edge panel. */
  variant?: 'dialog' | 'drawer';
  size?: 'sm' | 'md' | 'lg';
  /** Element to focus on open. Default: the first focusable element, else the panel. */
  initialFocusRef?: RefObject<HTMLElement | null>;
  /** `alertdialog` for destructive confirmations (also disables backdrop-click close). */
  role?: 'dialog' | 'alertdialog';
  closeLabel?: string;
}

const FOCUSABLE = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'summary',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

export function getFocusable(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    (el) => el.closest('[hidden], [inert]') === null && el.getAttribute('aria-hidden') !== 'true',
  );
}

// Only the top-most dialog reacts to Esc / traps Tab.
const stack: symbol[] = [];
let scrollLocks = 0;

/**
 * Accessible modal: `role=dialog` + `aria-modal`, focus trap, Esc closes (top-most only), the rest of the page
 * is `inert`, focus returns to the element that opened it. Renders in a portal on <body>.
 */
export function Dialog({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  variant = 'dialog',
  size = 'md',
  initialFocusRef,
  role = 'dialog',
  closeLabel,
}: DialogProps) {
  const titleId = useId();
  const descId = useId();
  const backdropRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  const initialFocusRefRef = useRef(initialFocusRef);
  useEffect(() => {
    onCloseRef.current = onClose;
    initialFocusRefRef.current = initialFocusRef;
  });

  useLayoutEffect(() => {
    const backdrop = backdropRef.current;
    const panel = panelRef.current;
    if (!open || !backdrop || !panel) return;

    const id = Symbol('dialog');
    stack.push(id);
    const opener = document.activeElement;

    // Make everything else inert (so assistive tech and Tab cannot leave the dialog).
    const inerted: Element[] = [];
    for (const child of document.body.children) {
      if (child === backdrop || child.contains(backdrop) || child.hasAttribute('inert')) continue;
      child.setAttribute('inert', '');
      inerted.push(child);
    }
    scrollLocks++;
    document.documentElement.classList.add('hs-scroll-lock');

    const target =
      initialFocusRefRef.current?.current ??
      getFocusable(panel).find((el) => el.dataset.dialogClose === undefined) ??
      panel;
    target.focus();

    const onKeyDown = (event: KeyboardEvent): void => {
      if (stack[stack.length - 1] !== id) return;
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault();
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab') return;
      const focusables = getFocusable(panel);
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (!first || !last) {
        event.preventDefault();
        panel.focus();
        return;
      }
      const active = document.activeElement;
      if (event.shiftKey && (active === first || active === panel || !panel.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (active === last || !panel.contains(active))) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);

    return () => {
      document.removeEventListener('keydown', onKeyDown);
      const index = stack.indexOf(id);
      if (index !== -1) stack.splice(index, 1);
      for (const el of inerted) el.removeAttribute('inert');
      scrollLocks = Math.max(0, scrollLocks - 1);
      if (scrollLocks === 0) document.documentElement.classList.remove('hs-scroll-lock');
      if ((opener instanceof HTMLElement || opener instanceof SVGElement) && opener.isConnected) {
        opener.focus();
      }
    };
  }, [open]);

  if (!open) return null;

  return createPortal(
    <div
      ref={backdropRef}
      className={cx(styles.backdrop, variant === 'drawer' && styles.backdropDrawer)}
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && role !== 'alertdialog') onClose();
      }}
    >
      <div
        ref={panelRef}
        role={role}
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descId : undefined}
        tabIndex={-1}
        className={cx(styles.panel, styles[variant], styles[size])}
      >
        <header className={styles.header}>
          <h2 id={titleId} className={styles.title}>
            {title}
          </h2>
          <IconButton
            label={closeLabel ?? t('a11y.closeDialog')}
            icon={<CloseIcon />}
            data-dialog-close=""
            onClick={onClose}
          />
        </header>
        {description ? (
          <p id={descId} className={styles.description}>
            {description}
          </p>
        ) : null}
        <div className={styles.body}>{children}</div>
        {footer ? <footer className={styles.footer}>{footer}</footer> : null}
      </div>
    </div>,
    document.body,
  );
}

export type DrawerProps = Omit<DialogProps, 'variant'>;

/** Right-edge panel: `Dialog` with `variant="drawer"`. */
export function Drawer(props: DrawerProps) {
  return <Dialog {...props} variant="drawer" />;
}
