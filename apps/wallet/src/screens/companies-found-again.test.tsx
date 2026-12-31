// @vitest-environment jsdom
/** What a wallet that came back says of its companies when not everything could be checked. */
import { identityFromSecret, newSecret } from 'midnight-identity';
import { afterEach, expect, it } from 'vitest';

import { cleanup, render, screen } from '../testing/render.js';
import { CompaniesFoundAgain } from './companies-found-again.js';

afterEach(cleanup);

it('says that a company may be missing where not everything was checked, and never that there is none', async () => {
  const passedOver = [{ registry: 'aa'.repeat(32), why: 'unread' as const }];
  const find = async () => ({ of: 'read' as const, companies: [], clashes: [], passedOver });
  render(<CompaniesFoundAgain identity={identityFromSecret(newSecret())} find={find} />);
  expect(await screen.findByText(/one of your companies may be missing here/u)).toBeTruthy();
  /* RED WHEN: what was not read is told as nothing found, or in words about how the network keeps its lists. */
  expect(document.body.textContent).not.toMatch(/name no company|[Rr]egistr/u);
});
