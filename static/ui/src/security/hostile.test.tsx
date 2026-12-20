/**
 * SEC-10 (XSS): every component that renders a server-provided string is fed hostile input (HTML/script
 * payloads, `javascript:` URLs, template syntax, 5,000-character strings, bidi overrides / zero-width characters,
 * prototype-pollution keys, enum values the UI has never heard of) and the DOM is asserted INERT: the payload is
 * visible as plain text, and nothing executable, navigable or stylable appears.
 */
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ok } from '@shared/result';
import type { BriefDTO, EdgeDetailDTO, OverviewDTO, SettingsDTO, TrendsDTO } from '@shared/defs';
import {
  bootstrapFixture,
  briefFixture,
  edgeDetailFixture,
  overviewFixture,
  settingsFixture,
  trendsFixture,
} from '../../tests/mocks/fixtures';
import { Root } from '../app/Root';
import GuardPanel, { resetGuardSeen } from '../features/guard/GuardPanel';
import { mock, renderProject } from '../features/overview/testkit';

const LONG = `L${'0123456789'.repeat(500)}`;

/** [name, payload]. `visible` = the exact text that must be on the page, as text. */
const PAYLOADS = [
  ['img onerror', '<img src=x onerror=alert(1)>'],
  ['script + svg onload', '<script>window.__pwned=1</script><svg/onload=window.__pwned=1>'],
  ['attribute breakout', '"><iframe srcdoc="<script>window.__pwned=1</script>"></iframe>'],
  ['javascript: url', 'javascript:window.__pwned=1//'],
  ['template syntax', '${window.__pwned=1} {{constructor.constructor("window.__pwned=1")()}}'],
  ['css injection', 'x;background:url(https://evil.example/x.png);}</style><style>*{display:none}'],
] as const;

/** Text we expect on the page; bidi overrides / zero-width characters are removed at the boundary. */
const SPOOF = 'Re\u202Eview\u200B \u2066x\u2069\uFEFF';
const SPOOF_CLEAN = 'Review x';

declare global {
  interface Window {
    __pwned?: number;
  }
}

const URL_ATTRS = ['href', 'src', 'srcdoc', 'action', 'formaction', 'xlink:href', 'data', 'poster'];
const EXECUTABLE = 'script, iframe, frame, object, embed, img, video, audio, source, base, link';

/** Asserts that nothing in <body> can execute, navigate or load anything. */
function expectInert(): void {
  const body = document.body;
  expect(
    [...body.querySelectorAll(EXECUTABLE)].map((el) => el.outerHTML.slice(0, 80)),
    'executable / loading elements',
  ).toEqual([]);
  for (const el of body.querySelectorAll('*')) {
    for (const name of el.getAttributeNames()) {
      expect(name.startsWith('on'), `event handler attribute ${name} on <${el.tagName}>`).toBe(
        false,
      );
      if (URL_ATTRS.includes(name)) {
        const value = el.getAttribute(name) ?? '';
        expect(value.startsWith('#'), `${name}="${value}" on <${el.tagName}>`).toBe(true);
      }
      if (name === 'style') {
        expect(el.getAttribute(name), `style on <${el.tagName}>`).not.toMatch(
          /url\(|expression\(|javascript:|@import/i,
        );
      }
    }
  }
  expect(window.__pwned).toBeUndefined();
}

function visible(text: string): void {
  expect(document.body.textContent).toContain(text);
}

let alertSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  delete window.__pwned;
  alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => undefined);
  resetGuardSeen();
});
afterEach(() => {
  expect(alertSpy).not.toHaveBeenCalled();
});

// ───────────── project page: overview, map, hotspots, handoffs, drawer ─────────────

function hostileOverview(p: string): OverviewDTO {
  const base = overviewFixture();
  const edge = base.edges.find((e) => e.id === 'build>review');
  return {
    ...base,
    stages: base.stages.map((s) => (s.id === 'build' ? { ...s, label: p } : s)),
    kpis: {
      ...base.kpis,
      leakiest: { edgeId: 'build>review', label: p, rate: edge?.rate ?? 0.4 },
    },
    unmappedStatuses: [
      { id: '1', name: p, count: 3 },
      { id: '2', name: LONG },
      { id: '__proto__', name: SPOOF },
    ],
    degraded: [p, 'capped'],
  };
}

