// @vitest-environment node
/** The home screen's ask about its payments, which outlives the worker that answers it. */
import { identityFromSecret, newSecret } from 'midnight-identity/keys/derivation';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { followedByTheWorker } from './sends-followed-here.js';
import type { WalletAsks } from './wallet-asks.js';
import type { Asker } from './wallet-worker-client.js';

const worker = vi.hoisted(() => ({ ask: vi.fn() }));
vi.mock('./the-wallets-worker.js', () => ({ theWalletsWorker: () => worker }));

const SENDS = [{ identifiers: ['aa'], kind: 'unshielded' as const, ttlAt: 1, isEnded: false }];
interface Under {
  readonly tell: (news: WalletAsks['sends-followed']['news']) => void;
  readonly fail: (why: Error) => void;
  readonly letGo: ReturnType<typeof vi.fn<() => void>>;
}
let under: Under[];
beforeEach(() => {
  under = [];
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  worker.ask.mockImplementation((_name: string, _what: unknown, { news }: Asker<'sends-followed'>) => {
    const letGo = vi.fn<() => void>();
    const answer = new Promise<null>((_, reject) => {
      under.push({ tell: (one) => news?.(one), fail: reject, letGo });
    });
    return { answer, letGo };
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  worker.ask.mockReset();
});

const identity = identityFromSecret(newSecret());

it('asks again of the next worker when the one that answered has died, until it is let go of', async () => {
  const heard = vi.fn();
  const end = followedByTheWorker(identity, 10).follow(3, SENDS, heard);
  expect(worker.ask).toHaveBeenCalledWith('sends-followed', { account: 3, sends: SENDS }, expect.anything());
  under[0]?.fail(new Error('out of memory'));
  /* RED WHEN: a worker that ran out of memory leaves a payment unasked about until the page is loaded again. */
  await vi.waitFor(() => expect(under).toHaveLength(2));
  under[1]?.tell({ key: 'aa', outcome: { name: 'sent', at: 1 } });
  expect(heard).toHaveBeenCalledWith('aa', { name: 'sent', at: 1 });
  end();
  expect(under[1]?.letGo).toHaveBeenCalledOnce();
  under[1]?.fail(new Error('this wallet was closed'));
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(under).toHaveLength(2);
});

it('asks again where no worker could be asked at all', async () => {
  worker.ask.mockImplementationOnce(() => {
    throw new Error('this wallet was closed');
  });
  const end = followedByTheWorker(identity, 10).follow(3, SENDS, () => undefined);
  await vi.waitFor(() => expect(under).toHaveLength(1));
  end();
});
