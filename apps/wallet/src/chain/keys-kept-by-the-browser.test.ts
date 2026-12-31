/** A proof asks for the same large files three times, and for them all again at the next payment: each is downloaded once. */
import { createHash } from 'node:crypto';

import type * as Released from 'midnight-identity/wallet/released-versions';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { contractKeySources } from './contract-keys.js';

const AT = 'http://wallet.test/keys';
const MANIFEST = 'vault/compiler/contract-manifest.json';
const PROVER = 'vault/keys/pay.prover';
const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');
const bytes = (t: string): Uint8Array<ArrayBuffer> => new Uint8Array(Buffer.from(t));

const pins = vi.hoisted(() => ({ of: {} as Record<string, string | undefined> }));
vi.mock('midnight-identity/wallet/released-versions', async (original) => ({
  ...(await original<typeof Released>()),
  newestManifestOf: (contract: string) => pins.of[contract]
}));

/** One release of the vault's files, by path, its manifest certifying them. */
const release = (made: string): Record<string, Uint8Array<ArrayBuffer>> => {
  const file = (b: Uint8Array) => ({ type: 'file', size: b.length, hash: sha(b) });
  const prover = bytes(`${made} prover`);
  const verifier = bytes(`${made} verifier`);
  const circuit = bytes(`${made} circuit`);
  const manifest = {
    'manifest-version': '1',
    'runtime-version': 'one',
    keys: { type: 'directory', 'pay.prover': file(prover), 'pay.verifier': file(verifier) },
    zkir: { type: 'directory', 'pay.bzkir': file(circuit) }
  };
  return {
    'vault/keys/pay.prover': prover,
    'vault/keys/pay.verifier': verifier,
    'vault/zkir/pay.bzkir': circuit,
    [MANIFEST]: bytes(JSON.stringify(manifest))
  };
};

/** The browser's Cache Storage: what each cache holds by address. `fails` stands in for a browser with no room or none to ask. */
const aBrowser = () => {
  const held = new Map<string, Map<string, Uint8Array<ArrayBuffer>>>();
  const fails = { put: false, open: false, bytes: false, delete: false };
  /** What never answers. */
  const hangs = new Set<'open' | 'match' | 'put' | 'delete' | 'keys'>();
  const answers = <A>(what: 'open' | 'match' | 'put' | 'delete' | 'keys', now: () => A | Promise<A>): Promise<A> =>
    hangs.has(what)
      ? new Promise((ends) => setTimeout(ends, 500)).then(() => answers(what, now))
      : Promise.resolve().then(now);
  const opened = (name: string) => {
    if (fails.open) throw new DOMException('not allowed here', 'SecurityError');
    const files = held.get(name) ?? new Map<string, Uint8Array<ArrayBuffer>>();
    held.set(name, files);
    return {
      match: (url: string) =>
        answers('match', () =>
          !files.has(url)
            ? undefined
            : fails.bytes
              ? new Response(
                  new ReadableStream({ start: (c) => c.error(new DOMException('gone', 'NotReadableError')) })
                )
              : new Response(files.get(url))
        ),
      put: (url: string, answer: Response) =>
        answers('put', async () => {
          if (fails.put) throw new DOMException('no room', 'QuotaExceededError');
          files.set(url, new Uint8Array(await answer.arrayBuffer()));
        }),
      delete: (url: string) =>
        answers('delete', () => {
          if (fails.delete) throw new DOMException('gone', 'InvalidStateError');
          return files.delete(url);
        })
    };
  };
  vi.stubGlobal('caches', {
    open: (name: string) => answers('open', () => opened(name)),
    keys: () => answers('keys', () => [...held.keys()]),
    delete: (name: string) => answers('delete', () => held.delete(name))
  });
  return { held, fails, hangs };
};

let served: Record<string, Uint8Array<ArrayBuffer> | Response>;
let asked: string[];
const builtWith = (made: string): void => {
  served = release(made);
  pins.of = { account: 'a', vault: sha(release(made)[MANIFEST]!), registry: 'c' };
};
/** What a proof reads, by a wallet opened afresh. */
const proof = async () => {
  const { vault } = contractKeySources(AT);
  const [prover, verifier, circuit] = [
    await vault.getProverKey('pay'),
    await vault.getVerifierKey('pay'),
    await vault.getZKIR('pay')
  ];
  return [prover, verifier, circuit].map((b) => Buffer.from(b).toString());
};
const OF_THIS_BUILD = ['one prover', 'one verifier', 'one circuit'];
const onlyKept = (browser: ReturnType<typeof aBrowser>): Map<string, Uint8Array<ArrayBuffer>> => {
  expect(browser.held.size).toBe(1);
  return [...browser.held.values()][0]!;
};

