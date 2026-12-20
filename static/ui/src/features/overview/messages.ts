/** Overview / Handoffs tabs, header chip, sync status and the FR-18 state copy. Every key is `overview.*`. */
export const overviewMessages = {
  'overview.loading.what': 'handoff data',
  'overview.refreshFailed': 'Couldn’t refresh the data. Showing what was loaded last.',

  // ── KPI strip ──
  'overview.kpi.region': 'Key numbers',
  'overview.kpi.overall': 'Overall loss rate',
  'overview.kpi.overallHint': '95% confidence interval {range}',
  'overview.kpi.overallNone': 'Not enough closed handoffs yet',
  'overview.kpi.leakiest': 'Leakiest handoff',
  'overview.kpi.leakiestNone': 'No handoff has enough data to rank yet',
  'overview.kpi.leakiestHint': 'Highest volume × mean loss score',
  'overview.kpi.handoffs': 'Handoffs analysed',
  'overview.kpi.handoffsHint': 'Closed handoffs in the lookback window',
  'overview.kpi.coverage': 'Coverage',
  'overview.kpi.coverageHint': '{analyzed} of {eligible} work items analysed',
  'overview.kpi.pending': 'Pending',
  'overview.kpi.pendingHint': 'Still inside their observation window; not counted in any rate',

  // ── hotspots ──
  'overview.hotspots.title': 'Hotspots',
  'overview.hotspots.intro':
    'Ranked by volume × mean loss score. Handoffs with very low volume are not ranked.',
  'overview.hotspots.empty': 'No handoff has enough volume to rank yet.',
  'overview.hotspots.rank': 'Rank {rank}',
  'overview.hotspots.score': 'Mean loss score {score}',
  'overview.hotspots.volume': '{volume} per week',
  'overview.hotspots.open': 'Open details for {edge}',

  // ── handoffs tab ──
  'overview.handoffs.title': 'All handoffs',
  'overview.handoffs.caption': 'Handoffs between stages with loss rate, volume and rank',
  'overview.handoffs.intro':
    'Every stage-to-stage handoff in the snapshot. Select a handoff to see the signals and checklist behind its number.',

  // ── states (FR-18) ──
  'overview.empty.title': 'No handoffs found yet',
  'overview.empty.body':
    'No stage-to-stage handoffs were found in the lookback window. Check the issue types, status mapping and lookback in Settings, or explore sample data.',
  'overview.empty.action': 'Open Settings',
  'overview.enable.action': 'Enable project',
  'overview.enable.failed': 'Could not enable the project.',
  'overview.enable.done': 'Project enabled.',
  'overview.syncNow.starting': 'Starting sync…',
  'overview.banner.stale.action': 'Sync now',
  'overview.banner.settingsChanged.title': 'Settings changed — resync',
  'overview.banner.settingsChanged.body':
    'This snapshot was computed with different settings than the ones saved now. Sync again to apply them.',
  'overview.banner.coverage.title': 'Partial coverage: {pct}',
  'overview.banner.coverage.body':
    '{analyzed} of {eligible} eligible work items were analysed, so some numbers may be incomplete. The Operations panel shows why.',
  'overview.banner.coverage.action': 'Open Operations',
  'overview.degraded.capped':
    'The project has more work items than Hindsight analyses, so only the most recent were included.',
  'overview.degraded.clarify':
    'Comments could not be read for some work items, so “clarification asked” may be undercounted.',
  'overview.degraded.comments': 'Comments could not be read for some work items.',
  'overview.degraded.rate_limited':
    'Jira rate limits interrupted the last sync, so some work items are not included yet.',
  'overview.degraded.other': 'Some data was unavailable when this snapshot was built.',
  'overview.unmapped.title.one': '{count} status isn’t mapped to a stage',
  'overview.unmapped.title.other': '{count} statuses aren’t mapped to a stage',
  'overview.unmapped.body':
    'They are placed by Jira status category instead. Map them in Settings for exact results.',
  'overview.unmapped.item': '{name}',
  'overview.unmapped.itemCount': '{name} ({count} work items)',
  'overview.unmapped.action': 'Open Settings',

  // ── header chip ──
  'overview.chip.settingsChanged': 'Settings changed — resync',

  // ── sync status ──
  'overview.sync.region': 'Sync status',
  'overview.sync.progressLabel': 'Sync progress',
  'overview.sync.running': 'Sync in progress: {status}.',
  'overview.sync.batches': '{done} of {total} batches',
  'overview.sync.points': '{used} of {budget} Jira points used',
  'overview.sync.finished': 'Sync finished.',
  'overview.sync.finishedWithErrors': 'Sync finished with errors.',
  'overview.sync.failedAnnounce': 'Sync failed.',
  'overview.sync.errorsTitle.completed_with_errors': 'The last sync finished with errors',
  'overview.sync.errorsTitle.failed': 'The last sync failed',
  'overview.sync.errorLine': '{count} × {message}',
  'overview.sync.errorUnknown': 'an unrecognised error',
  'overview.sync.pollFailed': 'Couldn’t read the sync status. Retrying.',
  'overview.run.status.queued': 'queued',
  'overview.run.status.discovering': 'finding work items',
  'overview.run.status.processing': 'analysing work items',
  'overview.run.status.paused_rate_limit': 'paused by Jira rate limits',
  'overview.run.status.finalizing': 'publishing results',
  'overview.run.status.completed': 'completed',
  'overview.run.status.completed_with_errors': 'completed with errors',
  'overview.run.status.failed': 'failed',
} as const;
