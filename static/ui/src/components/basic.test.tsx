import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { expectNoA11yViolationsInBothModes } from '../../tests/a11y';
import {
  ArrowRightIcon,
  Badge,
  Banner,
  Button,
  Card,
  CheckIcon,
  ChevronIcon,
  CloseIcon,
  CopyIcon,
  DownloadIcon,
  EmptyState,
  ErrorIcon,
  ErrorState,
  IconButton,
  InfoIcon,
  LiveRegion,
  LockIcon,
  LossPatternDefs,
  PauseIcon,
  PlayIcon,
  RefreshIcon,
  Skeleton,
  SparkleIcon,
  Spinner,
  TierBadge,
  VisuallyHidden,
  WarningIcon,
  lossTone,
} from '.';

describe('Button', () => {
  it('clicks, defaults to type=button, and is keyboard operable', async () => {
    const onClick = vi.fn();
    const { container } = render(<Button onClick={onClick}>Save</Button>);
    const b = screen.getByRole('button', { name: 'Save' });
    expect(b).toHaveAttribute('type', 'button');
    await userEvent.tab();
    expect(b).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    await userEvent.keyboard(' ');
    expect(onClick).toHaveBeenCalledTimes(2);
    await expectNoA11yViolationsInBothModes(container);
  });
  it('loading: busy, swallows clicks, keeps focus, no disabled attr', async () => {
    const onClick = vi.fn();
    render(
      <Button loading onClick={onClick}>
        Sync
      </Button>,
    );
    const b = screen.getByRole('button', { name: 'Sync' });
    expect(b).toHaveAttribute('aria-busy', 'true');
    expect(b).not.toBeDisabled();
    await userEvent.click(b);
    expect(onClick).not.toHaveBeenCalled();
  });
  it('disabled blocks; variants/sizes/icons render', async () => {
    const onClick = vi.fn();
    const { container } = render(
      <>
        <Button
          disabled
          onClick={onClick}
          iconBefore={<CheckIcon />}
          iconAfter={<ArrowRightIcon />}
        >
          A
        </Button>
        <Button variant="primary" size="sm">
          B
        </Button>
        <Button variant="danger">C</Button>
        <Button variant="subtle">D</Button>
      </>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'A' }));
    expect(onClick).not.toHaveBeenCalled();
    await expectNoA11yViolationsInBothModes(container);
  });
});

