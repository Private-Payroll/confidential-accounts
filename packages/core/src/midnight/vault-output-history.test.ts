/* The coins a vault's history names, against transactions served here by hand. */
import { describe, expect, it } from 'vitest';

import type { NoteEvents, ServedEvent, VaultTransactions } from './note-index.js';
import { vaultOutputHistoryFrom } from './vault-output-history.js';

const VAULT = 'ab'.repeat(32);

describe('every coin the chain has ever created for a vault', () => {
  const out = (hash: string, commitment: string | undefined, contract: string | undefined): ServedEvent => ({
    transactionHash: hash,
    details: {
      tag: 'zswapOutput',
      ...(commitment === undefined ? {} : { commitment }),
      ...(contract === undefined ? {} : { contract })
    }
  });
  const chain = (byTx: Record<string, ServedEvent[]>, list: string[] = Object.keys(byTx)) => {
    const read: string[] = [];
    const transactions: VaultTransactions = { of: async () => list };
    const events: NoteEvents = {
      eventsOf: async (tx) => {
        const hash = 'hash' in tx ? tx.hash : '';
        read.push(hash);
        const e = byTx[hash];
        if (!e) throw new Error(`no transaction ${hash}`);
        return e;
      }
    };
    return { transactions, events, read };
  };

  it('is every output this vault owns across every listed transaction, spent or not, and nothing another contract owns', async () => {
    const c = chain({
      t1: [
        out('t1', '0x' + '01'.repeat(32), VAULT.toUpperCase()),
        { transactionHash: 't1', details: { tag: 'zswapInput' } }
      ],
      t2: [
        out('t2', '02'.repeat(32), VAULT),
        out('t2', '03'.repeat(32), 'cd'.repeat(32)),
        out('t2', '04'.repeat(32), undefined)
      ]
    });
    const made = await vaultOutputHistoryFrom(c).everCreated(VAULT);
    expect(
      [...made].sort(),
      "RED WHEN: an output of this vault is missed, or another contract's or nobody's is counted as this vault's"
    ).toEqual(['01'.repeat(32), '02'.repeat(32)]);
    expect(c.read, 'RED WHEN: a listed transaction is not read').toEqual(['t1', 't2']);
  });

  it('THROWS rather than answering short: an unreadable transaction, an unlistable vault, an output with no commitment', async () => {
    await expect(
      vaultOutputHistoryFrom(chain({ t1: [] }, ['t1', 't2'])).everCreated(VAULT),
      'RED WHEN: a transaction that cannot be read is skipped, so a coin it made is attempted again'
    ).rejects.toThrow(/no transaction t2/);
    const unlistable = {
      transactions: {
        of: async () => {
          throw new Error('the list stopped short');
        }
      },
      events: chain({}).events
    };
    await expect(
      vaultOutputHistoryFrom(unlistable).everCreated(VAULT),
      'RED WHEN: a list that cannot be read answers empty'
    ).rejects.toThrow(/stopped short/);
    await expect(
      vaultOutputHistoryFrom(chain({ t1: [out('t1', undefined, VAULT)] })).everCreated(VAULT),
      'RED WHEN: an output of this vault with no commitment is passed over'
    ).rejects.toThrow(/has a hole in it/);
  });
});
