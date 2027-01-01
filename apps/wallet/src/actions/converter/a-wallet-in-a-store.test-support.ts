/** One wallet in a browser of its own, open in as many tabs as a test asks for. */
import { newSecret, type Secret } from 'midnight-identity/keys/derivation';
import { type RecordsOfOne, walletIdOf, type WalletStore } from 'midnight-identity/store';
import { type TestBrowser, testBrowser, testPasskey } from 'midnight-identity/store/browser-store.test-support';

export interface WalletInAStore {
  readonly secret: Secret;
  readonly id: string;
  readonly browser: TestBrowser;
  /** The wallet's records as another tab has them, and the store of that tab. */
  readonly tab: () => Promise<{ readonly records: RecordsOfOne; readonly store: WalletStore }>;
}

export async function aWalletInAStore(): Promise<WalletInAStore> {
  const browser = testBrowser();
  const secret = newSecret();
  const first = browser.tab();
  const passkeys = [testPasskey('cred-1')];
  const id = await first.landWallet({ root: secret, arrived: 'made', passkeys, records: [], seen: [] });
  return {
    secret,
    id: walletIdOf(secret),
    browser,
    tab: async () => {
      const store = browser.tab();
      await store.ready();
      await store.openRoot(id);
      return { records: store.of(id), store };
    }
  };
}