function hostileDetail(edgeId: string, p: string): EdgeDetailDTO {
  const d = edgeDetailFixture(edgeId);
  if (d === null) throw new Error(`no fixture for ${edgeId}`);
  return {
    ...d,
    label: p,
    signals: d.signals.map((s, i) => ({ ...s, label: i === 0 ? p : s.label })),
    learned: d.learned.map((l, i) => ({
      ...l,
      label: i === 0 ? p : l.label,
      evidence: i === 0 ? `${p} ${LONG}` : l.evidence,
    })),
    baselineFeatures: d.baselineFeatures.map((b) => ({ ...b, label: p })),
    exampleKeys: [p, 'PROJ-41', "PROJ-41') OR project is not EMPTY --", 'proj-1', 'PROJ-1\nPROJ-2'],
  };
}

describe.each(PAYLOADS)('project page with hostile server strings: %s', (_name, p) => {
  it('overview: KPIs, flow map, hotspots, banners and the table alternative stay inert', async () => {
    mock().setHandler('getOverview', () => ok(hostileOverview(p)));
    await renderProject();
    await screen.findByRole('heading', { name: 'Flow map' });
    // leakiest label (KPI), stage label (map node, SVG text), unmapped status (banner)
    visible(p);
    expectInert();
  });

  it('edge drawer: labels, evidence, signals, baseline items, example keys and Jira summaries', async () => {
    mock().setHandler('getEdgeDetail', (a) => ok(hostileDetail(a.edgeId, p)));
    mock().setJiraHandler(
      () =>
        new Response(
          JSON.stringify({
            issues: [
              { key: 'PROJ-41', fields: { summary: p, status: { name: p } } },
              { key: 'PROJ-57', fields: { summary: LONG, status: { name: SPOOF } } },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
    );
    await renderProject();
    const user = userEvent.setup();
    const hotspots = await screen.findAllByRole('button', { name: /^Open details for/ });
    await user.click(hotspots[0]!);
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByText('Signals');
    await waitFor(() => {
      expect(within(dialog).getAllByText(/^PROJ-\d+$/).length).toBeGreaterThan(0);
    });
    visible(p);
    // only well-formed keys ever reach JQL
    const jql = decodeURIComponent(mock().jiraCalls.at(-1)?.path ?? '');
    expect(jql).toContain('key in (PROJ-41)');
    expect(jql).not.toMatch(/OR project|proj-1|alert|<|>/);
    expectInert();
  });

  it('settings: status names, issue types, agent ids and lexicon', async () => {
    const settings: SettingsDTO = settingsFixture({
      statuses: settingsFixture().statuses.map((s, i) => ({
        ...s,
        name: i === 0 ? p : s.name,
      })),
      issueTypes: [p, LONG.slice(0, 40)],
      agentAccountIds: [p],
      extraLexicon: [p, SPOOF],
    });
    await renderProject({ boot: { settings } });
    const user = userEvent.setup();
    await user.click(screen.getByRole('tab', { name: /Settings/ }));
    await screen.findByRole('heading', { level: 2, name: 'Settings' });
    visible(p);
    expectInert();
  });

  it('trends: chart labels, captions and data tables', async () => {
    mock().setHandler('getTrends', (a) => {
      const base: TrendsDTO = trendsFixture(a);
      return ok({
        ...base,
        byEdge: base.byEdge.map((e, i) => ({ ...e, label: i === 0 ? p : e.label })),
      });
    });
    await renderProject();
    const user = userEvent.setup();
    await user.click(screen.getByRole('tab', { name: 'Trends' }));
    await screen.findAllByText(p, { exact: false });
    expectInert();
  });
});

// ───────────── guard panel ─────────────

describe.each(PAYLOADS)('guard panel with hostile server strings: %s', (_name, p) => {
  it('checklist labels, evidence, signals, example keys and the copied note stay inert', async () => {
    const brief = briefFixture('PROJ-1');
    const hostile: BriefDTO = {
      ...brief,
      items: brief.items.map((i, idx) => ({
        ...i,
        label: idx === 0 ? p : i.label,
        evidence: idx === 0 ? `${p} ${LONG}` : i.evidence,
      })),
      commonSignals: brief.commonSignals.map((s, i) => ({ ...s, label: i === 0 ? p : s.label })),
      exampleKeys: [p, 'PROJ-41'],
      note: `Handoff: ${p}\n${LONG}`,
    };
    mock().setHandler('getGuardBrief', () => ok(hostile));
    render(<GuardPanel issueKey="PROJ-1" projectKey="PROJ" />);
    await screen.findByText('High risk');
    visible(p);
    // the fallback textarea (clipboard blocked) shows the note as a value, never as markup
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockRejectedValue(new Error('blocked')) },
    });
    Object.defineProperty(document, 'execCommand', { configurable: true, value: () => false });
    await userEvent.click(screen.getByRole('button', { name: 'Copy handoff note' }));
    const area = await screen.findByRole('textbox', { name: 'Text to copy' });
    expect(area).toHaveValue(hostile.note);
    expectInert();
  });
});

// ───────────── spoofing characters, unknown enums, prototype keys ─────────────

describe('spoofing characters', () => {
  it('bidi overrides, isolates and zero-width characters never reach the DOM', async () => {
    mock().setHandler('getOverview', () => {
      const o = hostileOverview(SPOOF);
      return ok(o);
    });
    await renderProject();
    await screen.findByRole('heading', { name: 'Flow map' });
    const text = document.body.textContent;
    expect(text).toContain(SPOOF_CLEAN);
    expect(text).not.toMatch(/[\u202A-\u202E\u2066-\u2069\u200B\u2060\uFEFF]/);
    for (const el of document.body.querySelectorAll('[title], [aria-label]')) {
      expect(el.getAttribute('title') ?? '').not.toMatch(/[\u202A-\u202E\u2066-\u2069\u200B]/);
    }
  });

  it('genuine right-to-left names render untouched', async () => {
    const rtl = 'שלום עולם · مرحبا بالعالم';
    mock().setHandler('getOverview', () => ok(hostileOverview(rtl)));
    await renderProject();
    await screen.findByRole('heading', { name: 'Flow map' });
    visible(rtl);
  });
});

describe('server values the UI has never heard of do not crash it', () => {
  it('unknown run status, status category and error code in Settings and the sync banner', async () => {
    const settings = settingsFixture();
    const badStatuses = settings.statuses.map((s, i) =>
      i === 0 ? { ...s, category: 'wormhole' } : s,
    ) as unknown as SettingsDTO['statuses'];
    mock().setHandler('getRunHistory', () =>
      ok([
        {
          runId: 'r1',
          status: 'warp_speed',
          type: 'tachyon',
          at: Date.now(),
          durationMs: 5,
          coveragePct: 50,
          pointsUsed: 1,
          errorCount: 1,
        },
      ] as never),
    );
    const run = {
      ...bootstrapFixture('PROJ').run,
      status: 'failed',
      errors: [{ code: 'NOT_AN_ERROR_CODE', count: 2 }],
    };
    await renderProject({
      boot: { settings: { ...settings, statuses: badStatuses }, run: run as never },
    });
    await screen.findByRole('heading', { name: 'Flow map' });
    const user = userEvent.setup();
    await user.click(screen.getByRole('tab', { name: /Settings/ }));
    await screen.findByRole('heading', { level: 2, name: 'Settings' });
    await screen.findByRole('table', { name: /Recent runs|runs/i }).catch(() => undefined);
    expect(screen.queryByText('This section crashed')).toBeNull();
    expectInert();
  });

  it('unknown degraded tags (including Object.prototype member names) fall back to the generic copy', async () => {
    mock().setHandler('getOverview', () =>
      ok({ ...overviewFixture(), degraded: ['__proto__', 'constructor', 'toString'] }),
    );
    await renderProject();
    await screen.findByRole('heading', { name: 'Flow map' });
    expect(screen.queryByText('This section crashed')).toBeNull();
    expect(
      screen.getAllByText('Some data was unavailable when this snapshot was built.'),
    ).toHaveLength(1);
    expectInert();
  });

  it('a guard brief with an unknown tier still renders and does not crash the panel', async () => {
    const brief = { ...briefFixture('PROJ-1'), tier: 'Catastrophic' } as unknown as BriefDTO;
    mock().setHandler('getGuardBrief', () => ok(brief));
    render(<GuardPanel issueKey="PROJ-1" projectKey="PROJ" />);
    await screen.findByRole('heading', { level: 2 });
    expect(screen.queryByText('This section crashed')).toBeNull();
    expectInert();
  });

  it('a prototype-pollution key in statusOverrides is inert data and Object.prototype stays clean', async () => {
    const settings = settingsFixture({
      statusOverrides: JSON.parse(
        '{"__proto__":"release","constructor":"build","10009":"release"}',
      ),
    });
    await renderProject({ boot: { settings } });
    const user = userEvent.setup();
    await user.click(screen.getByRole('tab', { name: /Settings/ }));
    await screen.findByRole('heading', { level: 2, name: 'Settings' });
    expect(({} as Record<string, unknown>).release).toBeUndefined();
    expect(screen.queryByText('This section crashed')).toBeNull();
    expectInert();
  });
});

describe('hostile Forge context', () => {
  it.each([
    [
      'project key',
      { extension: { type: 'jira:projectPage', project: { key: '<img src=x onerror=alert(1)>' } } },
    ],
    [
      'project key with markup',
      { extension: { type: 'jira:projectPage', project: { key: 'PROJ"><script>' } } },
    ],
    [
      'issue key',
      {
        extension: {
          type: 'jira:issuePanel',
          issue: { key: 'PROJ-1<script>' },
          project: { key: 'PROJ' },
        },
      },
    ],
    [
      'javascript: key',
      { extension: { type: 'jira:projectPage', project: { key: 'javascript:alert(1)' } } },
    ],
  ])('a malformed %s selects no surface and renders only fixed copy', async (_n, context) => {
    const bridge = await import('@forge/bridge');
    vi.spyOn(bridge.view, 'getContext').mockResolvedValue({
      locale: 'en-US',
      timezone: 'UTC',
      ...context,
    } as never);
    render(<Root />);
    await screen.findByText('Open Hindsight from Jira');
    expect(document.body.textContent).not.toMatch(/<img|<script|javascript:/);
    expectInert();
  });
});

describe('flow map with hostile edge ids', () => {
  it('arrow-key navigation never builds a selector from server data (no SyntaxError) and stays inert', async () => {
    const { FlowMap } = await import('../features/flowmap/FlowMap');
    const base = overviewFixture();
    const ids = ['build>review"]<img src=x onerror=alert(1)>', 'a"b\\c', "x'y]"];
    const edges = base.edges
      .filter((e) => !e.lowVolume)
      .slice(0, ids.length)
      .map((e, i) => ({ ...e, id: ids[i] as never }));
    const errors: unknown[] = [];
    const onError = (event: ErrorEvent): void => {
      errors.push(event.error);
    };
    window.addEventListener('error', onError);
    const onOpenEdge = vi.fn();
    const { container } = render(
      <FlowMap stages={base.stages} edges={edges} onOpenEdge={onOpenEdge} />,
    );
    const first = screen.getAllByRole('button', { name: /Press Enter for details/ })[0];
    first?.focus();
    const user = userEvent.setup();
    await user.keyboard('{ArrowRight}{ArrowRight}{ArrowLeft}{End}{Home}');
    window.removeEventListener('error', onError);
    expect(errors).toEqual([]);
    expect(container.querySelectorAll('img, script')).toHaveLength(0);
    expect(document.activeElement?.getAttribute('data-edge')).toBe(ids[0]);
    await user.keyboard('{Enter}');
    expect(onOpenEdge).toHaveBeenCalledWith(ids[0]);
    expectInert();
  });
});
