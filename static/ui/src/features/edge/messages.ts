/** Edge drawer. Every key is `edge.*`. */
export const edgeMessages = {
  'edge.loading.what': 'handoff details',
  'edge.summary': '{value} lost context',
  'edge.summary.counts': '{k} of {n} handoffs lost context · mean loss score {score}',

  'edge.signals.title': 'Signals',
  'edge.signals.intro':
    'What happened after the handoffs that lost context. One handoff can show several signals, so the bar is scaled to each signal’s share of all signals seen.',
  'edge.signals.item': '{label}: {value}',
  'edge.signals.empty': 'No signals were recorded for this handoff.',

  'edge.learned.title': 'What tends to be missing',
  'edge.learned.intro':
    'Learned from this project’s own history. These are associations, not proof of cause.',
  'edge.learned.missing': 'When missing',
  'edge.learned.present': 'When present',
  'edge.learned.empty': 'No checklist item stood out for this handoff.',
  'edge.baseline.label': 'Baseline checklist — not learned yet',
  'edge.baseline.body':
    'There is not enough history on this handoff to learn a checklist, so these generic items are shown instead.',
  'edge.compliant': '{overall} lost context overall vs {complete} when the checklist was complete',

  'edge.trend.title': 'Recent trend',
  'edge.trend.line': 'Recent period: {recent}. Period before: {prior}.',
  'edge.trend.down': 'Down {pts} points.',
  'edge.trend.up': 'Up {pts} points.',
  'edge.trend.flat': 'No change.',

  'edge.examples.title': 'Example work items',
  'edge.examples.intro': 'Only work items you have permission to view are listed.',
  'edge.examples.sample': 'Sample data: the example work items are not real, so none are loaded.',
  'edge.examples.none': 'There are no example work items you can view.',
  'edge.examples.failed': 'Couldn’t load the example work items.',
  'edge.examples.status': 'Status: {status}',
  'edge.examples.copy': 'Copy key',
  'edge.examples.copyLabel': 'Copy key {key}',
  'edge.examples.loading': 'example work items',

  'edge.rovo.title': 'Ask Hindsight in Rovo',
  'edge.rovo.body':
    'If Rovo is enabled on this site, copy this prompt into Rovo chat to get coaching for this handoff.',
  'edge.rovo.prompt':
    'Why do {edge} handoffs lose context in {project}, and what should we add to the handoff?',
  'edge.rovo.copy': 'Copy Rovo prompt',
} as const;
