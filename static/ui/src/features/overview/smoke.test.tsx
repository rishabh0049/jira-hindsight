import { screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { expectNoA11yViolationsInBothModes } from '../../../tests/a11y';
import { renderProject } from './testkit';

it('renders the project page with the flow map and has no axe violations (light and dark)', async () => {
  const { container } = await renderProject();
  expect(await screen.findByRole('heading', { name: 'Flow map' })).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'Hotspots' })).toBeInTheDocument();
  await expectNoA11yViolationsInBothModes(container);
});
