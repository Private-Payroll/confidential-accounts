/* The anchor call, built on the signer's own device from the head it read, with its signer's three only, and sent only from
 * its transaction's guaranteed section; the call builder and the prover are stand-ins, so every decision around them shows. */
import {
  CompactTypeBytes,
  CompactTypeMerkleTreeDigest,
  ContractOperation,
  ContractState,
  StateBoundedMerkleTree
} from '@midnight-ntwrk/compact-runtime';
import * as Ledger from '@midnightntwrk/ledger-v9';
import { pureCircuits } from 'vaults-contracts/account';
import { LATER_STEP_CIRCUITS } from 'vaults-core/midnight/deferral.js';
import { NO_KEY_FILES } from 'vaults-core/midnight/no-key-files.test-support.js';
import {
  aCallBuilder,
  builtUnchanged,
  type CallHanded,
  fieldHandedIn
} from 'vaults-core/testing/a-call-builder-that-builds-nothing.js';
import { describe, expect, it } from 'vitest';

import { anchorPlacementOf, buildAnchorCall, buildRecoverAnchorCall } from './anchor-call-builder.js';
import { anchorServiceThrough } from './anchored-through-the-view.js';
import { COMPANY_ADDRESS_NOT_VALID } from './company-address-refused.js';
import {
  accountDeployedIn,
  anchorHeadsAfter,
  AnchorNotBuilt,
  anchorsLandedIn,
  type GovernedCallDeps,
  lastRecoveryIn,
  signerRootOf
} from './governed-call-builder.js';
import {
  anAccountLedger,
  aReaderOfEachState
} from './testing/an-account-ledger-answering-only-what-a-test-hands-it.js';
import { readRoutesOver } from './testing/service-routes-in-memory.js';
import { viewOver } from './testing/writes-over-a-send.js';

const ACCOUNT = 'c0'.repeat(32);
const material = { signingSecret: '11'.repeat(32), blinding: '22'.repeat(32), scope: '33'.repeat(32) };
const chain = { accountState: new Uint8Array([1]), parameters: new Uint8Array([2]) };
const PREVIOUS = 'ab'.repeat(32);
const BATCH = 'cd'.repeat(32);
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
const bytes = (h: string) => Uint8Array.from(Buffer.from(h, 'hex'));
/** Who held the account as the batch was judged, as its header names them and the call is handed them. */
const HELD = { approvals: 2, signerRoot: '0a'.repeat(32) };
const accountTree = { StateBoundedMerkleTree, CompactTypeBytes, CompactTypeMerkleTreeDigest };

/** A transaction holding these calls, in one intent, as the ledger's own type lays them out. */
const txOf = (...calls: { entryPoint: string | Uint8Array; guaranteed?: boolean; fallible?: boolean }[]) => ({
  intents: new Map([
    [
      1,
      {
        actions: calls.map((c) => ({
          entryPoint: c.entryPoint,
          guaranteedTranscript: c.guaranteed === false ? undefined : { ops: [] },
          fallibleTranscript: c.fallible === true ? { ops: [] } : undefined
        }))
      }
    ]
  ])
});

/* The call builder answers `transaction` as the ledger's reading of what it built, which is where the call is read to land. */
const depsWith = (log: string[], transaction: unknown, handed: CallHanded[] = []): GovernedCallDeps => ({
  ledger: Ledger,
  runtimeState: { deserialize: () => new ContractState() },
  contracts: aCallBuilder(handed, async (asked) => {
    log.push(`built ${asked.circuitId}`);
    return builtUnchanged(asked, transaction);
  }),
  network: 'undeployed',
  accountCompiled: 'COMPILED',
  accountZkConfig: NO_KEY_FILES,
  accountPure: pureCircuits,
  prove: async (_u, circuit) => {
    log.push(`proved ${circuit}`);
    return { serialize: () => new Uint8Array([9]) };
  },
  random: (n: number) => new Uint8Array(n).fill(7)
});

