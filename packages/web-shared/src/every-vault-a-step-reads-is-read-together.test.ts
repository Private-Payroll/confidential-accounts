/** Every vault a step reads, read together on this device in as few indexer requests as it allows. */
import { ApolloClient, ApolloLink, InMemoryCache } from '@apollo/client/core';
import * as L from '@midnightntwrk/ledger-v9';
import { Observable } from 'rxjs';
import { describe, expect, it } from 'vitest';

import { contractStateAt } from '../../../src/midnight/contract-state-at.js';
import { HISTORIES_AT_ONCE } from '../../../src/midnight/indexer-queries.js';
import { NoteIndexUnaskable, NoteIndexUnreadable, type ServedEvent } from '../../../src/midnight/note-index.js';
import {
  contractStatesAt,
  readVaultOnChain,
  readVaultsOnChain,
  STATES_AT_ONCE,
  type VaultChainSource
} from './vault-on-chain-here.js';
import {
  ACCOUNT,
  aClient,
  anIndexer,
  aVault,
  d,
  INDEXER,
  NOTE,
  onChain,
  VAULT
} from './vault-on-chain-here.test-support.js';
import { everyVaultAnswered } from './vault-worker-client.js';

/** The variables of a request the indexer was sent, each as its text. */
const variablesOf = (body: string): Record<string, string> => {
  const parsed: unknown = JSON.parse(body);
  if (typeof parsed !== 'object' || parsed === null || !('variables' in parsed))
    throw new Error('no variables were sent');
  const { variables } = parsed;
  if (typeof variables !== 'object' || variables === null) throw new Error('the variables sent are not an object');
  return Object.fromEntries(Object.entries(variables).map(([k, v]) => [k, String(v)]));
};

