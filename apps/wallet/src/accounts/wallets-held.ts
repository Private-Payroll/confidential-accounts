/** Which wallets this browser holds, and which of them this window is looking at. */
import { type ListedWallet, OF_THE_BROWSER, WalletKinds, type WalletStore } from 'midnight-identity/store';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';

/** The wallets of this browser. A wallet's id is the fingerprint of its secret. */
export const heldWallets = (): readonly ListedWallet[] => walletStore().wallets();

/** The answer of `openWalletId` where this browser holds no wallet. */
const NO_WALLET = '';

/** The wallet each page's window looks at: another window may open another wallet meanwhile, and this one stays. */
const looking = new WeakMap<WalletStore, string>();

/** The wallet this window looks at, open or locked. One that is gone stays named here, never another in its place. */
export const openWalletId = (): string => looking.get(walletStore()) ?? lookOn();

/** Looks on: at the same wallet while it is held here, otherwise at the one opened last. Asked where no root is held. */
export function lookOn(): string {
  const store = walletStore();
  const held = store.wallets();
  const here = (id: unknown): id is string => held.some((wallet) => wallet.id === id);
  const chosen = looking.get(store);
  if (here(chosen)) return chosen;
  looking.delete(store);
  const last = store.of(OF_THE_BROWSER).drawn(WalletKinds.openLast)?.[0];
  const id = last?.whole === true && here(last.value) ? last.value : held[0]?.id;
  if (id === undefined) return NO_WALLET;
  looking.set(store, id);
  return id;
}

/** Turns this window to a wallet, and remembers it for the next start if that can be saved. */
export function openWallet(id: string): void {
  const store = walletStore();
  looking.set(store, id);
  const row = { kind: WalletKinds.openLast };
  const last = store.of(OF_THE_BROWSER).drawn(row.kind)?.[0];
  if (last?.whole === true && last.value === id) return;
  store
    .of(OF_THE_BROWSER)
    .change([row], () => ({ put: [{ ...row, value: id }], answer: undefined }), { onlyIfThereIsRoom: true })
    .catch((cause: unknown) => {
      console.warn('Which wallet was open last was not saved.', cause);
    });
}

/** When a wallet began in this browser, or came to it from another device. */
export interface Beginning {
  readonly at: number;
}

/** When this wallet was made here, or came here paired, or null when it did not. One brought back by its pieces did neither. */
export function beganAs(walletId: string, arrived: 'made' | 'paired'): Beginning | null {
  const wallet = walletStore()
    .wallets()
    .find(({ id }) => id === walletId);
  return wallet?.arrived === arrived && wallet.addedAt !== null ? { at: wallet.addedAt } : null;
}