beforeEach(() => {
  builtWith('one');
  asked = [];
  vi.stubGlobal('fetch', async (input: string | URL) => {
    const file = String(input).slice(AT.length + 1);
    asked.push(file);
    const found = served[file];
    if (found instanceof Response) return found.clone();
    return found === undefined ? new Response('none', { status: 404 }) : new Response(found);
  });
});
afterEach(() => vi.unstubAllGlobals());

describe('the key files a proof reads', () => {
  it('are downloaded once, for the three asks of a proof and for every later wallet', async () => {
    aBrowser();
    for (let i = 0; i < 3; i += 1) expect(await proof()).toEqual(OF_THIS_BUILD);
    /* RED WHEN: a payment downloads its keys again, hundreds of megabytes of them. */
    expect([...asked].sort()).toEqual(Object.keys(served).sort());
  });

  it.each([PROVER, MANIFEST])(
    'one changed where it is kept, %s, is never used, and is read once more',
    async (file) => {
      const browser = aBrowser();
      await proof();
      onlyKept(browser).set(`${AT}/${file}`, bytes('somebody else'));
      asked = [];
      /* RED WHEN: a kept file is believed unchecked, or one bad copy stops every payment from then on. */
      expect(await proof()).toEqual(OF_THIS_BUILD);
      expect(asked.filter((f) => f === file)).toHaveLength(1);
      asked = [];
      expect(await proof()).toEqual(OF_THIS_BUILD);
      expect(asked).toEqual([]);
    }
  );

  it('one changed that cannot be deleted either is not looked at again, and the host is asked', async () => {
    const browser = aBrowser();
    await proof();
    onlyKept(browser).set(`${AT}/${PROVER}`, bytes('somebody else'));
    browser.fails.delete = true;
    browser.fails.put = true;
    /* RED WHEN: a bad copy that cannot be deleted is read again in place of the host's, and stops the payment. */
    expect(await proof()).toEqual(OF_THIS_BUILD);
  });

  it('a wrong one from the host is refused, asked for once a try, and not kept for the next', async () => {
    aBrowser();
    const right = served[PROVER]!;
    served[PROVER] = bytes('one provex');
    await expect(proof()).rejects.toMatchObject({ name: 'ZkArtifactIntegrityError' });
    expect(asked.filter((f) => f === PROVER)).toHaveLength(1);
    served[PROVER] = right;
    /* RED WHEN: a file the host has mended since stays wrong here. */
    expect(await proof()).toEqual(OF_THIS_BUILD);
  });

  it('a page in place of one, or one that is not there, is not kept', async () => {
    const browser = aBrowser();
    const right = served[PROVER]!;
    for (const instead of [
      new Response('<!doctype html>', { headers: { 'content-type': 'text/html' } }),
      new Response('gone', { status: 503 })
    ]) {
      served[PROVER] = instead;
      await expect(proof()).rejects.toThrow();
      expect(onlyKept(browser).has(`${AT}/${PROVER}`)).toBe(false);
    }
    served[PROVER] = right;
    expect(await proof()).toEqual(OF_THIS_BUILD);
  });

  it('are proved with all the same where the browser has no room, forbids it or has no such store', async () => {
    const { fails } = aBrowser();
    fails.put = true;
    /* RED WHEN: a full disk stops a payment. */
    expect(await proof()).toEqual(OF_THIS_BUILD);
    fails.open = true;
    expect(await proof()).toEqual(OF_THIS_BUILD);
    vi.stubGlobal('caches', undefined);
    expect(await proof()).toEqual(OF_THIS_BUILD);
  });

  it('whose kept bytes can no longer be read are asked of the host, at every payment', async () => {
    const { fails } = aBrowser();
    await proof();
    fails.bytes = true;
    asked = [];
    /* RED WHEN: a damaged store stops every payment from this browser until its site data, and the wallet with it, is cleared. */
    expect(await proof()).toEqual(OF_THIS_BUILD);
    expect(asked).toContain(PROVER);
    expect(await proof()).toEqual(OF_THIS_BUILD);
  });

  describe('where the store does not answer', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });
    const within = async (ms: number): Promise<string[] | 'still waiting'> => {
      let answer: string[] | 'still waiting' = 'still waiting';
      const made = proof().then((files) => (answer = files));
      made.catch(() => undefined);
      await vi.advanceTimersByTimeAsync(ms);
      return answer;
    };

    it.each(['open', 'match'] as const)('%s: the host is asked after one wait of five seconds', async (what) => {
      const { hangs } = aBrowser();
      await proof();
      hangs.add(what);
      expect(await within(4_900)).toBe('still waiting');
      /* RED WHEN: a payment waits for ever on a browser's store, or five seconds again for each file. */
      expect(await within(5_100)).toEqual(OF_THIS_BUILD);
    });

    it.each(['put', 'keys'] as const)('%s: the payment is not held up at all', async (what) => {
      const { hangs } = aBrowser();
      hangs.add(what);
      /* RED WHEN: a proof waits for its keys to be written down. */
      expect(await within(0)).toEqual(OF_THIS_BUILD);
    });

    it('put, for longer than a read is waited for: nothing is downloaded again, and what is kept goes on being used', async () => {
      const browser = aBrowser();
      const { vault } = contractKeySources(AT);
      const read = async () => Buffer.from(await vault.getProverKey('pay')).toString();
      browser.hangs.add('put');
      setTimeout(() => browser.hangs.delete('put'), 8_000);
      await read();
      for (const ms of [0, 6_000, 4_000]) {
        const again = read();
        await vi.advanceTimersByTimeAsync(ms);
        /* RED WHEN: a slow disk makes the wallet download a key of 90 MB at each of the three asks of a proof. */
        expect(await again).toBe('one prover');
      }
      expect(asked.filter((f) => f === PROVER)).toHaveLength(1);
      await vault.getZKIR('pay');
      await vi.advanceTimersByTimeAsync(0);
      asked = [];
      /* RED WHEN: after one slow write the browser's own copies are asked for no more. */
      expect(await within(0)).toEqual(OF_THIS_BUILD);
      expect(asked).not.toContain('vault/zkir/pay.bzkir');
      expect(asked).not.toContain(PROVER);
    });

    it('put: a wrong file refused before it was written down is not left behind', async () => {
      const browser = aBrowser();
      served[PROVER] = bytes('somebody else');
      browser.hangs.add('put');
      setTimeout(() => browser.hangs.delete('put'), 8_000);
      const { vault } = contractKeySources(AT);
      await expect(vault.getProverKey('pay')).rejects.toThrow();
      await vi.advanceTimersByTimeAsync(10_000);
      /* RED WHEN: a write that ends late puts a refused file back for the next wallet to stumble on. */
      expect(onlyKept(browser).has(`${AT}/${PROVER}`)).toBe(false);
    });

    it('put, that never ends: every other file kept is still read from the browser', async () => {
      const browser = aBrowser();
      await proof();
      onlyKept(browser).delete(`${AT}/${PROVER}`);
      browser.hangs.add('put');
      const { vault } = contractKeySources(AT);
      await vault.getProverKey('pay');
      await vi.advanceTimersByTimeAsync(60_000);
      asked = [];
      await vault.getVerifierKey('pay');
      /* RED WHEN: one write that never ends turns the browser's copies off for as long as the wallet is open. */
      expect(asked).toEqual([]);
    });

    it('delete, of an older release: the payment is not held up, and what is kept goes on being used', async () => {
      const browser = aBrowser();
      await proof();
      builtWith('two');
      browser.hangs.add('delete');
      /* RED WHEN: clearing the last release away holds up the first payment after a new one. */
      expect(await within(0)).toEqual(['two prover', 'two verifier', 'two circuit']);
    });

    it('delete: a kept file that was refused is not used again, and the host is asked', async () => {
      const browser = aBrowser();
      await proof();
      onlyKept(browser).set(`${AT}/${PROVER}`, bytes('somebody else'));
      browser.hangs.add('delete');
      /* RED WHEN: a bad copy that is slow to delete holds the payment up. */
      expect(await within(0)).toEqual(OF_THIS_BUILD);
    });
  });

  it('of an older release are dropped, and no other contract loses its own', async () => {
    const browser = aBrowser();
    await proof();
    const [older] = browser.held.keys();
    const theAccounts = 'proving-keys/account/a';
    browser.held.set(theAccounts, new Map());
    builtWith('two');
    expect(await proof()).toEqual(['two prover', 'two verifier', 'two circuit']);
    /* RED WHEN: each release leaves its files in the browser for good. */
    expect([...browser.held.keys()].sort()).toEqual([theAccounts, `proving-keys/vault/${pins.of['vault']}`].sort());
    expect(browser.held.has(older!)).toBe(false);
  });
});