describe('EVERY VAULT A STEP READS, READ TOGETHER ON THIS DEVICE', () => {
  const OTHER = 'ad'.repeat(32);
  const NONE = 'ae'.repeat(32);
  /* The indexer standing in, answering many states at once: each request named in `asked`, and no state read alone. */
  const together = (states: Record<string, { serialize(): Uint8Array } | null>, asked: string[]): VaultChainSource => ({
    ...anIndexer(null, asked),
    contractState: async (address) => {
      asked.push(`state of ${address.slice(0, 4)} alone`);
      return states[address] ?? null;
    },
    contractStates: async (addresses) => {
      asked.push(`states of ${addresses.map((a) => a.slice(0, 4)).join(' ')}`);
      return addresses.map((a) => states[a] ?? null);
    }
  });
  const states = {
    [VAULT]: aVault({ notes: [NOTE], started: true }),
    [OTHER]: aVault({ notes: [], started: false }),
    [ACCOUNT]: aVault({ notes: [], started: false })
  };

  it('THE STATES OF EVERY VAULT AND OF THE ACCOUNT GO IN ONE REQUEST, AND EACH VAULT IS ANSWERED AS A READ OF IT ALONE ANSWERS IT', async () => {
    const asked: string[] = [];
    const reads = await aClient(() => together(states, asked), []).vaultsOnChain({
      vaults: [VAULT, OTHER, NONE],
      account: ACCOUNT,
      indexer: INDEXER
    });
    /* RED WHEN: each vault's state, or the account's, is read in a request of its own. */
    expect(asked.filter((a) => a.startsWith('state'))).toEqual([
      `states of ${VAULT.slice(0, 4)} ${OTHER.slice(0, 4)} ${NONE.slice(0, 4)} ${ACCOUNT.slice(0, 4)}`
    ]);
    const alone = (vault: string) => readVaultOnChain(d, together(states, []), vault, ACCOUNT);
    /* RED WHEN: a vault read together is answered otherwise than a read of it alone, or one the indexer holds no state for is read as a vault. */
    expect(reads).toEqual([await alone(VAULT), await alone(OTHER), { onChain: false }]);
    expect(reads[0]).toMatchObject({ notes: [NOTE], started: true });
  });

  it("A STATE READ TOGETHER IS THE STATE THE SDK'S OWN READ OF IT ALONE GIVES, FROM THE SAME ANSWER OF THE INDEXER", async () => {
    const hexOf = (u: Uint8Array) => Array.from(u, (b) => b.toString(16).padStart(2, '0')).join('');
    const state = hexOf(states[VAULT]!.serialize());
    const block = {
      protocolVersion: 2_000_000,
      ledgerParameters: hexOf(L.LedgerParameters.initialParameters().serialize())
    };
    /* The SDK's provider on a real Apollo client, its link answering the one query for a state alone as the indexer does. */
    const { IndexerPublicDataProvider } = await import('@midnightntwrk/midnight-js-indexer-public-data-provider');
    const link = new ApolloLink(
      () =>
        new Observable((served) => {
          served.next({ data: { block, contract: { state } } });
          served.complete();
        })
    );
    const client = new ApolloClient({ cache: new InMemoryCache(), link });
    const handle = { client, connectionCount: () => 1, dispose: async () => undefined };
    const alone = await contractStateAt(new IndexerPublicDataProvider(handle, 1_000), VAULT);
    const answering: typeof fetch = async () =>
      new Response(JSON.stringify({ data: { block, c0: { state } } }), { status: 200 });
    const [readTogether] = await contractStatesAt(INDEXER.indexerUri, [VAULT], answering);
    /* RED WHEN: the batched read dates or decodes a state otherwise than the SDK's read of one state does. */
    expect(Array.from(readTogether!.serialize())).toEqual(Array.from(alone!.serialize()));
  });

  it('AN ANSWER THAT LEAVES A VAULT OUT, OR ANSWERS FOR ANOTHER, IS REFUSED, NEVER READ AS NO VAULT', () => {
    const read = { onChain: false } as const;
    expect(
      everyVaultAnswered(
        [VAULT, OTHER],
        [
          { vault: VAULT, read },
          { vault: OTHER, read }
        ]
      )
    ).toEqual([read, read]);
    /* RED WHEN: a vault missing from the worker's answer is taken as no vault there. */
    expect(() => everyVaultAnswered([VAULT, OTHER], [{ vault: VAULT, read }])).toThrow(
      /did not answer for every vault/u
    );
    expect(() =>
      everyVaultAnswered(
        [VAULT, OTHER],
        [
          { vault: VAULT, read },
          { vault: NONE, read }
        ]
      )
    ).toThrow(/did not answer for every vault/u);
  });

  it('THE INDEXER IS ASKED FOR THE STATES IN AS FEW REQUESTS AS ITS QUERY COMPLEXITY ALLOWS, DATED BY THE NEWEST BLOCK, AND AN ADDRESS THAT IS NOT ONE, OR AN ANSWER LEAVING ONE OUT OR REFUSING, IS A THROW', async () => {
    const sent: string[] = [];
    const params = Array.from(L.LedgerParameters.initialParameters().serialize(), (b) =>
      b.toString(16).padStart(2, '0')
    ).join('');
    const B = { protocolVersion: 2_000_000, ledgerParameters: params };
    const answering =
      (data: unknown, o: { status?: number; errors?: unknown } = {}): typeof fetch =>
      async (_u, init) => {
        sent.push(String(init?.body));
        return new Response(JSON.stringify({ data, ...(o.errors === undefined ? {} : { errors: o.errors }) }), {
          status: o.status ?? 200
        });
      };
    const hex = Array.from(states[VAULT]!.serialize(), (b) => b.toString(16).padStart(2, '0')).join('');
    const got = await contractStatesAt(
      INDEXER.indexerUri,
      [VAULT, NONE],
      answering({ block: B, c0: { state: hex }, c1: null })
    );
    /* RED WHEN: the states are asked one request at a time, or not beside the block and its parameters that date them. */
    expect(sent).toHaveLength(1);
    expect(JSON.parse(sent[0]!).query).toMatch(
      /block \{ protocolVersion ledgerParameters \} c0: contract\(address: \$a0\) \{ state \} c1: contract\(address: \$a1\)/u
    );
    /* RED WHEN: the served state is not decoded as the state the indexer holds, or a contract it holds none of is read as one. */
    expect(Array.from(got[0]!.serialize())).toEqual(Array.from(states[VAULT]!.serialize()));
    expect(got[1]).toBeNull();
    /* RED WHEN: a contract left out of the answer, a refusal, a failed request or an undated state is read as no contract there. */
    await expect(
      contractStatesAt(INDEXER.indexerUri, [VAULT, NONE], answering({ block: B, c0: null }))
    ).rejects.toThrow(/left a contract out/u);
    await expect(
      contractStatesAt(INDEXER.indexerUri, [VAULT], answering(null, { errors: [{ message: 'no' }] }))
    ).rejects.toThrow(/refused/u);
    await expect(contractStatesAt(INDEXER.indexerUri, [VAULT], answering(null, { status: 502 }))).rejects.toThrow(
      /502/u
    );
    await expect(contractStatesAt(INDEXER.indexerUri, [VAULT], answering({ c0: { state: hex } }))).rejects.toThrow(
      /no block to date it/u
    );
    await expect(
      contractStatesAt(
        INDEXER.indexerUri,
        [VAULT],
        answering({ block: { ...B, protocolVersion: 9_000_000 }, c0: { state: hex } })
      )
    ).rejects.toThrow();
    await expect(
      contractStatesAt(INDEXER.indexerUri, [VAULT], answering({ block: B, c0: { state: 'zz' } }))
    ).rejects.toThrow(/not hex/u);
    /* RED WHEN: a block's ledger parameters are not read, so a block of another era than its parameters dates the states. */
    await expect(
      contractStatesAt(
        INDEXER.indexerUri,
        [VAULT],
        answering({ block: { protocolVersion: 2_000_000 }, c0: { state: hex } })
      )
    ).rejects.toThrow(/no ledger parameters/u);

    /* RED WHEN: an address that is not a contract's is named in a request, which the indexer refuses whole. */
    sent.length = 0;
    await expect(
      contractStatesAt(
        INDEXER.indexerUri,
        [VAULT, 'zz'.repeat(31)],
        answering({ block: B, c0: { state: hex }, c1: null })
      )
    ).rejects.toThrow(/not a contract's address/u);
    expect(sent).toEqual([]);

    /* 150 contracts, each answered by its own alias: every even one holds a state, every odd one none. */
    const many = Array.from({ length: 150 }, (_, i) => i.toString(16).padStart(64, '0'));
    sent.length = 0;
    const eachPart: typeof fetch = async (_u, init) => {
      sent.push(String(init?.body));
      const variables = variablesOf(String(init?.body));
      const data = Object.fromEntries(
        Object.entries(variables).map(([k, a]) => [`c${k.slice(1)}`, parseInt(a, 16) % 2 === 0 ? { state: hex } : null])
      );
      return new Response(JSON.stringify({ data: { block: B, ...data } }), { status: 200 });
    };
    const read = await contractStatesAt(INDEXER.indexerUri, many, eachPart);
    /* RED WHEN: the contracts are asked in one request past the indexer's query complexity, which it refuses whole. */
    expect(sent.map((b) => Object.keys(variablesOf(b)).length)).toEqual([STATES_AT_ONCE, 150 - STATES_AT_ONCE]);
    /* RED WHEN: a part's answers are put back out of the order asked. */
    expect(read.map((r) => r !== null)).toEqual(many.map((_, i) => i % 2 === 0));
  });
  /* Each vault's history as the indexer serves it in one request: the transactions of each with their events. */
  const madeFor = (vault: string, commitment: string): ServedEvent[] => [
    { transactionHash: 'e1'.repeat(32), details: { tag: 'zswapOutput', commitment, contract: vault, mtIndex: 3n } },
    {
      transactionHash: 'e1'.repeat(32),
      details: { tag: 'zswapOutput', commitment: 'f9'.repeat(32), contract: 'cd'.repeat(32), mtIndex: 4n }
    }
  ];
  const historiesOf = (
    asked: string[],
    answer: (part: readonly string[]) => readonly (ServedEvent[] | null)[]
  ): Pick<VaultChainSource, 'histories'> => ({
    histories: {
      eventsOfEvery: async (part) => {
        asked.push(`histories of ${part.map((a) => a.slice(0, 4)).join(' ')}`);
        return answer(part);
      }
    }
  });

  it("EVERY VAULT'S HISTORY GOES IN ONE REQUEST, AND EACH VAULT HOLDS THE COINS A READ OF ITS HISTORY ALONE GIVES", async () => {
    const asked: string[] = [];
    /* Each request answered with the events the indexer above serves for a vault's one transaction, read alone. */
    const source = {
      ...together(states, asked),
      ...historiesOf(asked, (part) => part.map(() => madeFor(VAULT, 'f0'.repeat(32))))
    };
    const reads = await readVaultsOnChain(d, source, [VAULT, OTHER, NONE], ACCOUNT);
    /* RED WHEN: a vault's history is read in a request of its own, or one the indexer holds no state for is asked. */
    expect(asked.filter((a) => a.startsWith('histor'))).toEqual([
      `histories of ${VAULT.slice(0, 4)} ${OTHER.slice(0, 4)}`
    ]);
    /* RED WHEN: the coins read together are not the ones the vault's own history gives, read alone. */
    const alone = async (vault: string) => await readVaultOnChain(d, together(states, []), vault, ACCOUNT);
    expect(reads.map((r) => r.read)).toEqual([await alone(VAULT), await alone(OTHER), { onChain: false }]);
    expect(reads[0]!.read).toMatchObject({ everCreated: ['f0'.repeat(32)] });
  });

  it("THE HISTORIES ARE ASKED IN PARTS THE INDEXER'S QUERY COMPLEXITY TAKES, AND EACH PART'S ANSWERS STAY WITH THEIR VAULTS", async () => {
    const asked: string[] = [];
    const many = Array.from({ length: 40 }, (_, i) => (i + 1).toString(16).padStart(64, '0'));
    const source = {
      ...together(Object.fromEntries(many.map((v) => [v, states[OTHER]!])), asked),
      ...historiesOf(asked, (part) => part.map((v) => madeFor(v, v.slice(0, 62) + 'ff')))
    };
    const reads = await readVaultsOnChain(d, source, many);
    /* RED WHEN: more vaults are asked in one request than its complexity takes, or one at a time. */
    expect(asked.filter((a) => a.startsWith('histor')).map((a) => a.split(' ').length - 2)).toEqual([
      HISTORIES_AT_ONCE,
      40 - HISTORIES_AT_ONCE
    ]);
    /* RED WHEN: a part's answers are put back against other vaults. */
    expect(reads.map((r) => onChain(r.read).everCreated)).toEqual(many.map((v) => [v.slice(0, 62) + 'ff']));
  });

  it('A VAULT WHOSE LIST MAY BE CUT SHORT IS READ ALONE, AND SO IS EVERY VAULT WHEN THE QUESTION ASKED TOGETHER FAILS; A HISTORY THAT CANNOT BE READ ALONE EITHER STOPS THE READ', async () => {
    const asked: string[] = [];
    const short = {
      ...together(states, asked),
      ...historiesOf(asked, (part) => part.map((v) => (v === VAULT ? null : madeFor(v, 'f0'.repeat(32)))))
    };
    const reads = await readVaultsOnChain(d, short, [VAULT, OTHER]);
    /* RED WHEN: a vault whose list one request cannot vouch for is read as holding only what that list shows. */
    expect(asked.filter((a) => a.startsWith('history'))).toEqual([`history of ${VAULT.slice(0, 4)}`]);
    expect(reads.map((r) => onChain(r.read).everCreated)).toEqual([['f0'.repeat(32)], ['f0'.repeat(32)]]);

    asked.length = 0;
    const unaskable = {
      ...together(states, asked),
      histories: {
        eventsOfEvery: async () => {
          asked.push('histories');
          throw new NoteIndexUnaskable('no such field');
        }
      }
    };
    /* RED WHEN: an indexer that will not take the question asked together leaves the vaults unread, or read as holding nothing. */
    expect((await readVaultsOnChain(d, unaskable, [VAULT, OTHER])).map((r) => onChain(r.read).everCreated)).toEqual([
      ['f0'.repeat(32)],
      []
    ]);
    expect(asked.filter((a) => a.startsWith('histor'))).toEqual([
      'histories',
      `history of ${VAULT.slice(0, 4)}`,
      `history of ${OTHER.slice(0, 4)}`
    ]);

    asked.length = 0;
    const unreadable = {
      ...together(states, asked),
      histories: {
        eventsOfEvery: async () => {
          asked.push('histories');
          throw new NoteIndexUnreadable('query is too complex');
        }
      }
    };
    /* RED WHEN: a request asked together that fails (as one past the indexer's size limits does) stops the read, where each vault read alone answers. */
    expect((await readVaultsOnChain(d, unreadable, [VAULT, OTHER])).map((r) => onChain(r.read).everCreated)).toEqual([
      ['f0'.repeat(32)],
      []
    ]);
    expect(asked.filter((a) => a.startsWith('histor'))).toEqual([
      'histories',
      `history of ${VAULT.slice(0, 4)}`,
      `history of ${OTHER.slice(0, 4)}`
    ]);

    const neither = {
      ...unreadable,
      transactions: {
        of: async () => {
          throw new NoteIndexUnreadable('the indexer could not be asked');
        }
      }
    };
    /* RED WHEN: a vault whose history cannot be read together or alone is taken as having made no coins. */
    await expect(readVaultsOnChain(d, neither, [VAULT])).rejects.toThrow(NoteIndexUnreadable);
  });
});