describe('IconButton', () => {
  it('has an accessible name from label', async () => {
    const onClick = vi.fn();
    const { container } = render(
      <IconButton label="Refresh" icon={<RefreshIcon />} onClick={onClick} size="sm" />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(onClick).toHaveBeenCalled();
    await expectNoA11yViolationsInBothModes(container);
  });
});

describe('Badge', () => {
  it('always has text plus an icon', async () => {
    const { container } = render(
      <>
        <Badge tone="success">Live</Badge>
        <Badge tone="danger">Bad</Badge>
        <Badge tone="warning">Stale</Badge>
        <Badge tone="info" icon={<LockIcon />}>
          Info
        </Badge>
        <Badge>Neutral</Badge>
        <Badge tone={lossTone(1)}>L1</Badge>
        <Badge tone={lossTone(5)}>L5</Badge>
        <Badge tone="loss2">L2</Badge>
        <Badge tone="loss3">L3</Badge>
        <Badge tone="loss4">L4</Badge>
      </>,
    );
    for (const el of container.querySelectorAll('span[class*="root"]')) {
      expect(el.querySelector('svg')).not.toBeNull();
      expect(el.textContent.trim().length).toBeGreaterThan(0);
    }
    await expectNoA11yViolationsInBothModes(container);
  });
  it.each([
    ['High', 'High risk'],
    ['Medium', 'Medium risk'],
    ['Low', 'Low risk'],
    ['Baseline', 'Baseline checklist'],
    ['None', 'No handoff ahead'],
  ] as const)('TierBadge %s', (tier, text) => {
    render(<TierBadge tier={tier} />);
    expect(screen.getByText(text)).toBeInTheDocument();
  });
});

describe('Card', () => {
  it('labels the region by its heading and renders actions', async () => {
    const { container } = render(
      <Card heading="Signals" headingLevel={2} actions={<Button>Go</Button>}>
        body
      </Card>,
    );
    expect(screen.getByRole('region', { name: 'Signals' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Signals' })).toBeInTheDocument();
    await expectNoA11yViolationsInBothModes(container);
  });
  it('works without heading / as div / flush', () => {
    render(
      <>
        <Card as="div" flush>
          x
        </Card>
        <Card actions={<span>a</span>}>y</Card>
      </>,
    );
    expect(screen.getByText('x')).toBeInTheDocument();
  });
});

describe('Banner', () => {
  it('error is an alert, others are status; tone is spoken; dismiss works', async () => {
    const onDismiss = vi.fn();
    const { container } = render(
      <>
        <Banner tone="error" title="Oops" onDismiss={onDismiss}>
          msg
        </Banner>
        <Banner tone="warning">w</Banner>
        <Banner tone="success" actions={<Button>Act</Button>}>
          s
        </Banner>
        <Banner>i</Banner>
      </>,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Error: Oops');
    expect(screen.getAllByRole('status')).toHaveLength(3);
    expect(screen.getByRole('alert')).toHaveTextContent('msg');
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(onDismiss).toHaveBeenCalled();
    await expectNoA11yViolationsInBothModes(container);
  });
});

describe('Spinner / Skeleton / LiveRegion / VisuallyHidden', () => {
  it('Spinner announces a label; decorative hides', async () => {
    const { container } = render(
      <>
        <Spinner label="Loading edges" />
        <Spinner decorative size="lg" />
        <Spinner size="sm" />
      </>,
    );
    expect(screen.getAllByRole('status')).toHaveLength(2);
    expect(screen.getByText('Loading edges')).toBeInTheDocument();
    expect(screen.getByText('Loading…')).toBeInTheDocument();
    await expectNoA11yViolationsInBothModes(container);
  });
  it('Skeleton is decorative unless announce; sizes via custom properties', async () => {
    const { container } = render(
      <>
        <Skeleton lines={3} width="50%" height="2rem" />
        <Skeleton block announce label="Loading chart" />
      </>,
    );
    expect(screen.getByRole('status')).toHaveTextContent('Loading chart');
    expect(container.querySelectorAll('[aria-hidden="true"] > span')).toHaveLength(4);
    const bar = container.querySelector<HTMLElement>('[aria-hidden="true"] > span');
    expect(bar?.style.getPropertyValue('--sk-w')).toBe('50%');
    await expectNoA11yViolationsInBothModes(container);
  });
  it('LiveRegion is polite/status; assertive is alert', async () => {
    const { container, rerender } = render(<LiveRegion message="Copied" />);
    const r = screen.getByRole('status');
    expect(r).toHaveAttribute('aria-live', 'polite');
    expect(r).toHaveTextContent('Copied');
    rerender(<LiveRegion message="Boom" politeness="assertive" />);
    expect(screen.getByRole('alert')).toHaveAttribute('aria-live', 'assertive');
    await expectNoA11yViolationsInBothModes(container);
  });
  it('VisuallyHidden keeps content in the a11y tree', () => {
    render(
      <VisuallyHidden as="div" id="vh">
        secret
      </VisuallyHidden>,
    );
    expect(screen.getByText('secret')).toBeInTheDocument();
  });
});

describe('EmptyState / ErrorState', () => {
  it('EmptyState defaults and custom content', async () => {
    const { container } = render(
      <>
        <EmptyState />
        <EmptyState
          title="No edges"
          description="d"
          icon={<InfoIcon size={32} />}
          action={<Button>Do</Button>}
          headingLevel={2}
        />
      </>,
    );
    expect(screen.getByText('Nothing to show yet')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'No edges' })).toBeInTheDocument();
    await expectNoA11yViolationsInBothModes(container);
  });
  it('ErrorState: message by code, action by code, handler required', async () => {
    const onRetry = vi.fn();
    const onSync = vi.fn();
    const onSignIn = vi.fn();
    const { container, rerender } = render(
      <ErrorState error={{ code: 'UPSTREAM' }} onRetry={onRetry} />,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('couldn’t reach');
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalled();
    await expectNoA11yViolationsInBothModes(container);
    rerender(<ErrorState error={{ code: 'NOT_SYNCED' }} onSync={onSync} />);
    await userEvent.click(screen.getByRole('button', { name: 'Sync now' }));
    expect(onSync).toHaveBeenCalled();
    rerender(
      <ErrorState error={{ code: 'UNAUTHORIZED' }} onSignIn={onSignIn} compact title="Hi" />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Reload page' }));
    expect(onSignIn).toHaveBeenCalled();
    rerender(<ErrorState error={{ code: 'FORBIDDEN' }} onRetry={onRetry} />);
    expect(screen.queryByRole('button')).toBeNull();
    rerender(<ErrorState error={{ code: 'NOT_SYNCED' }} />);
    expect(screen.queryByRole('button')).toBeNull();
  });
  it('never renders the server message', () => {
    render(<ErrorState error={{ code: 'INTERNAL', details: { secret: 'stack trace' } }} />);
    expect(screen.queryByText(/stack trace/)).toBeNull();
  });
});

describe('Icons', () => {
  it('are decorative by default and labelled with a title', async () => {
    const all = [
      CheckIcon,
      WarningIcon,
      InfoIcon,
      ErrorIcon,
      CopyIcon,
      DownloadIcon,
      PlayIcon,
      PauseIcon,
      CloseIcon,
      RefreshIcon,
      ArrowRightIcon,
      SparkleIcon,
      LockIcon,
    ];
    const { container } = render(
      <>
        {all.map((I, i) => (
          <I key={i} />
        ))}
        {(['up', 'right', 'down', 'left'] as const).map((d) => (
          <ChevronIcon key={d} direction={d} />
        ))}
        <CheckIcon title="Done" size={24} />
      </>,
    );
    expect(container.querySelectorAll('svg[aria-hidden="true"]')).toHaveLength(all.length + 4);
    expect(screen.getByRole('img', { name: 'Done' })).toHaveAttribute('width', '24');
    await expectNoA11yViolationsInBothModes(container);
  });
});

describe('LossPatternDefs', () => {
  it('defines 5 distinct patterns', () => {
    const { container } = render(
      <svg role="img" aria-label="x">
        <LossPatternDefs />
      </svg>,
    );
    expect([...container.querySelectorAll('pattern')].map((p) => p.id)).toEqual(
      [1, 2, 3, 4, 5].map((n) => `hs-loss-pattern-${n}`),
    );
  });
});
