import { router } from '@forge/bridge';
import { log } from '@ui/lib/log';
import { projectPageLocation } from './guardModel';
import styles from './GuardPanel.module.css';

/**
 * Link-styled button that opens the Hindsight project page. Navigation goes through the Forge bridge router
 * (the HOST navigates); the sandboxed iframe never sets `target="_top"` or touches `window.top` (SEC-11).
 * Renders nothing when the project key fails validation.
 */
export function OpenHindsightLink({
  projectKey,
  children,
}: {
  projectKey: string;
  children: string;
}) {
  const location = projectPageLocation(projectKey);
  if (location === null) return null;
  return (
    <button
      type="button"
      className={styles.link}
      onClick={() => {
        void (async () => {
          try {
            await router.navigate(location);
          } catch {
            log.warn('[guard.openHindsight] navigation failed');
          }
        })();
      }}
    >
      {children}
    </button>
  );
}
