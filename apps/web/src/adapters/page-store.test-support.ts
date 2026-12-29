/** Gives each test of the page a store in a browser with nothing in it, as the page's own start would. */
import { vi } from 'vitest';

vi.mock(
  'vaults-web-shared/the-wallets-store.js',
  () => import('vaults-web-shared/testing/a-browser-for-each-wallet.js')
);
