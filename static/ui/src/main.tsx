import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { view } from '@forge/bridge';
import './styles/tokens.css';
import './styles/base.css';
import { Root } from './app/Root';
import { log } from './lib/log';

async function main(): Promise<void> {
  try {
    // Must run before first render so --ds-* tokens and data-color-mode exist. A failure only costs us the
    // Atlassian theme: the fallback palette in tokens.css keeps the UI fully usable.
    await view.theme.enable();
  } catch {
    log.warn('[main.main] view.theme.enable() failed; using fallback palette');
  }
  const container = document.getElementById('root');
  if (container === null) {
    log.error('[main.main] #root not found');
    return;
  }
  createRoot(container).render(
    <StrictMode>
      <Root />
    </StrictMode>,
  );
}

void main();
