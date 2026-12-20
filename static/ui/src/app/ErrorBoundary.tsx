import { Component } from 'react';
import type { ErrorInfo, ReactNode } from 'react';
import { Banner } from '../components/Banner';
import { Button } from '../components/Button';
import { log } from '../lib/log';
import { t } from '../lib/i18n/messages';

interface Props {
  children: ReactNode;
  /** Label of the guarded area, for the structured log only (no user data). */
  area?: string;
}

interface State {
  crashed: boolean;
}

/** Isolates render crashes to one area: the rest of the app keeps working and the user can retry. */
export class ErrorBoundary extends Component<Props, State> {
  override state: State = { crashed: false };

  static getDerivedStateFromError(): State {
    return { crashed: true };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    log.error('[ErrorBoundary.componentDidCatch] Render crash', {
      area: this.props.area ?? 'app',
      name: error.name,
      componentStackLength: info.componentStack?.length ?? 0,
    });
  }

  override render(): ReactNode {
    if (!this.state.crashed) return this.props.children;
    return (
      <Banner
        tone="error"
        title={t('state.crash.title')}
        actions={
          <Button
            variant="primary"
            onClick={() => {
              this.setState({ crashed: false });
            }}
          >
            {t('common.retry')}
          </Button>
        }
      >
        {t('state.crash.body')}
      </Banner>
    );
  }
}