describe('WHERE THE ANCHOR CALL LANDS', () => {
  it('reads one anchor call in the guaranteed section as guaranteed, and anything else as fallible or unread', () => {
    expect(anchorPlacementOf(txOf({ entryPoint: 'anchor' }))).toBe('guaranteed');
    /* RED WHEN: an entry point the ledger gives as bytes is not read as its name. */
    expect(anchorPlacementOf(txOf({ entryPoint: new TextEncoder().encode('anchor') }))).toBe('guaranteed');
    /* RED WHEN: a call with any fallible part is read as guaranteed - a refused anchor there still pays its fee. */
    expect(anchorPlacementOf(txOf({ entryPoint: 'anchor', fallible: true }))).toBe('fallible');
    expect(anchorPlacementOf(txOf({ entryPoint: 'anchor', guaranteed: false, fallible: true }))).toBe('fallible');
    /* RED WHEN: a transaction carrying a second call, or another circuit, is read as one anchor call. */
    expect(anchorPlacementOf(txOf({ entryPoint: 'anchor' }, { entryPoint: 'anchor' }))).toBe('unread');
    expect(anchorPlacementOf(txOf({ entryPoint: 'approve' }))).toBe('unread');
    expect(anchorPlacementOf(txOf({ entryPoint: 'anchor', guaranteed: false }))).toBe('unread');
    expect(anchorPlacementOf('UNPROVEN')).toBe('unread');
  });
});

describe('ONE ANCHOR CALL', () => {
  it("is built from the head this device read and the batch, with the signer's three only, and proved for the anchor", async () => {
    const log: string[] = [];
    const handed: CallHanded[] = [];
    const out = await buildAnchorCall(depsWith(log, txOf({ entryPoint: 'anchor' }), handed), {
      account: ACCOUNT.toUpperCase(),
      material,
      chain,
      previous: PREVIOUS,
      batch: BATCH,
      held: HELD
    });
    expect(out.proven).toEqual(new Uint8Array([9]));
    expect(log).toEqual(['built anchor', 'proved anchor']);
    const { asked } = handed[0]!;
    expect(asked.contractAddress).toBe(ACCOUNT);
    /* RED WHEN: the head and the batch change places, or either is taken from anywhere but what was handed in. */
    expect(asked.args?.slice(0, 2)).toEqual([bytes(PREVIOUS), bytes(BATCH)]);
    /* RED WHEN: the call does not name who held the account as the batch was judged - it would land whoever holds it now. */
    expect(asked.args?.slice(2)).toEqual([2n, { field: BigInt(`0x${HELD.signerRoot}`) }]);
    /* RED WHEN: the record answers an account field: the anchor needs none, and an answer would be a guess proved against. */
    expect(() => fieldHandedIn(asked, 'proposalSalt')).toThrow(/the anchor call read "proposalSalt"/u);
    /* RED WHEN: the signer's three are left in memory after the call. */
    expect(fieldHandedIn(asked, 'secretKey')).toEqual(new Uint8Array(32));
  });

  it('A CALL THAT WOULD LAND IN THE FALLIBLE SECTION IS NEVER PROVED OR SENT', async () => {
    const log: string[] = [];
    /* RED WHEN: a call whose refusal would still pay its fee is proved. */
    await expect(
      buildAnchorCall(depsWith(log, txOf({ entryPoint: 'anchor', fallible: true })), {
        account: ACCOUNT,
        material,
        chain,
        previous: PREVIOUS,
        batch: BATCH,
        held: HELD
      })
    ).rejects.toThrow(/its fee would be paid and nothing written/u);
    await expect(
      buildAnchorCall(depsWith(log, 'UNPROVEN'), {
        account: ACCOUNT,
        material,
        chain,
        previous: PREVIOUS,
        batch: BATCH,
        held: HELD
      })
    ).rejects.toThrow(AnchorNotBuilt);
    expect(log).toEqual(['built anchor', 'built anchor']);
  });

  it('is refused before anything is built for a head or a batch that is not thirty-two bytes, or no account', async () => {
    const log: string[] = [];
    for (const bad of [
      { previous: 'ab' },
      { batch: 'cd'.repeat(31) },
      /* RED WHEN: a call naming no approvals, or no root, is built: it would bind nothing the batch was judged against. */
      { held: { ...HELD, approvals: 0 } },
      { held: { ...HELD, signerRoot: 'zz' } }
    ]) {
      await expect(
        buildAnchorCall(depsWith(log, txOf({ entryPoint: 'anchor' })), {
          account: ACCOUNT,
          material,
          chain,
          previous: PREVIOUS,
          batch: BATCH,
          held: HELD,
          ...bad
        })
      ).rejects.toThrow();
    }
    /* RED WHEN: an account that is not a contract address is refused in other words than the signer's, or after building. */
    await expect(
      buildAnchorCall(depsWith(log, txOf({ entryPoint: 'anchor' })), {
        account: 'nobody',
        material,
        chain,
        previous: PREVIOUS,
        batch: BATCH,
        held: HELD
      })
    ).rejects.toThrow(COMPANY_ADDRESS_NOT_VALID);
    expect(log).toEqual([]);
  });
});

