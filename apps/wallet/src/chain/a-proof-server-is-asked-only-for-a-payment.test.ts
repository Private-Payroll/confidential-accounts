/** What a proof server is asked before it is trusted with a payment, and which keys it can ever be sent. */
import { createServer, type RequestListener, type Server } from 'node:http';

import { parseContractKeyLocation } from '@midnightntwrk/compact-js/effect/ContractKeyLocation';
import {
  createProverKey,
  createVerifierKey,
  createZKIR,
  type ZKConfig,
  ZKConfigRegistry
} from '@midnightntwrk/midnight-js-types';
import { portOf } from 'vaults-core/testing/port-of.js';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { keysOfPayments, proofServerAnswers } from './proof-server.js';

let server: Server | null = null;
afterEach(async () => {
  vi.restoreAllMocks();
  server?.closeAllConnections();
  await new Promise<void>((done) => (server === null ? done() : server.close(() => done())));
  server = null;
});
const serving = async (answers: RequestListener): Promise<string> => {
  const made = createServer(answers);
  server = made;
  await new Promise<void>((done) => made.listen(0, '127.0.0.1', () => done()));
  return `http://127.0.0.1:${portOf(made)}`;
};
const asked = (at: string, signal = new AbortController().signal) => proofServerAnswers(at, signal);

/** What a proof server of ledger `major` says of itself. */
const versionOf = (major: number): string => `${major}.0.2`;

describe('WHETHER WHAT ANSWERS AT AN ADDRESS IS A PROOF SERVER OF THIS LEDGER', () => {
  it.each([
    [versionOf(9), null],
    [`${versionOf(9)}-rc.3\n`, null],
    [versionOf(8), 'it proves for ledger 8'],
    [versionOf(10), 'it proves for ledger 10'],
    ['<!doctype html><title>Welcome</title>', 'what answers there is not a proof server'],
    [JSON.stringify({ version: versionOf(9) }), 'what answers there is not a proof server'],
    ['', 'what answers there is not a proof server']
  ])('one that says %j is told apart', async (says, silent) => {
    const paths: (string | undefined)[] = [];
    const at = await serving((req, res) => {
      paths.push(req.url);
      res.end(says);
    });
    /* RED WHEN: an ordinary web page, or a server of another ledger, is taken for one that proves a payment. */
    expect(await asked(at)).toBe(silent);
    expect(paths).toEqual(['/version']);
  });

  it('it is asked under the path its address names, as Midnight.js asks for a proof', async () => {
    const paths: (string | undefined)[] = [];
    const at = await serving((req, res) => {
      paths.push(req.url);
      res.end(versionOf(9));
    });
    for (const path of ['', '/', '/base', '/base/', '/a/b']) await asked(`${at}${path}`);
    /* RED WHEN: a server behind a path is asked its version somewhere else than where the payment is then sent. */
    expect(paths).toEqual(['/version', '/version', '/base/version', '/base/version', '/a/b/version']);
  });

  it('one that fails, sends elsewhere or is not there does not answer', async () => {
    const down = await serving((_req, res) => res.writeHead(502).end(versionOf(9)));
    expect(await asked(down)).toBe('it answered 502');
    server?.close();
    /* RED WHEN: a redirect is followed, so a payment goes to an address nobody chose. */
    const elsewhere = await serving((req, res) =>
      req.url === '/version' ? res.writeHead(302, { location: '/other' }).end() : res.end(versionOf(9))
    );
    expect(await asked(elsewhere)).not.toBeNull();
    expect(await asked('http://127.0.0.1:1')).not.toBeNull();
  });

  it('one that says nothing is given ten seconds, and Stop ends the wait at once', async () => {
    const at = await serving(() => undefined);
    const limits: number[] = [];
    const real = AbortSignal.timeout.bind(AbortSignal);
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      limits.push(ms);
      return real(ms / 100);
    });
    /* RED WHEN: a server that never answers holds a payment for longer than ten seconds. */
    expect(await asked(at)).not.toBeNull();
    expect(limits).toEqual([10_000]);
    vi.restoreAllMocks();
    const stop = new AbortController();
    const waiting = asked(at, stop.signal);
    stop.abort(new Error('stopped'));
    /* RED WHEN: Stop is read as a server that does not answer, so the person is then asked about it. */
    await expect(waiting).rejects.toThrow('stopped');
  });
});

describe('WHICH KEYS A PROOF SERVER CAN BE SENT', () => {
  const bytes = new Uint8Array([1]);
  const VK = 'ab'.repeat(32);
  const at = (circuit: string) => `contract:${'c1'.repeat(32)}/${circuit}?vk=${VK}`;
  /** The wallet's own files, which hold every circuit asked of them, or none. */
  class OwnFiles extends ZKConfigRegistry {
    readonly read: string[] = [];
    constructor(private readonly holdsAny: boolean) {
      super([]);
    }
    override async resolveKeyLocation(location: string): Promise<ZKConfig<string> | undefined> {
      this.read.push(location);
      const circuitId = parseContractKeyLocation(location)?.circuitId;
      return !this.holdsAny || circuitId === undefined
        ? undefined
        : {
            circuitId,
            proverKey: createProverKey(bytes),
            verifierKey: createVerifierKey(bytes),
            zkir: createZKIR(bytes)
          };
    }
  }
  const reading = (holdsAny = true) => {
    const own = new OwnFiles(holdsAny);
    return { keys: keysOfPayments(own), read: own.read };
  };

  it('none that the wallet itself does not hold', async () => {
    const { keys } = reading(false);
    /* RED WHEN: a payment whose key this wallet lacks goes to the server without one. */
    await expect(keys.resolveKeyLocation(at('payout'))).rejects.toThrow(/is no part of a payment/u);
  });

  it("those of the circuits that pay and of the account's steps they call, from the wallet's own files", async () => {
    const { keys, read } = reading();
    for (const circuit of ['payout', 'payoutUnshielded', 'recordPaymentFromVault'])
      expect((await keys.resolveKeyLocation(at(circuit)))?.circuitId).toBe(circuit);
    expect(read).toEqual(['payout', 'payoutUnshielded', 'recordPaymentFromVault'].map(at));
    /* A coin's own proofs carry no key: the server holds the network's. */
    for (const coin of ['midnight/zswap/spend', 'midnight/zswap/output'])
      expect(await keys.resolveKeyLocation(coin)).toBeUndefined();
  });

  it.each([
    ...['mergeNotes', 'setNonceSecret', 'clearRun', 'propose', 'approve', 'anchor', 'put'].map(at),
    'midnight/dust/spend',
    'midnight/zswap/sign',
    'payout',
    ''
  ])('never one for %s', async (location) => {
    const { keys, read } = reading();
    /* RED WHEN: a circuit that takes a signer's own secret, or a fee's proof, can be made at a server. */
    await expect(keys.resolveKeyLocation(location)).rejects.toThrow(/is no part of a payment/u);
    expect(read).toEqual([]);
  });
});
