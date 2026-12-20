import {
  cloneElement,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import type { ReactElement, ReactNode } from 'react';
import { cx } from '@ui/lib/cx';
import styles from './Tooltip.module.css';

export interface TooltipProps {
  content: ReactNode;
  /** A single FOCUSABLE element (button, link, input). It receives `aria-describedby`. */
  children: ReactElement<{ 'aria-describedby'?: string }>;
  placement?: 'top' | 'bottom';
  className?: string | undefined;
}

const GAP = 6;
const EDGE = 4;
const HIDE_DELAY_MS = 120;

/**
 * Tooltip meeting WCAG 1.4.13: shown on hover AND keyboard focus; dismissible with Esc without moving
 * focus; hoverable (pointer can move onto it); persistent until dismissed/blurred. Positioned with
 * `position: fixed` via CSS custom properties (CSP-safe), flipped/clamped to stay inside the viewport.
 * The text is always in the DOM and linked with `aria-describedby`, so screen readers get it on focus.
 */
export function Tooltip({ content, children, placement = 'top', className }: TooltipProps) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLSpanElement>(null);
  const tipRef = useRef<HTMLSpanElement>(null);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearTimer = useCallback((): void => {
    if (hideTimer.current !== null) clearTimeout(hideTimer.current);
    hideTimer.current = null;
  }, []);
  const show = useCallback((): void => {
    clearTimer();
    setOpen(true);
  }, [clearTimer]);
  const hideSoon = useCallback((): void => {
    clearTimer();
    hideTimer.current = setTimeout(() => {
      setOpen(false);
    }, HIDE_DELAY_MS);
  }, [clearTimer]);

  useEffect(() => clearTimer, [clearTimer]);

  useLayoutEffect(() => {
    const wrap = wrapRef.current;
    const tip = tipRef.current;
    if (!open || !wrap || !tip) return;
    const place = (): void => {
      const trigger = wrap.getBoundingClientRect();
      const box = tip.getBoundingClientRect();
      let side = placement;
      if (side === 'top' && trigger.top - box.height - GAP < 0) side = 'bottom';
      else if (side === 'bottom' && trigger.bottom + box.height + GAP > window.innerHeight)
        side = 'top';
      const top = side === 'top' ? trigger.top - box.height - GAP : trigger.bottom + GAP;
      const maxLeft = Math.max(EDGE, window.innerWidth - box.width - EDGE);
      const left = Math.min(
        Math.max(EDGE, trigger.left + trigger.width / 2 - box.width / 2),
        maxLeft,
      );
      tip.style.setProperty('--tt-top', `${Math.round(top)}px`);
      tip.style.setProperty('--tt-left', `${Math.round(left)}px`);
    };
    place();
    const dismiss = (): void => {
      setOpen(false);
    };
    window.addEventListener('scroll', dismiss, true);
    window.addEventListener('resize', dismiss);
    return () => {
      window.removeEventListener('scroll', dismiss, true);
      window.removeEventListener('resize', dismiss);
    };
  }, [open, placement]);

  return (
    <span
      ref={wrapRef}
      className={cx(styles.wrap, className)}
      role="presentation"
      onMouseEnter={show}
      onMouseLeave={hideSoon}
      onFocus={show}
      onBlur={hideSoon}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && open) {
          // Dismiss the tooltip only; do not let Esc also close an enclosing dialog.
          event.preventDefault();
          event.stopPropagation();
          setOpen(false);
        }
      }}
    >
      {cloneElement(children, { 'aria-describedby': id })}
      <span ref={tipRef} id={id} role="tooltip" hidden={!open} className={styles.tip}>
        {content}
      </span>
    </span>
  );
}
