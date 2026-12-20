import { useCallback, useEffect, useRef, useState } from 'react';
import styles from './VisuallyHidden.module.css';

export interface LiveRegionProps {
  /** Text to announce. Change it to announce again; empty clears the region. */
  message: string;
  politeness?: 'polite' | 'assertive';
}

/**
 * A persistent, visually hidden live region (mount it once, early, and change `message`; screen readers do not
 * announce regions that are inserted together with their content).
 */
export function LiveRegion({ message, politeness = 'polite' }: LiveRegionProps) {
  return (
    <div
      className={styles.root}
      role={politeness === 'assertive' ? 'alert' : 'status'}
      aria-live={politeness}
      aria-atomic="true"
    >
      {message}
    </div>
  );
}

/**
 * `const [message, announce] = useLiveMessage();` then `<LiveRegion message={message} />`.
 * The message clears itself after `clearAfterMs`; announcing the same text twice still re-announces.
 */
export function useLiveMessage(clearAfterMs = 5000): [string, (text: string) => void] {
  const [state, setState] = useState({ text: '', n: 0 });
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current);
    },
    [],
  );

  const announce = useCallback(
    (text: string) => {
      if (timer.current !== null) clearTimeout(timer.current);
      setState((prev) => ({ text, n: prev.n + 1 }));
      timer.current = setTimeout(() => {
        setState((prev) => ({ text: '', n: prev.n + 1 }));
      }, clearAfterMs);
    },
    [clearAfterMs],
  );

  // Alternate a zero-width space so an identical repeated message is still a DOM change.
  const message = state.text === '' ? '' : state.n % 2 === 0 ? `${state.text}\u200B` : state.text;
  return [message, announce];
}
