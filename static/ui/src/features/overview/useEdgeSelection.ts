import { useCallback, useEffect, useRef, useState } from 'react';
import type { EdgeId } from '@shared/vocab';

/**
 * Which edge's drawer is open. The shared `Dialog` restores focus only to HTML openers; the flow map's openers
 * are SVG elements, so the opener is remembered here and re-focused after the drawer has closed (WCAG 2.4.3).
 */
export function useEdgeSelection(): {
  edgeId: EdgeId | null;
  open: (id: EdgeId) => void;
  close: () => void;
} {
  const [edgeId, setEdgeId] = useState<EdgeId | null>(null);
  const opener = useRef<Element | null>(null);

  const open = useCallback((id: EdgeId): void => {
    opener.current = document.activeElement;
    setEdgeId(id);
  }, []);
  const close = useCallback((): void => {
    setEdgeId(null);
  }, []);

  useEffect(() => {
    if (edgeId !== null) return;
    const el = opener.current;
    opener.current = null;
    if (el instanceof HTMLElement || el instanceof SVGElement) {
      if (el.isConnected) el.focus();
    }
  }, [edgeId]);

  return { edgeId, open, close };
}
