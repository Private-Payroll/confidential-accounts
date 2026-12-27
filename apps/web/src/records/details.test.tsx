// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';

import { Details } from './details.js';

afterEach(cleanup);

it('wraps a long value in full beside its label, and never cuts it short', () => {
  const { container } = render(<Details rows={[['Title', 'https://intranet.northwind.example/people/operations']]} />);
  const [, value] = container.querySelectorAll('[data-slot=item-content]');
  /* RED WHEN: a long value keeps its full width and runs off the panel, or is cut to one line. */
  expect(value!.className).toContain('[&+[data-slot=item-content]]:min-w-0');
  expect(value!.className).toContain('[&+[data-slot=item-content]]:flex-initial');
  expect(value!.querySelector('[data-slot=item-title]')!.className).toMatch(/line-clamp-none.*wrap-anywhere/u);
  expect(container.querySelector('[data-slot=item]')!.className).toContain('flex-nowrap');
});