describe('ONE RECOVERY OF THE RECORD ANCHOR', () => {
  const RESUMES = '1a'.repeat(32);
  const SALT = '3c'.repeat(32);
  const LATEST = '1800003600';
  const LAST = '4d'.repeat(32);
  /* The approved proposal, as the account's own functions make its identity from the recovery's four values and its salt. */
  const idOf = (resumes: string, latest: string, last: string, salt: string) =>
    hex(
      pureCircuits.proposalIdOf(
        pureCircuits.recoverAnchorPayload(bytes(resumes), BigInt(latest), bytes(last), bytes(BATCH)),
        pureCircuits.noVault(),
        bytes(salt)
      )
    );
  const PROPOSAL = idOf(RESUMES, LATEST, LAST, SALT);
  it("is built as an anchor call is, naming the head it resumes from, its last time, the latest recovery's head and its approved proposal, with the proposal's salt the one thing answered", async () => {
    const log: string[] = [];
    const handed: CallHanded[] = [];
    const out = await buildRecoverAnchorCall(depsWith(log, txOf({ entryPoint: 'recoverAnchor' }), handed), {
      account: ACCOUNT,
      material,
      chain,
      previous: PREVIOUS,
      batch: BATCH,
      held: HELD,
      resumesFrom: RESUMES.toUpperCase(),
      latest: LATEST,
      lastRecovery: LAST.toUpperCase(),
      proposal: PROPOSAL,
      proposalSalt: SALT
    });
    expect(out.proven).toEqual(new Uint8Array([9]));
    expect(out.placement).toBe('guaranteed');
    /* RED WHEN: the recovery is built or proved as another circuit - an anchor call would never resume from anything. */
    expect(log).toEqual(['built recoverAnchor', 'proved recoverAnchor']);
    const { asked } = handed[0]!;
    /* RED WHEN: the head it resumes from, its last time, the latest recovery's head and the proposal change places, or any is not the one handed in. */
    expect(asked.args?.slice(0, 2)).toEqual([bytes(PREVIOUS), bytes(BATCH)]);
    expect(asked.args?.slice(2, 4)).toEqual([2n, { field: BigInt(`0x${HELD.signerRoot}`) }]);
    expect(asked.args?.[4]).toEqual(bytes(RESUMES));
    expect(asked.args?.[5]).toBe(BigInt(LATEST));
    expect(asked.args?.[6]).toEqual(bytes(LAST));
    expect(asked.args?.[7]).toEqual(bytes(PROPOSAL));
    expect(asked.args).toHaveLength(8);
    /* RED WHEN: the proposal's salt is not answered: the account could not make the identity of the proposal it carries out. */
    expect(fieldHandedIn(asked, 'proposalSalt')).toEqual(bytes(SALT));
    /* RED WHEN: the record answers anything else the recovery never needs. */
    expect(() => fieldHandedIn(asked, 'assetBlinding')).toThrow(/the recovery call read "assetBlinding"/u);
  });
  it('is proved where it lands in the fallible section, saying so, and never where the transaction is an anchor call instead', async () => {
    const log: string[] = [];
    const input = {
      account: ACCOUNT,
      material,
      chain,
      previous: PREVIOUS,
      batch: BATCH,
      held: HELD,
      resumesFrom: RESUMES,
      latest: LATEST,
      lastRecovery: LAST,
      proposal: PROPOSAL,
      proposalSalt: SALT
    };
    /* RED WHEN: a recovery landing in the fallible section is refused - at the ledger's initial parameters it always does, so no recovery could be carried out. */
    const fallible = await buildRecoverAnchorCall(
      depsWith(log, txOf({ entryPoint: 'recoverAnchor', fallible: true })),
      input
    );
    /* RED WHEN: where it landed is not handed back, so a beaten carrying out could not say its fee was paid. */
    expect(fallible.placement).toBe('fallible');
    expect(log).toEqual(['built recoverAnchor', 'proved recoverAnchor']);
    log.length = 0;
    /* RED WHEN: a recovery's placement is read off an anchor call - the circuit asked for is the one read. */
    await expect(buildRecoverAnchorCall(depsWith(log, txOf({ entryPoint: 'anchor' })), input)).rejects.toThrow(
      AnchorNotBuilt
    );
    /* RED WHEN: a head it resumes from, or a proposal, that is not thirty-two bytes is built. */
    await expect(
      buildRecoverAnchorCall(depsWith(log, txOf({ entryPoint: 'recoverAnchor' })), { ...input, resumesFrom: 'ab' })
    ).rejects.toThrow();
    await expect(
      buildRecoverAnchorCall(depsWith(log, txOf({ entryPoint: 'recoverAnchor' })), { ...input, proposal: 'ab' })
    ).rejects.toThrow();
    /* RED WHEN: a latest recovery's head that is not thirty-two bytes is built. */
    await expect(
      buildRecoverAnchorCall(depsWith(log, txOf({ entryPoint: 'recoverAnchor' })), { ...input, lastRecovery: 'ab' })
    ).rejects.toThrow(/the latest recovery's head this proposal was handed is not thirty-two bytes/u);
    /* RED WHEN: a last time that is not a whole number is built. */
    await expect(
      buildRecoverAnchorCall(depsWith(log, txOf({ entryPoint: 'recoverAnchor' })), { ...input, latest: 'soon' })
    ).rejects.toThrow(/the recovery's last time this proposal was handed is not a whole number/u);
    expect(log).toEqual(['built recoverAnchor']);
  });
  it('is not built when its salt, the head it resumes from, its last time or the latest recovery does not make the approved proposal', async () => {
    const input = {
      account: ACCOUNT,
      material,
      chain,
      previous: PREVIOUS,
      batch: BATCH,
      held: HELD,
      resumesFrom: RESUMES,
      latest: LATEST,
      lastRecovery: LAST,
      proposal: PROPOSAL,
      proposalSalt: SALT
    };
    for (const other of [
      { proposalSalt: '5e'.repeat(32) },
      { resumesFrom: '6f'.repeat(32) },
      { latest: '1800003601' },
      { lastRecovery: '70'.repeat(32) },
      { batch: '81'.repeat(32) },
      { proposal: idOf(RESUMES, LATEST, LAST, '5e'.repeat(32)) }
    ]) {
      const log: string[] = [];
      /* RED WHEN: a recovery whose values and salt do not make the approved proposal reaches the account's circuit, instead of being refused first with its own reason. */
      await expect(
        buildRecoverAnchorCall(depsWith(log, txOf({ entryPoint: 'recoverAnchor' })), { ...input, ...other }),
        JSON.stringify(other)
      ).rejects.toThrow(
        /the recovery of the company's records was not carried out: the recovery this device was asked to carry out is not the proposal the signers approved/u
      );
      expect(log).toEqual([]);
    }
  });
});

describe("THE HEADS, MADE WITH THE ACCOUNT'S OWN FUNCTIONS", () => {
  const at = (held: string | null): Pick<GovernedCallDeps, 'accountPure' | 'accountLedger' | 'runtimeState'> => ({
    accountPure: pureCircuits,
    runtimeState: { deserialize: () => new ContractState() },
    accountLedger: () =>
      anAccountLedger({
        signerRoles: {
          member: (k: Uint8Array) => held !== null && hex(k) === hex(pureCircuits.anchorKey()),
          lookup: () => Buffer.from(held!, 'hex')
        }
      })
  });
  it("reads the head under the anchor's own key, the empty head before the first anchor, and the head after each batch", () => {
    const step = { state: new Uint8Array([1]), block: { height: 4, at: 4_000 } };
    /* The seat bar each state holds, as a test's reader of the account's approvals answers it: two more than the state's first byte. */
    const barOf = (state: Uint8Array) => 2 + state[0]!;
    /* RED WHEN: an account with no anchor yet is read as holding a head - the empty head is not one anchor call that landed. */
    expect(anchorsLandedIn(at(null), [step], barOf)).toEqual([]);
    /* RED WHEN: the head an anchor call left is read from anywhere but the state under the anchor's own key, or the block is
     * not the step's own. */
    expect(anchorsLandedIn(at(PREVIOUS), [step], barOf)).toEqual([
      { head: PREVIOUS, seatBar: 3, height: 4, at: 4_000 }
    ]);
    /* Three states, two anchors: each landing is read off its own state and block. */
    const heads = ['', 'a1'.repeat(32), 'a2'.repeat(32)];
    const tags = ['', 'c1'.repeat(32), 'c2'.repeat(32)];
    const seatKey = hex(pureCircuits.anchorSeatKey());
    /* Each state answered by its first byte. */
    const each: Pick<GovernedCallDeps, 'accountPure' | 'accountLedger' | 'runtimeState'> = {
      accountPure: pureCircuits,
      ...aReaderOfEachState(([read = 0]) =>
        anAccountLedger({
          signerRoles: {
            member: () => read !== 0,
            lookup: (k: Uint8Array) => Buffer.from((hex(k) === seatKey ? tags : heads)[read]!, 'hex')
          }
        })
      )
    };
    const landed = anchorsLandedIn(
      each,
      [0, 1, 1, 2].map((n, i) => ({ state: new Uint8Array([n]), block: { height: i, at: i } })),
      barOf
    );
    /* RED WHEN: a landing's head or block is any state's but its own. */
    expect(landed.map((l) => [l.head, l.height])).toEqual([
      [heads[1], 1],
      [heads[2], 3]
    ]);
    /* RED WHEN: a landing's seat bar is read from any state but the one its block left. */
    expect(landed.map((l) => l.seatBar)).toEqual([3, 4]);
    /* RED WHEN: a state whose seat bar cannot be read is landed with none, so a change it anchored would be judged against no bar. */
    expect(() => anchorsLandedIn(at(PREVIOUS), [step], () => Number.NaN)).toThrow(
      /approvals a change of who is seated needs could not be read/
    );
    /* RED WHEN: a landing does not carry the tag the account wrote beside its head - the seat that moved it read from nowhere. */
    expect(landed.map((l) => l.tag)).toEqual([tags[1], tags[2]]);
    /* RED WHEN: a history that names no call is read as naming how many anchors a block held. */
    expect(landed.every((l) => l.anchorsInBlock === undefined && l.recovered === undefined)).toBe(true);
  });

  it("reads the head the latest recovery carried out wrote under its own key, thirty-two zero bytes before any, and refuses without the account's key", () => {
    const roles = (
      entries: Record<string, string>
    ): Pick<GovernedCallDeps, 'accountPure' | 'accountLedger' | 'runtimeState'> => ({
      accountPure: pureCircuits,
      runtimeState: { deserialize: () => new ContractState() },
      accountLedger: () =>
        anAccountLedger({
          signerRoles: {
            member: (k: Uint8Array) => hex(k) in entries,
            lookup: (k: Uint8Array) => Buffer.from(entries[hex(k)]!, 'hex')
          }
        })
    });
    const recoveryKey = hex(pureCircuits.lastRecoveryKey());
    const anchorKey = hex(pureCircuits.anchorKey());
    /* RED WHEN: an account no recovery was carried out on reads as holding a head - an approval naming it would be refused. */
    expect(lastRecoveryIn(roles({ [anchorKey]: PREVIOUS }), new Uint8Array([1]))).toBe('00'.repeat(32));
    /* RED WHEN: the latest recovery is read from anywhere but its own key: the anchor's head moves on with every anchor. */
    expect(lastRecoveryIn(roles({ [anchorKey]: PREVIOUS, [recoveryKey]: BATCH }), new Uint8Array([1]))).toBe(BATCH);
    /* RED WHEN: a device not given the account's key reads the latest recovery some other way. */
    const { lastRecoveryKey: _, ...without } = pureCircuits;
    expect(() => lastRecoveryIn({ ...roles({}), accountPure: without }, new Uint8Array([1]))).toThrow(
      /not given the account's reader for its latest recovery.*Reload the page/su
    );
  });

  it("counts the calls that moved the anchor in each landing's block, and whether a recovery was one, from the calls the history names", () => {
    const heads = ['', 'a1'.repeat(32), 'a2'.repeat(32)];
    /* Each state answered by its first byte. */
    const each: Pick<GovernedCallDeps, 'accountPure' | 'accountLedger' | 'runtimeState'> = {
      accountPure: pureCircuits,
      ...aReaderOfEachState(([read = 0]) =>
        anAccountLedger({
          signerRoles: {
            member: () => read !== 0,
            lookup: (k: Uint8Array) =>
              Buffer.from(hex(k) === hex(pureCircuits.anchorSeatKey()) ? 'c1'.repeat(32) : heads[read]!, 'hex')
          }
        })
      )
    };
    const step = (n: number, height: number, entryPoint: string, succeeded = true) => ({
      state: new Uint8Array([n]),
      block: { height, at: height },
      entryPoint,
      succeeded
    });
    const landed = anchorsLandedIn(
      each,
      [
        step(0, 1, 'propose'),
        /* One block, two anchors and a recovery refused in its fallible section: the state is the block's last. */
        step(1, 2, 'anchor'),
        step(1, 2, 'anchor'),
        step(1, 2, 'recoverAnchor', false),
        /* The next block: a recovery that landed. */
        step(2, 3, 'recoverAnchor'),
        step(2, 3, 'approve')
      ],
      () => 1
    );
    /*
     * RED WHEN: a block's calls to move the anchor are not all counted - a seat would be named for a head another call of that block
     * may have moved, an anchor in a guaranteed section moving it even where its transaction succeeded only in part.
     */
    expect(landed.map((l) => l.anchorsInBlock)).toEqual([3, 1]);
    /* RED WHEN: a refused recovery is read as one that moved the anchor, or one that landed is not read as a recovery. */
    expect(landed.map((l) => l.recovered)).toEqual([false, true]);
  });

  it('the head after a batch folds the batch with the holders its header names, and the seats are believed only when they make the root', () => {
    const deps = { accountPure: pureCircuits, accountTree };
    const signers = ['a1'.repeat(32), hex(pureCircuits.vacantSlot()), 'a3'.repeat(32)];
    const held = { approvals: 2, signerRoot: signerRootOf(deps, signers), signers };
    const TAG = 'c7'.repeat(32);
    const out = anchorHeadsAfter(deps, { after: [{ previous: PREVIOUS, batch: BATCH, held, tag: TAG }] });
    const root = { field: BigInt(`0x${held.signerRoot}`) };
    /* RED WHEN: the head after a batch is made by anything but anchorHeadOf over anchorHeldOf of the batch, its holders and its seat's tag. */
    expect(out.after).toEqual([
      hex(
        pureCircuits.anchorHeadOf(
          Buffer.from(PREVIOUS, 'hex'),
          pureCircuits.anchorHeldOf(Buffer.from(BATCH, 'hex'), 2n, root, Buffer.from(TAG, 'hex'))
        )
      )
    ]);
    /* RED WHEN: a recovery's head is made as an anchor's - a plain anchor read as a recovery, or the head it resumes from left out. */
    const RESUMED = 'd4'.repeat(32);
    expect(
      anchorHeadsAfter(deps, { after: [{ previous: PREVIOUS, batch: BATCH, held, tag: TAG, resumesFrom: RESUMED }] })
        .after
    ).toEqual([
      hex(
        pureCircuits.anchorHeadOf(
          Buffer.from(PREVIOUS, 'hex'),
          pureCircuits.anchorRecoveredOf(
            Buffer.from(BATCH, 'hex'),
            2n,
            root,
            Buffer.from(TAG, 'hex'),
            Buffer.from(RESUMED, 'hex')
          )
        )
      )
    ]);
    /* RED WHEN: the vacant-slot leaf is counted as a seat. */
    expect(out.seats).toEqual([['a1'.repeat(32), 'a3'.repeat(32)]]);
    /* RED WHEN: seats are believed from a header whose leaves do not make the root it names - one the call never checked. */
    const padded = { ...held, signers: [...signers, 'a4'.repeat(32)] };
    expect(
      anchorHeadsAfter(deps, { after: [{ previous: PREVIOUS, batch: BATCH, held: padded, tag: TAG }] }).seats
    ).toEqual([null]);
    const swapped = { ...held, signers: [signers[2]!, signers[1]!, signers[0]!] };
    expect(
      anchorHeadsAfter(deps, { after: [{ previous: PREVIOUS, batch: BATCH, held: swapped, tag: TAG }] }).seats
    ).toEqual([null]);
    /* RED WHEN: a header naming a root that is no field element stops every read; it folds to the empty head, which no batch on the chain's path leaves. */
    expect(
      anchorHeadsAfter(deps, {
        after: [{ previous: PREVIOUS, batch: BATCH, held: { ...held, signerRoot: 'ff'.repeat(32) }, tag: TAG }]
      }).after
    ).toEqual(['00'.repeat(32)]);
  });
});

describe("THE ANCHOR'S ROUTES, THROUGH A VIEW OVER THE SERVICE", () => {
  it("builds the call on the account the call-state route serves and sends the proven anchor to the account's proven-call route", async () => {
    const asked: [string, RequestInit | undefined][] = [];
    const view = viewOver(
      readRoutesOver(
        async (path, init) => {
          asked.push([path, init]);
          return path.endsWith('/call-state')
            ? { account: 'acct one', blockHash: 'b', accountState: 'c', parameters: 'd' }
            : {};
        },
        { directory: 'empty', newest: 'none-entered' }
      ),
      'acct one'
    );
    await anchorServiceThrough(view).callState('acct one');
    /* The anchor's send, as each attempt writes it through its own view (`throughTheView`). */
    await view.current().write([{ to: 'proven', tx: 'beef' }]);
    /* RED WHEN: the anchor reads another account's state, or is sent anywhere but the route that checks a proven call before it reaches the node. */
    expect(asked).toEqual([
      ['/api/accounts/acct%20one/call-state', undefined],
      ['/api/accounts/acct%20one/proven', { method: 'POST', body: JSON.stringify({ tx: 'beef' }) }]
    ]);
  });
});

describe('HOW THE ACCOUNT WAS DEPLOYED, AS ITS FIRST STEP SHOWS IT', () => {
  const SEAT = 'A1'.repeat(32);
  const KEY = { tag: 'schnorr', value: 'EF'.repeat(32) };
  /** Who holds the account, as its seats reader reads that step's bytes. */
  const seatsIn = () => ({ seats: [SEAT], committee: [KEY], threshold: 1 });
  /** The contract runtime's reading of the deploy's state: the authority it carries and the circuits it already ran. */
  const reading = (maintenanceAuthority: unknown, ops: string[] = []): Pick<GovernedCallDeps, 'runtimeState'> => {
    const state = new ContractState();
    for (const op of ops) state.setOperation(op, new ContractOperation());
    /* The authority as a reading of the deploy's bytes gives it, well-formed or not. */
    Object.defineProperty(state, 'maintenanceAuthority', { value: maintenanceAuthority });
    return { runtimeState: { deserialize: () => state } };
  };
  const held = (counter: unknown) => ({ committee: [KEY], threshold: 1, counter });
  const deploy = [{ kind: 'deploy', state: new Uint8Array([1]) }];

  it('reads the seats, the committee, its threshold, its updates and the second step off the deploy', () => {
    /* RED WHEN: a deploy is read with its seats or its committee key in any case but lower, or its updates from anywhere but its own counter. */
    expect(accountDeployedIn(reading(held(0n)), deploy, seatsIn)).toEqual({
      seats: ['a1'.repeat(32)],
      committee: [{ tag: 'schnorr', value: 'ef'.repeat(32) }],
      threshold: 1,
      updates: 0,
      ranALaterStep: false
    });
    /* RED WHEN: an account its committee had already updated by the end of the deploy's block reads as deployed with no update. */
    expect(accountDeployedIn(reading(held(2n)), deploy, seatsIn)?.updates).toBe(2);
    /* RED WHEN: an account that already ran a circuit of the second creation step reads as not having run one. */
    expect(accountDeployedIn(reading(held(0n), [LATER_STEP_CIRCUITS[0]!]), deploy, seatsIn)?.ranALaterStep).toBe(true);
    /* RED WHEN: a history that does not open with the deploy is read as how the account was deployed. */
    expect(accountDeployedIn(reading(held(0n)), [{ kind: 'call', state: new Uint8Array([1]) }], seatsIn)).toBeNull();
  });

  it('does not believe a deploy whose maintenance authority cannot be read', () => {
    /*
     * RED WHEN: a deploy whose update counter is not a bigint of at least zero is believed - a counter of "0" would read as an
     * account no update had touched, and its founding seat would be believed.
     */
    expect(() => accountDeployedIn(reading(held('0')), deploy, seatsIn)).toThrow(
      /how the company's account was deployed cannot be read.*counter is not a bigint of at least zero/su
    );
    expect(() => accountDeployedIn(reading(held(-1n)), deploy, seatsIn)).toThrow(
      /counter is not a bigint of at least zero/u
    );
    /* RED WHEN: a deploy whose state carries no maintenance authority at all is believed. */
    expect(() => accountDeployedIn(reading(undefined), deploy, seatsIn)).toThrow(/carries no maintenance authority/u);
  });
});
