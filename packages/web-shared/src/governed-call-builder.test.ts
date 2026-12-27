import { createHash } from 'node:crypto';

import { CompactError, ContractState } from '@midnight-ntwrk/compact-runtime';
import * as Ledger from '@midnightntwrk/ledger-v9';
import { type Proposal, pureCircuits } from 'vaults-contracts/account';
import { type Hex, HEX64 } from 'vaults-core/core/crypto.js';
import { CLOCK_AHEAD_SECONDS, RUN_WINDOW_CAP_SECONDS } from 'vaults-core/core/proposal-filing.js';
import { anchorHeadIn } from 'vaults-core/midnight/account-anchors-read.js';
import { SPENDS_NO_COIN } from 'vaults-core/midnight/contract-calls.js';
import { NO_KEY_FILES } from 'vaults-core/midnight/no-key-files.test-support.js';
import { vouchedFreshOf } from 'vaults-core/midnight/record-tree.js';
import {
  aCallBuilder,
  builtUnchanged,
  type CallAsked,
  type CallBuilt,
  type CallHanded,
  fieldHandedIn,
  recordHandedIn
} from 'vaults-core/testing/a-call-builder-that-builds-nothing.js';
import { aProposalRecord } from 'vaults-core/testing/a-proposal-record.js';
import { vaultDetails } from 'vaults-core/testing/vault-details.js';
import { describe, expect, it } from 'vitest';

import { aLedgerHolding, aRunMadeHere, RUN_FRESH, RUN_VOUCHED } from './a-run-made-here.test-support.js';
import {
  argumentsFor,
  buildGovernedCall,
  CallNotBuilt,
  type GovernedCallDeps,
  type GovernedCallOrder,
  identityOfAChange,
  NotReadByAnApproval,
  type OpenedRound,
  RaiseTooLate,
  RecordChangedByTheCall,
  recordForOneCall,
  refuseARaiseThatIsNotTheRecordedOne,
  type RoundChangeOnTheWire,
  runsOutrunIn,
  WalletKeyNotForAPage,
  ZERO_32
} from './governed-call-builder.js';
import type { RaiseRunOrder } from './governed-call-wire.js';
import { RunWindowTooLong } from './run-window-refused.js';
import { workerDepsWith } from './testing/a-worker-built-with-only-what-a-test-hands-it.js';
import { anAccountLedger, payKeyEpochsOf } from './testing/an-account-ledger-answering-only-what-a-test-hands-it.js';
import { answerVaultAsk } from './vault-worker-entry.js';

/* The builder with the call builder and the prover as stand-ins, so every decision it makes around them can be watched;
 * the real contract runs in `contracts/test/a-run-raised-and-approved-from-the-page.test.ts`. */
const ACCOUNT = 'c0'.repeat(32);
const material = { signingSecret: '11'.repeat(32), blinding: '22'.repeat(32), scope: '33'.repeat(32) };
const half = {
  assetId: '44'.repeat(32),
  assetBlinding: '55'.repeat(32),
  /* A run of its own's salt, as the stand-in `retrySaltOf` below makes it: over no leg and the run's fresh salt. */
  proposalSalt: createHash('sha256')
    .update(Buffer.concat([Buffer.from('retry-salt'), Buffer.alloc(32), Buffer.from(RUN_FRESH, 'hex')]))
    .digest('hex'),
  changeAmount: '30000',
  changeBatchDigest: '77'.repeat(32)
};
/* A real run of three, made the way the approving device makes it again (`a-run-made-here.test-support.ts`). */
/* Its pay-record key committed as the stand-in `payKeyCommitmentOf` below commits it, which the wallet read. */
const RUN_MADE = aRunMadeHere({ opensAt: '100', closesAt: '200' }, (key) =>
  Uint8Array.from(
    createHash('sha256')
      .update(Buffer.concat([Buffer.from('pay-key-commitment'), Buffer.from(key)]))
      .digest()
  )
);
const run = { root: RUN_MADE.root, payees: '3', opensAt: '100', closesAt: '200', vault: '99'.repeat(32) };
/* The contract's two pure functions, stood in for by hashes over the same parts. */
const sha = (...parts: (Uint8Array | bigint)[]) =>
  Uint8Array.from(
    createHash('sha256')
      .update(Buffer.concat(parts.map((p) => (p instanceof Uint8Array ? Buffer.from(p) : Buffer.from(p.toString())))))
      .digest()
  );
const accountPure = {
  runPayload: (root: Uint8Array, payees: bigint, opensAt: bigint, closesAt: bigint) =>
    sha(root, payees, opensAt, closesAt),
  proposalIdOf: (payload: Uint8Array, vault: Uint8Array, salt: Uint8Array) => sha(payload, vault, salt),
  retrySaltOf: (leg: Uint8Array, fresh: Uint8Array) => sha(Buffer.from('retry-salt'), leg, fresh),
  signerInvitePayload: (address: Uint8Array, scope: Uint8Array, t: bigint) =>
    sha(Buffer.from('invite'), address, scope, t),
  removeAndSetThresholdPayload: (leaf: Uint8Array, t: bigint, retirement: Uint8Array) =>
    sha(Buffer.from('remove'), leaf, t, retirement),
  setThresholdPayload: (t: bigint) => sha(Buffer.from('threshold'), t),
  setVaultThresholdPayload: (vault: Uint8Array, t: bigint) => sha(Buffer.from('vault-threshold'), vault, t),
  adoptVaultPayload: (vault: Uint8Array) => sha(Buffer.from('adopt'), vault),
  payKeyPayload: (commitment: Uint8Array) => sha(Buffer.from('pay-key'), commitment),
  noVault: () => new Uint8Array(32).fill(0xfe),
  /* What an approval of a run also reads: the pay-record key's commitment. */
  payKeyCommitmentOf: (key: Uint8Array) => sha(Buffer.from('pay-key-commitment'), key),
  policyOnKeyOf: (vault: Uint8Array) => sha(Buffer.from('policy-on'), vault),
  /* Where the record anchor's head is kept, which a raise reads and passes. */
  anchorKey: () => sha(Buffer.from('anchor')),
  fitsABand: pureCircuits.fitsABand
};
const idOf = (r: typeof run, salt: string) =>
  Buffer.from(
    accountPure.proposalIdOf(
      accountPure.runPayload(Buffer.from(r.root, 'hex'), BigInt(r.payees), BigInt(r.opensAt), BigInt(r.closesAt)),
      Buffer.from(r.vault, 'hex'),
      Buffer.from(salt, 'hex')
    )
  ).toString('hex');
const raise: RaiseRunOrder = { circuit: 'propose', run, half, proposal: idOf(run, half.proposalSalt) };
const approve: GovernedCallOrder = { circuit: 'approve', proposal: idOf(run, half.proposalSalt) };
const chain = { accountState: new Uint8Array([1]), parameters: new Uint8Array([2]) };
const bytes = (h: string) => Uint8Array.from(Buffer.from(h, 'hex'));
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');

/* What the device opened when the service was honest: the record the order itself describes (the dishonest cases are in
 * `the-device-proves-what-it-opened.test.ts`). */
const noPayloadFor = (kind: string): never => {
  throw new Error(`these tests make no payload for ${kind}`);
};
const payloadOf = (g: RoundChangeOnTheWire) =>
  g.kind === 'add-signer'
    ? accountPure.signerInvitePayload(bytes(g.address), bytes(g.scope), BigInt(g.threshold ?? '0'))
    : g.kind === 'remove-signer'
      ? accountPure.removeAndSetThresholdPayload(bytes(g.leaf), BigInt(g.threshold ?? '0'), bytes(g.retirement))
      : g.kind === 'adopt-vault'
        ? accountPure.adoptVaultPayload(bytes(g.vault))
        : g.kind === 'pay-key'
          ? accountPure.payKeyPayload(bytes(g.commitment))
          : g.kind === 'vault-threshold'
            ? accountPure.setVaultThresholdPayload(bytes(g.vault), BigInt(g.threshold))
            : g.kind === 'threshold'
              ? accountPure.setThresholdPayload(BigInt(g.threshold))
              : noPayloadFor(g.kind);
const recordOf = (digest: Uint8Array, vault: Uint8Array, salt: string) => ({
  chainId: hex(accountPure.proposalIdOf(digest, vault, bytes(salt))),
  digest: hex(digest),
  vault: hex(vault),
  salt,
  summary: 'the proposal'
});
const halfOf = (h: typeof half) => ({
  assetId: h.assetId,
  changeAmount: h.changeAmount,
  changeBatchDigest: h.changeBatchDigest
});
/* What the company's records account for when the run is raised: nothing on the chain beyond them. */
const RAISING = { period: '2026-9', knownRounds: [], knownLeaves: [], knownNonces: [] };
/* The deadline a raise's record carries, in seconds: after every clock these tests run on. */
const RAISE_BY = '4102444800';
const openedFor = (order: GovernedCallOrder): OpenedRound => {
  if (order.circuit === 'propose' && 'run' in order) {
    const r = order.run;
    return {
      raiseBy: RAISE_BY,
      ...recordOf(
        accountPure.runPayload(bytes(r.root), BigInt(r.payees), BigInt(r.opensAt), BigInt(r.closesAt)),
        bytes(r.vault),
        order.half.proposalSalt
      ),
      /* What the raising device sealed beside the salt, its head one this device checked. */
      vouched: { ...RUN_VOUCHED, checkedHere: true },
      half: halfOf(order.half),
      made: { ...RUN_MADE.made, raising: RAISING }
    };
  }
  if (order.circuit === 'propose') {
    const g = 'governance' in order ? order.governance : 'adoption' in order ? order.adoption : order.payKey;
    return {
      ...recordOf(payloadOf(g), accountPure.noVault(), order.half.proposalSalt),
      governance: g,
      half: halfOf(order.half),
      raiseBy: RAISE_BY
    };
  }
  if (order.circuit === 'removeSignerAndSetThreshold') {
    const g =
      order.threshold === '0'
        ? ({ kind: 'remove-signer', leaf: order.leaf, retirement: order.retirement } as const)
        : ({
            kind: 'remove-signer',
            leaf: order.leaf,
            threshold: order.threshold,
            retirement: order.retirement
          } as const);
    return { ...recordOf(payloadOf(g), accountPure.noVault(), order.proposalSalt), governance: g };
  }
  if (order.circuit === 'setThreshold') {
    const g = { kind: 'threshold', threshold: order.threshold } as const;
    return { ...recordOf(payloadOf(g), accountPure.noVault(), order.proposalSalt), governance: g };
  }
  if (order.circuit === 'setVaultThreshold') {
    const g = { kind: 'vault-threshold', vault: order.vault, threshold: order.threshold } as const;
    return { ...recordOf(payloadOf(g), accountPure.noVault(), order.proposalSalt), governance: g };
  }
  if (order.circuit === 'rotateCompanyKeys') {
    const g = { kind: 'pay-key', commitment: order.commitment } as const;
    return { ...recordOf(payloadOf(g), accountPure.noVault(), order.proposalSalt), governance: g };
  }
  /* A withdrawal names only the proposal: the honest case is the run the raise put on the chain. */
  if (order.circuit === 'cancel') {
    const { half: _h, raiseBy: _r, ...record } = openedFor(raise);
    return record;
  }
  if (order.circuit === 'adopt') {
    const g = { kind: 'adopt-vault', vault: order.vault } as const;
    return { ...recordOf(payloadOf(g), accountPure.noVault(), order.proposalSalt), governance: g };
  }
  if (order.circuit === 'approve' && order.of)
    return {
      ...recordOf(payloadOf(order.of.governance), accountPure.noVault(), order.of.proposalSalt),
      governance: order.of.governance
    };
  /*
   * An approval of a run is built only for what the device made again; here it
   * is the honest case, the run the order raised (`what-this-device-made.ts`).
   */
  const { half: _h, raiseBy: _r, ...record } = openedFor(raise);
  return { ...record, made: RUN_MADE.made };
};
type Input = Parameters<typeof buildGovernedCall>[1];
/* A raise is built while the chain does not hold the proposal yet; an approval while it does. */
const notYetRaised = () => anAccountLedger(aLedgerHolding('none', RUN_MADE));
const build = (deps: GovernedCallDeps, input: Omit<Input, 'opened'> & { opened?: OpenedRound }) =>
  buildGovernedCall(
    input.order.circuit === 'propose' && 'run' in input.order ? { ...deps, accountLedger: notYetRaised } : deps,
    { ...input, opened: input.opened ?? openedFor(input.order) }
  );

const depsWith = (
  log: string[],
  handed: CallHanded[],
  over: {
    build?: (asked: CallAsked) => Promise<CallBuilt>;
    prove?: () => Promise<{ serialize(): Uint8Array }>;
  } = {}
): GovernedCallDeps => ({
  ledger: Ledger,
  runtimeState: { deserialize: () => new ContractState() },
  contracts: new Proxy(aCallBuilder(handed, over.build), {
    get: (builder, name) => {
      log.push(`reached ${String(name)}`);
      return name === 'buildCall' ? builder.buildCall : undefined;
    }
  }),
  accountCompiled: 'COMPILED',
  network: 'undeployed',
  accountZkConfig: NO_KEY_FILES,
  accountPure,
  /* The chain holds every proposal asked about open. */
  accountLedger: () => anAccountLedger(aLedgerHolding('every proposal', RUN_MADE)),
  vaultDetails,
  prove:
    over.prove ??
    (async (u, circuit) => {
      /* UNPROVEN: the very transaction the builder answered, not one made anywhere else. */
      log.push(
        `proved ${handed.some((h) => h.built?.private.unprovenTx === u) ? 'UNPROVEN' : 'another'} for ${circuit}`
      );
      return { serialize: () => new Uint8Array([9, 9]) };
    }),
  random: (n) => new Uint8Array(n).fill(7)
});

describe('THE RECORD FOR ONE CALL', () => {
  it("A WALLET'S COIN SECRET KEY IS NEVER PART OF A RECORD THIS PAGE BUILDS: material or a record carrying an invitation is refused, and no record reads one", () => {
    const invite = { coinSecretKey: '9c'.repeat(32), addressSalt: '9d'.repeat(32) };
    for (const order of [
      raise,
      approve,
      {
        circuit: 'setThreshold',
        threshold: '2',
        proposal: 'ab'.repeat(32),
        proposalSalt: 'cd'.repeat(32)
      } as GovernedCallOrder
    ]) {
      const materialCarryingIt = { ...material, invite };
      const openedCarryingIt = { ...openedFor(order), invite };
      /* RED WHEN: a page's builder composes a record from material that carries the key a wallet takes an invited seat with. */
      expect(() => recordForOneCall(order, materialCarryingIt), order.circuit).toThrow(WalletKeyNotForAPage);
      expect(() => recordForOneCall(order, material, openedCarryingIt), order.circuit).toThrow(WalletKeyNotForAPage);
      /* RED WHEN: a record this page built answers a witness that asks it for an invitation, rather than refusing. */
      const r = recordForOneCall(order, material);
      expect(() => (r as { invite?: unknown }).invite, order.circuit).toThrow(WalletKeyNotForAPage);
      expect(Object.keys(r)).not.toContain('invite');
      /* RED WHEN: a copy of the record reads a field the call refuses. */
      expect(() => ({ ...r }), order.circuit).not.toThrow();
    }
  });

  it("a raise carries the signer's three and the whole account half, as bytes, and no membership path", () => {
    const r = recordForOneCall(raise, material);
    /* RED WHEN: any field is dropped or taken from the wrong source. */
    expect(r.secretKey).toEqual(bytes(material.signingSecret));
    expect(r.blinding).toEqual(bytes(material.blinding));
    expect(r.scope).toEqual(bytes(material.scope));
    expect(r.assetId).toEqual(bytes(half.assetId));
    expect(r.assetBlinding).toEqual(bytes(half.assetBlinding));
    expect(r.proposalSalt).toEqual(bytes(half.proposalSalt));
    expect(r.changeAmount).toBe(30000n);
    expect(r.changeBatchDigest).toEqual(bytes(half.changeBatchDigest));
    expect(r.pinnedPath).toBeNull();
    expect('pinAnyLeaf' in r).toBe(false);
  });

  it("an approval carries the signer's three, and every account field is a refusal that names itself", () => {
    const r = recordForOneCall(approve, material);
    expect(r.secretKey).toEqual(bytes(material.signingSecret));
    expect(r.scope).toEqual(bytes(material.scope));
    /* RED WHEN: an approval's record answers an account field with a value - a guess the circuit would prove against. */
    for (const field of ['assetBlinding', 'assetId', 'proposalSalt', 'changeAmount', 'changeBatchDigest'] as const) {
      expect(() => r[field]).toThrow(NotReadByAnApproval);
      expect(() => r[field]).toThrow(new RegExp(`"${field}"`, 'u'));
    }
  });

  it("a run's approval carries what the run opens to, and a change of the company's carries none", () => {
    const opened = openedFor(approve);
    const r = recordForOneCall(approve, material, opened);
    /* RED WHEN: a signer given rights, and not the whole company, can approve no run: the account cannot read its vault. */
    expect(r.runOpenings).toEqual({
      [opened.chainId]: { payload: bytes(opened.digest), vault: bytes(opened.vault), salt: bytes(opened.salt) }
    });
    const governance = { kind: 'threshold', threshold: '2' } as const;
    const change = recordForOneCall(approve, material, { ...opened, governance });
    expect(change.runOpenings).toBeUndefined();
  });

  it('KEY MATERIAL SAVED BEFORE SCOPES IS REFUSED BY NAME, AND AN EMPTY OR SHORT SCOPE WITH IT', () => {
    const { scope: _s, ...before } = material;
    /* RED WHEN: an absent scope is read as any value. */
    expect(() => recordForOneCall(raise, before)).toThrow(/written before vault scopes were recorded/u);
    expect(() => recordForOneCall(approve, { ...material, scope: '' })).toThrow(
      /written before vault scopes were recorded/u
    );
    expect(() => recordForOneCall(approve, { ...material, scope: '33'.repeat(31) })).toThrow(/is 31 bytes/u);
  });

  it('a raise whose account half is not thirty-two bytes, or whose amount is not a whole number, is refused', () => {
    for (const field of ['assetId', 'assetBlinding', 'proposalSalt', 'changeBatchDigest'] as const) {
      expect(() => recordForOneCall({ ...raise, half: { ...half, [field]: 'ab'.repeat(31) } }, material)).toThrow(
        /is not thirty-two bytes/u
      );
      expect(() => recordForOneCall({ ...raise, half: { ...half, [field]: 'AB'.repeat(32) } }, material)).toThrow(
        /is not thirty-two bytes/u
      );
    }
    expect(() => recordForOneCall({ ...raise, half: { ...half, changeAmount: '-1' } }, material)).toThrow(
      /not a whole number/u
    );
    expect(() => recordForOneCall({ ...raise, half: { ...half, changeAmount: '1.5' } }, material)).toThrow(
      /not a whole number/u
    );
  });
});

describe("THE CIRCUIT'S ARGUMENTS", () => {
  it("a raise is the merged circuit on its run branch, in the contract's order", () => {
    /* RED WHEN: the branch flag, the order or any value changes - the chain then holds another proposal, or none. */
    const head = new Uint8Array(32).fill(0x4e);
    expect(argumentsFor(raise, RAISE_BY, head)).toEqual([
      new Uint8Array(32),
      bytes(run.root),
      3n,
      100n,
      200n,
      0n,
      true,
      bytes(run.vault),
      4102444800n,
      head
    ]);
    /* RED WHEN: a raise is built without the record anchor's head it read, which the chain keeps with the proposal. */
    expect(() => argumentsFor(raise, RAISE_BY)).toThrow(/record anchor's head this raise is built over was not read/u);
    /* RED WHEN: the approvals the run's total needs are not carried into the call - the chain then holds another proposal. */
    expect(argumentsFor({ ...raise, run: { ...run, required: '3' } }, RAISE_BY, head)[5]).toBe(3n);
  });
  it('a raise carries the deadline read from its record as its last argument, and one with none is refused', () => {
    /* RED WHEN: a raise is built with no deadline, or with one the order rather than the record names. */
    expect(() => argumentsFor(raise)).toThrow(
      /time the chain takes its raise by is not known and it can never be raised/u
    );
    /* RED WHEN: the refusal of a record with no signed time names nothing the person can do to resolve it. */
    expect(() => argumentsFor(raise)).toThrow(
      /Write the change down again from a signer's device, which signs its record, and raise that one\.$/u
    );
    expect(() => argumentsFor(raise, '1.5')).toThrow(/not a whole number/u);
  });
  it("an approval is the proposal's identity and nothing else", () => {
    expect(argumentsFor(approve)).toEqual([bytes(approve.proposal)]);
  });
  it('a run with nobody in it, or a window that closes before it opens, is refused before anything is built', () => {
    expect(() => argumentsFor({ ...raise, run: { ...run, payees: '0' } })).toThrow(/at least one person/u);
    expect(() => argumentsFor({ ...raise, run: { ...run, opensAt: '200' } })).toThrow(/closes before it opens/u);
    expect(() => argumentsFor({ circuit: 'approve', proposal: 'zz' })).toThrow(/not thirty-two bytes/u);
  });
});

describe('ONE GOVERNED CALL', () => {
  it("reaches one call builder, hands it the record as a value with this account's state and the served parameters, and proves for the named circuit", async () => {
    const log: string[] = [];
    const handed: CallHanded[] = [];
    const out = await build(depsWith(log, handed), { account: ACCOUNT.toUpperCase(), order: raise, material, chain });
    expect(out.proven).toEqual(new Uint8Array([9, 9]));
    /* RED WHEN: any other entry point of the package is reached - one that reads or writes a private-state store among them. */
    expect(log).toEqual(['reached buildCall', 'proved UNPROVEN for propose']);
    const { asked, zkConfig } = handed[0]!;
    expect(zkConfig).toBe(NO_KEY_FILES);
    expect(asked.compiledContract).toBe('COMPILED');
    expect(asked.circuitId).toBe('propose');
    expect(asked.contractAddress).toBe(ACCOUNT);
    /* RED WHEN: the call is built on states other than the account's and the parameters served, or for another network. */
    expect(asked.read).toEqual({
      contract: new Uint8Array([1]),
      zswap: SPENDS_NO_COIN,
      parameters: new Uint8Array([2])
    });
    expect(asked.network).toBe('undeployed');
    /* RED WHEN: the call is given a store and a key rather than the record, or reads any contract but the account. */
    expect(Object.keys(asked).sort()).toEqual([
      'args',
      'circuitId',
      'coinPublicKey',
      'compiledContract',
      'contractAddress',
      'initialPrivateState',
      'network',
      'read'
    ]);
    expect(asked.args).toEqual(argumentsFor(raise, RAISE_BY, ZERO_32));
  });

  it("OVERWRITES THE SIGNER'S THREE WHEN THE CALL IS DONE, AND WHEN THE PROOF FAILS", async () => {
    const handed: CallHanded[] = [];
    await build(depsWith([], handed), { account: ACCOUNT, order: approve, material, chain });
    await expect(
      build(
        depsWith([], handed, {
          prove: async () => {
            throw new Error('prover gave up');
          }
        }),
        { account: ACCOUNT, order: raise, material, chain }
      )
    ).rejects.toThrow('prover gave up');
    /* RED WHEN: a record keeps the signer's key after its one call. */
    for (const { asked } of handed)
      for (const field of ['secretKey', 'blinding', 'scope'])
        expect(fieldHandedIn(asked, field), field).toEqual(new Uint8Array(32));
    /* The account half is not the signer's, and is left as it was. */
    expect(fieldHandedIn(handed[1]!.asked, 'proposalSalt')).toEqual(bytes(half.proposalSalt));
  });

  it('EACH CALL IS COMPOSED FROM ITS OWN ORDER: what one call left in its record is never what the next one starts from', async () => {
    const handed: CallHanded[] = [];
    const saltsAtTheStart: string[] = [];
    const deps = depsWith([], handed, {
      /*
       * A call builder that scribbles over the salt of the record it was handed, as a
       * write into a shared record would, after noting the salt the call started with.
       */
      build: async (asked) => {
        if (asked.circuitId === 'propose') {
          const salt = fieldHandedIn(asked, 'proposalSalt');
          if (!(salt instanceof Uint8Array)) throw new Error('a raise was handed a record without its salt');
          saltsAtTheStart.push(hex(salt));
          /* The record is frozen, so the scribble lands in its bytes, which are the record's own. */
          salt.fill(0xee);
        }
        return builtUnchanged(asked);
      }
    });
    /* A second run, raised with a fresh salt of its own. */
    const vouched = { head: RUN_VOUCHED.head, r: 'bb'.repeat(32) as Hex, checkedHere: true };
    const salt = hex(accountPure.retrySaltOf(new Uint8Array(32), bytes(vouchedFreshOf(vouched.head, vouched.r))));
    const second = { ...raise, half: { ...half, proposalSalt: salt }, proposal: idOf(run, salt) };
    for (const order of [raise, approve, second, approve]) {
      const opened =
        order === second ? { ...openedFor(second), vouched, made: { ...RUN_MADE.made, raising: RAISING } } : undefined;
      await build(deps, { account: ACCOUNT, order, material, chain, ...(opened === undefined ? {} : { opened }) });
    }
    /* RED WHEN: a record is kept between calls - the second raise then starts from what the first left behind. */
    expect(saltsAtTheStart).toEqual([half.proposalSalt, salt]);
    expect(new Set(handed.map((h) => h.asked.initialPrivateState)).size).toBe(4);
  });

  it('A CALL THAT CHANGED THE RECORD IT WAS HANDED IS REFUSED BEFORE IT IS PROVED, because nothing here would keep the change', async () => {
    const log: string[] = [];
    const deps = depsWith(log, [], {
      build: async (asked) => {
        const unchanged = builtUnchanged(asked);
        return { private: { ...unchanged.private, nextPrivateState: { ...recordHandedIn(asked) } } };
      }
    });
    /* RED WHEN: a changed record is let through - a circuit's write would then be dropped without a word. */
    await expect(build(deps, { account: ACCOUNT, order: raise, material, chain })).rejects.toThrow(
      RecordChangedByTheCall
    );
    expect(log.filter((l) => l.startsWith('proved'))).toEqual([]);
  });

  it("A WITNESS'S OWN REFUSAL IS BROUGHT UP FROM UNDER THE GENERIC FAILURE, and anything else is left as it was", async () => {
    const wrapped = Object.assign(new Error("Error executing circuit 'propose'"), {
      _tag: 'ContractRuntimeError',
      cause: new Error('you are not a signer on this account')
    });
    const refused = await build(
      depsWith([], [], {
        build: async () => {
          throw wrapped;
        }
      }),
      { account: ACCOUNT, order: raise, material, chain }
    ).catch((e) => e);
    expect(refused).toBeInstanceOf(CallNotBuilt);
    expect(refused.message).toBe(
      'this proposal could not be built on this device: you are not a signer on this account. Nothing was proved or sent.'
    );
    expect(refused.cause).toBe(wrapped);
    const plain = new Error('something else');
    await expect(
      build(
        depsWith([], [], {
          build: async () => {
            throw plain;
          }
        }),
        { account: ACCOUNT, order: approve, material, chain }
      )
    ).rejects.toBe(plain);
  });

  it('A RAISE WHOSE RUN AND SALT DO NOT MAKE THE IDENTITY THE COMPANY WROTE DOWN IS NOT BUILT', async () => {
    for (const order of [
      { ...raise, proposal: 'ab'.repeat(32) },
      { ...raise, half: { ...half, proposalSalt: 'bb'.repeat(32) } },
      { ...raise, run: { ...run, vault: 'ba'.repeat(32) } },
      { ...raise, run: { ...run, closesAt: '201' } }
    ] as GovernedCallOrder[]) {
      const log: string[] = [];
      /* RED WHEN: the device proves a proposal the service's record does not describe. */
      expect(() => refuseARaiseThatIsNotTheRecordedOne({ accountPure }, order)).toThrow(
        /not the one the company wrote down/u
      );
      /* And against the record the device opened, which now refuses it first, by name. */
      await expect(
        build(depsWith(log, []), { account: ACCOUNT, order, material, chain, opened: openedFor(raise) })
      ).rejects.toThrow(/does not match the company's own record of this proposal/u);
      expect(log).toEqual([]);
    }
    /* The identity is compared however it is spelled. */
    await build(depsWith([], []), {
      account: ACCOUNT,
      order: { ...raise, proposal: raise.proposal.toUpperCase() },
      material,
      chain
    });
  });

  it('A RUN IS RAISED ONLY AS THIS DEVICE BUILT IT AGAIN, AND ONLY WHILE THE CHAIN DOES NOT HOLD IT YET', async () => {
    const opened = openedFor(raise);
    const otherAmounts = {
      ...RUN_MADE.made,
      facts: RUN_MADE.made.facts.map((f, i) => (i === 0 ? { ...f, amount: f.amount + 1n } : f)),
      raising: RAISING
    };
    const holdingIt = () => anAccountLedger(aLedgerHolding('every proposal', RUN_MADE));
    for (const [deps, made, says] of [
      [depsWith([], []), undefined, /did not rebuild what this proposal pays/u],
      [depsWith([], []), otherAmounts, /not what this device rebuilt/u],
      [depsWith([], []), { ...RUN_MADE.made }, /did not read what the company's records account for on the chain/u]
    ] as const) {
      const log: string[] = [];
      const { made: _m, ...withoutMade } = opened;
      /* RED WHEN: the raise of a run is proved without the run built again here, built from other amounts, or without the chain's check. */
      await expect(
        build(
          { ...deps, contracts: depsWith(log, []).contracts },
          {
            account: ACCOUNT,
            order: raise,
            material,
            chain,
            opened: made === undefined ? withoutMade : { ...withoutMade, made }
          }
        )
      ).rejects.toThrow(says);
      expect(log).toEqual([]);
    }
    {
      const log: string[] = [];
      const zero = { ...opened, half: { ...opened.half!, changeAmount: '0' }, made: otherAmounts };
      /* RED WHEN: a payroll raise whose filer sealed a change of 0 is proved without the run built again here. */
      await expect(
        build(
          { ...depsWith([], []), contracts: depsWith(log, []).contracts },
          {
            account: ACCOUNT,
            order: { ...raise, half: { ...raise.half, changeAmount: '0' } },
            material,
            chain,
            opened: zero
          }
        )
      ).rejects.toThrow(/not what this device rebuilt/u);
      expect(log).toEqual([]);
    }
    /* RED WHEN: a raise is proved for a proposal the chain already holds open. */
    await expect(
      buildGovernedCall(
        { ...depsWith([], []), accountLedger: holdingIt },
        { account: ACCOUNT, order: raise, material, chain, opened }
      )
    ).rejects.toThrow(/already holds this proposal open/u);
  });

  it('THE RECORD IS FROZEN FOR THE CALL: a circuit that writes into it fails there', async () => {
    const refused = await build(
      depsWith([], [], {
        build: async (asked) => {
          Object.assign(recordHandedIn(asked), { proposalSalt: new Uint8Array(32) });
          return builtUnchanged(asked);
        }
      }),
      { account: ACCOUNT, order: raise, material, chain }
    ).catch((e) => e);
    /* RED WHEN: a write into the record in place goes through unnoticed. */
    expect(refused).toBeInstanceOf(TypeError);
  });

  it('ONLY A RAISE, AN APPROVAL, A WITHDRAWAL, A SEAT, A THRESHOLD, AN ADOPTION OR THE PAY-RECORD KEY SEALED, ONLY FOR AN ACCOUNT ADDRESS, AND NOTHING IS BUILT OTHERWISE', async () => {
    for (const circuit of ['closeDeadProposal', 'recordPayment', 'holdRun', 'retireVault', 'toString']) {
      const log: string[] = [];
      /* RED WHEN: a circuit a device does not govern here - or one open to anybody - is built with a signer's record. */
      await expect(
        build(depsWith(log, []), {
          account: ACCOUNT,
          // @ts-expect-error a circuit no order names, as an order from elsewhere may carry
          order: { circuit, proposal: 'aa'.repeat(32) },
          material,
          chain
        })
      ).rejects.toThrow(
        /raises, approves and withdraws proposals, seats signers, changes the company's or a vault's threshold, adopts a vault, seals and changes the pay-record key and sets a vault's spending policy/u
      );
      expect(log).toEqual([]);
    }
    const log: string[] = [];
    /* RED WHEN: an account that is not a contract address is refused by anything but the runtime's address check, or after building. */
    const notAnAccount = build(depsWith(log, []), { account: 'c0'.repeat(31), order: approve, material, chain });
    await expect(notAnAccount).rejects.toThrow(CompactError);
    await expect(notAnAccount).rejects.toThrow(/^Value (?:c0){31} is not a contract address$/u);
    expect(log).toEqual([]);
    const { scope: _s, ...before } = material;
    await expect(
      build(depsWith(log, []), { account: ACCOUNT, order: approve, material: before, chain })
    ).rejects.toThrow(/written before vault scopes were recorded/u);
    expect(log).toEqual([]);
  });
});

/* ── SEATING A SIGNER AND CHANGING THE THRESHOLD, FROM THE DEVICE ───────────── */

const LEAF = 'ab'.repeat(32);
const SALT = 'cd'.repeat(32);
const RETIREMENT = '5e'.repeat(32);
const hexOf = (b: Uint8Array) => Buffer.from(b).toString('hex');
/* The address a person is invited at, and the rights their seat will carry. */
const ADDRESS = 'ad'.repeat(32);
const RIGHTS = '5c'.repeat(32);
const seatRoundId = (address: string, salt: string) =>
  hexOf(
    accountPure.proposalIdOf(
      accountPure.signerInvitePayload(bytes(address), bytes(RIGHTS), 0n),
      accountPure.noVault(),
      bytes(salt)
    )
  );
const thresholdRoundId = (t: bigint, salt: string) =>
  hexOf(accountPure.proposalIdOf(accountPure.setThresholdPayload(t), accountPure.noVault(), bytes(salt)));
const seatRaise: GovernedCallOrder = {
  circuit: 'propose',
  governance: { kind: 'add-signer', address: ADDRESS, scope: RIGHTS },
  half: { ...half, proposalSalt: SALT, changeAmount: '0' },
  proposal: seatRoundId(ADDRESS, SALT)
};
const removalId = hexOf(
  accountPure.proposalIdOf(
    accountPure.removeAndSetThresholdPayload(bytes(LEAF), 0n, bytes(RETIREMENT)),
    accountPure.noVault(),
    bytes(SALT)
  )
);
const removeIt: GovernedCallOrder = {
  circuit: 'removeSignerAndSetThreshold',
  leaf: LEAF,
  threshold: '0',
  retirement: RETIREMENT,
  proposal: removalId,
  proposalSalt: SALT,
  removing: true
};
const setIt: GovernedCallOrder = {
  circuit: 'setThreshold',
  threshold: '2',
  proposal: thresholdRoundId(2n, SALT),
  proposalSalt: SALT
};

describe('A SEAT AND A THRESHOLD, BUILT ON THE DEVICE', () => {
  it("a governance raise is the merged circuit on its governance branch, with the contract's own payload for the address invited and its own no-vault", async () => {
    const handed: CallHanded[] = [];
    await build(depsWith([], handed), { account: ACCOUNT, order: seatRaise, material, chain });
    /* RED WHEN: the branch flag, the payload or the vault is not the governance round the invitation makes. */
    expect(handed[0]!.asked.args).toEqual([
      accountPure.signerInvitePayload(bytes(ADDRESS), bytes(RIGHTS), 0n),
      new Uint8Array(32),
      0n,
      0n,
      0n,
      0n,
      false,
      accountPure.noVault(),
      BigInt(RAISE_BY),
      ZERO_32
    ]);
    expect(handed[0]!.asked.circuitId).toBe('propose');
  });

  it('a removal is removeSignerAndSetThreshold keeping the threshold, for the leaf named and the proposal its removal payload makes', async () => {
    const handed: CallHanded[] = [];
    await build(depsWith([], handed), { account: ACCOUNT, order: removeIt, material, chain });
    /* RED WHEN: a removal is built for another leaf or round, or names a threshold other than the 0 that keeps the one in force. */
    expect(handed[0]!.asked.args).toEqual([bytes(LEAF), 0n, bytes(RETIREMENT), bytes(removalId)]);
    expect(handed[0]!.asked.circuitId).toBe('removeSignerAndSetThreshold');
    /* RED WHEN: a removal is built for a proposal that invites somebody. */
    expect(() =>
      refuseARaiseThatIsNotTheRecordedOne({ accountPure }, { ...removeIt, proposal: seatRoundId(ADDRESS, SALT) })
    ).toThrow(/not the one the company wrote down|not for this change/u);
    /* RED WHEN: a removal is carried out from a proposal this device opened as an invitation. */
    await expect(
      build(depsWith([], []), { account: ACCOUNT, order: removeIt, material, chain, opened: openedFor(seatRaise) })
    ).rejects.toThrow(/does not match the company's own record of this proposal/u);
  });

  it("a seat raised with a new threshold is raised on that threshold's payload, and one larger than the account stores is never built", () => {
    const at = (threshold?: string) =>
      identityOfAChange(
        { accountPure },
        { kind: 'add-signer', address: ADDRESS, scope: RIGHTS, ...(threshold === undefined ? {} : { threshold }) },
        SALT
      ).chainId;
    /* RED WHEN: the threshold an invitation sets is left out of its proposal's payload, so the seat could be taken at a number nobody approved. */
    expect(at('3')).toBe(
      hexOf(
        accountPure.proposalIdOf(
          accountPure.signerInvitePayload(bytes(ADDRESS), bytes(RIGHTS), 3n),
          accountPure.noVault(),
          bytes(SALT)
        )
      )
    );
    expect(at('3')).not.toBe(at());
    /* None and 0 both keep the threshold in force: the same proposal. */
    expect(at('0')).toBe(at());
    expect(at('18446744073709551615')).toMatch(HEX64);
    /* RED WHEN: a threshold larger than the account's Uint<64> is built into a payload the chain could never take. */
    expect(() => at('18446744073709551616')).toThrow(/larger than the account can store/u);
  });

  it('A REMOVAL IS RAISED PASSING THE HEAD THE CHAIN HOLDS AS IT IS BUILT, AS EVERY RAISE IS', async () => {
    const raiseIt: GovernedCallOrder = {
      circuit: 'propose',
      governance: { kind: 'remove-signer', leaf: LEAF, retirement: RETIREMENT },
      half: { ...half, proposalSalt: SALT, changeAmount: '0' },
      proposal: removalId
    };
    const handed: CallHanded[] = [];
    const deps = depsWith([], handed);
    await build(deps, {
      account: ACCOUNT,
      order: raiseIt,
      material,
      chain,
      opened: { ...openedFor(raiseIt), retirement: { threshold: 1 } }
    });
    /* RED WHEN: a removal passes any head but the chain's: its boundary is worked out at the end of its raise's block. */
    expect(handed[0]?.asked.args?.at(-1)).toEqual(bytes(anchorHeadIn(deps, chain.accountState)));
  });

  it("a removal raised with a new threshold is raised on that threshold's payload and carried out with it, and with no other", async () => {
    const withTwo = hexOf(
      accountPure.proposalIdOf(
        accountPure.removeAndSetThresholdPayload(bytes(LEAF), 2n, bytes(RETIREMENT)),
        accountPure.noVault(),
        bytes(SALT)
      )
    );
    const raiseIt: GovernedCallOrder = {
      circuit: 'propose',
      governance: { kind: 'remove-signer', leaf: LEAF, threshold: '2', retirement: RETIREMENT },
      half: { ...half, proposalSalt: SALT, changeAmount: '0' },
      proposal: withTwo
    };
    /* RED WHEN: the raise is proved on a payload that keeps the threshold instead of the one the removal names. */
    expect(() => refuseARaiseThatIsNotTheRecordedOne({ accountPure }, raiseIt)).not.toThrow();
    const carry: GovernedCallOrder = { ...removeIt, threshold: '2', proposal: withTwo };
    const handed: CallHanded[] = [];
    await build(depsWith([], handed), { account: ACCOUNT, order: carry, material, chain, opened: openedFor(raiseIt) });
    /* RED WHEN: a removal raised with a threshold cannot be carried out with that threshold. */
    expect(handed[0]!.asked.args).toEqual([bytes(LEAF), 2n, bytes(RETIREMENT), bytes(withTwo)]);
    for (const other of ['0', '3']) {
      /* RED WHEN: a removal raised with one threshold is carried out with another, or with the one in force kept. */
      await expect(
        build(depsWith([], []), {
          account: ACCOUNT,
          order: { ...carry, threshold: other },
          material,
          chain,
          opened: openedFor(raiseIt)
        })
      ).rejects.toThrow(/does not match the company's own record of this proposal/u);
    }
    /* RED WHEN: a removal is carried out naming a retirement other than the one its approvers proved. */
    await expect(
      build(depsWith([], []), {
        account: ACCOUNT,
        order: { ...carry, retirement: '6f'.repeat(32) },
        material,
        chain,
        opened: openedFor(raiseIt)
      })
    ).rejects.toThrow(/does not match the company's own record of this proposal/u);
  });

  it('a threshold change is setThreshold with the number and the proposal', async () => {
    const handed: CallHanded[] = [];
    await build(depsWith([], handed), { account: ACCOUNT, order: setIt, material, chain });
    expect(handed[0]!.asked.args).toEqual([2n, bytes(thresholdRoundId(2n, SALT))]);
    await expect(
      build(depsWith([], []), {
        account: ACCOUNT,
        order: { ...setIt, threshold: '0', proposal: thresholdRoundId(0n, SALT) } as GovernedCallOrder,
        material,
        chain
      })
    ).rejects.toThrow(/at least one/u);
  });

  it("A REMOVAL OR A THRESHOLD CHANGE READS THE PROPOSAL'S SALT AND NO OTHER ACCOUNT FIELD", () => {
    for (const order of [removeIt, setIt]) {
      const r = recordForOneCall(order, material);
      /* RED WHEN: the salt the proposal's identity is recomputed from is not the one handed over. */
      expect(r.proposalSalt).toEqual(bytes(SALT));
      for (const field of ['assetBlinding', 'assetId', 'changeAmount', 'changeBatchDigest'] as const) {
        expect(() => r[field]).toThrow(NotReadByAnApproval);
      }
    }
  });

  it("A REMOVAL OF ANOTHER LEAF, A THRESHOLD OTHER THAN THE PROPOSAL'S, OR A RAISE WHOSE CHANGE IS NOT THE RECORDED ONE, IS NOT BUILT", async () => {
    for (const order of [
      { ...removeIt, leaf: 'ef'.repeat(32) },
      { ...removeIt, proposalSalt: 'ee'.repeat(32) },
      { ...removeIt, threshold: '2' },
      { ...setIt, threshold: '3' },
      { ...seatRaise, governance: { kind: 'add-signer', address: 'ef'.repeat(32), scope: RIGHTS } },
      { ...seatRaise, governance: { kind: 'add-signer', address: ADDRESS, scope: 'ef'.repeat(32) } },
      { ...seatRaise, governance: { kind: 'threshold', threshold: '2' } }
    ] as GovernedCallOrder[]) {
      const log: string[] = [];
      /* RED WHEN: a round approved for one change can carry out another, or a raise proves a change nobody wrote down. */
      expect(() => refuseARaiseThatIsNotTheRecordedOne({ accountPure }, order)).toThrow(
        /not the one the company wrote down|not for this change/u
      );
      const base =
        order.circuit === 'removeSignerAndSetThreshold'
          ? removeIt
          : order.circuit === 'setThreshold'
            ? setIt
            : seatRaise;
      await expect(
        build(depsWith(log, []), { account: ACCOUNT, order, material, chain, opened: openedFor(base) })
      ).rejects.toThrow(/does not match the company's own record of this proposal/u);
      expect(log).toEqual([]);
    }
  });

  it('a governance round that is neither a seat nor a threshold is not built', async () => {
    const log: string[] = [];
    await expect(
      build(depsWith(log, []), {
        account: ACCOUNT,
        // @ts-expect-error a round of a kind no order names, as an order from elsewhere may carry
        order: { ...seatRaise, governance: { kind: 'rotate-signer', leaf: LEAF } },
        material,
        chain,
        opened: openedFor(seatRaise)
      })
    ).rejects.toThrow(/neither a seat nor a threshold/u);
    expect(log).toEqual([]);
  });
});

describe('AN APPROVAL OF A SEAT OR A THRESHOLD IS BOUND TO THE CHANGE ASKED FOR', () => {
  it('is built when the change and its salt make the proposal named, and refused when they do not', async () => {
    const id = seatRoundId(ADDRESS, SALT);
    const bound: GovernedCallOrder = {
      circuit: 'approve',
      proposal: id,
      of: { governance: { kind: 'add-signer', address: ADDRESS, scope: RIGHTS }, proposalSalt: SALT }
    };
    const handed: CallHanded[] = [];
    await build(depsWith([], handed), { account: ACCOUNT, order: bound, material, chain });
    expect(handed[0]!.asked.args).toEqual([bytes(id)]);
    for (const order of [
      {
        ...bound,
        of: { governance: { kind: 'add-signer', address: 'ef'.repeat(32), scope: RIGHTS }, proposalSalt: SALT }
      },
      {
        ...bound,
        of: { governance: { kind: 'add-signer', address: ADDRESS, scope: 'ef'.repeat(32) }, proposalSalt: SALT }
      },
      { ...bound, of: { governance: { kind: 'threshold', threshold: '1' }, proposalSalt: SALT } },
      {
        ...bound,
        of: { governance: { kind: 'add-signer', address: ADDRESS, scope: RIGHTS }, proposalSalt: 'ee'.repeat(32) }
      }
    ] as GovernedCallOrder[]) {
      const log: string[] = [];
      /* RED WHEN: a device approves a proposal for a change other than the one it was asked to approve. */
      expect(() => refuseARaiseThatIsNotTheRecordedOne({ accountPure }, order)).toThrow(
        /not for the change asked for here/u
      );
      await expect(
        build(depsWith(log, []), { account: ACCOUNT, order, material, chain, opened: openedFor(bound) })
      ).rejects.toThrow(/does not match the company's own record of this proposal/u);
      expect(log).toEqual([]);
    }
  });
});

describe('ADOPTING A NEW VAULT FROM THE DEVICE THAT CREATED IT', () => {
  const VAULT = 'ab'.repeat(32);
  const salt = '66'.repeat(32);
  const id = hex(
    accountPure.proposalIdOf(accountPure.adoptVaultPayload(bytes(VAULT)), accountPure.noVault(), bytes(salt))
  );
  const adopt: GovernedCallOrder = { circuit: 'adopt', vault: VAULT, proposal: id, proposalSalt: salt };

  it('IS BUILT WITH THE VAULT AND THE PROPOSAL, AND THE SALT ITS IDENTITY WAS MADE WITH, AND NOTHING ELSE', async () => {
    const log: string[] = [];
    const handed: CallHanded[] = [];
    await build(depsWith(log, handed), { account: ACCOUNT, order: adopt, material, chain });
    expect(handed[0]!.asked.circuitId).toBe('adopt');
    /* RED WHEN: the adoption is built for another vault or proposal than the one approved. */
    expect(handed[0]!.asked.args).toEqual([bytes(VAULT), bytes(id)]);
    expect(fieldHandedIn(handed[0]!.asked, 'proposalSalt')).toEqual(bytes(salt));
    expect(() => fieldHandedIn(handed[0]!.asked, 'assetId')).toThrow(NotReadByAnApproval);
  });

  it('REFUSES AN ADOPTION OF ANOTHER VAULT THAN THE PROPOSAL NAMES, BEFORE ANYTHING IS BUILT', async () => {
    const log: string[] = [];
    const other = { ...adopt, vault: 'cd'.repeat(32) } as GovernedCallOrder;
    /* RED WHEN: an approved adoption of one vault carries out the adoption of another. */
    await expect(
      build(depsWith(log, []), { account: ACCOUNT, order: other, material, chain, opened: openedFor(adopt) })
    ).rejects.toThrow(/vault being adopted/);
    expect(() => refuseARaiseThatIsNotTheRecordedOne({ accountPure }, other)).toThrow(/another identity/);
    expect(log).toEqual([]);
  });

  it("A RAISE OF THE ADOPTION ROUND COMMITS TO THE CONTRACT'S OWN PAYLOAD FOR THAT VAULT", async () => {
    const handed: CallHanded[] = [];
    const g = { kind: 'adopt-vault', vault: VAULT } as const;
    const raiseIt: GovernedCallOrder = {
      circuit: 'propose',
      adoption: g,
      half: { ...half, proposalSalt: salt },
      proposal: id
    };
    await build(depsWith([], handed), { account: ACCOUNT, order: raiseIt, material, chain });
    /* RED WHEN: the proposal raised is not the adoption of this vault, under no vault. */
    expect(handed[0]!.asked.args?.[0]).toEqual(accountPure.adoptVaultPayload(bytes(VAULT)));
    expect(handed[0]!.asked.args?.[7]).toEqual(accountPure.noVault());
  });
});

describe("A ROUND OVER A PAY-RECORD KEY'S COMMITMENT, FROM A SIGNER'S DEVICE", () => {
  const COMMITMENT = 'ef'.repeat(32);
  const salt = '6a'.repeat(32);
  const id = hex(
    accountPure.proposalIdOf(accountPure.payKeyPayload(bytes(COMMITMENT)), accountPure.noVault(), bytes(salt))
  );

  it("A RAISE OF THE PROPOSAL COMMITS TO THE CONTRACT'S OWN PAYLOAD FOR THAT COMMITMENT, AND AN APPROVAL IS OF THAT PROPOSAL", async () => {
    const handed: CallHanded[] = [];
    const g = { kind: 'pay-key', commitment: COMMITMENT } as const;
    const raiseIt: GovernedCallOrder = {
      circuit: 'propose',
      payKey: g,
      half: { ...half, proposalSalt: salt },
      proposal: id
    };
    await build(depsWith([], handed), { account: ACCOUNT, order: raiseIt, material, chain });
    /* RED WHEN: the proposal raised is not the commitment to this key, under no vault. */
    expect(handed[0]!.asked.args?.[0]).toEqual(accountPure.payKeyPayload(bytes(COMMITMENT)));
    expect(handed[0]!.asked.args?.[7]).toEqual(accountPure.noVault());
    const approveIt: GovernedCallOrder = {
      circuit: 'approve',
      proposal: id,
      of: { governance: g, proposalSalt: salt }
    };
    await build(depsWith([], handed), { account: ACCOUNT, order: approveIt, material, chain });
    expect(handed[1]!.asked.args).toEqual([bytes(id)]);
    /* RED WHEN: an approval this device's own record says is for one key is built when the service names another. */
    await expect(
      build(depsWith([], []), {
        account: ACCOUNT,
        order: {
          ...approveIt,
          of: { governance: { kind: 'pay-key', commitment: 'cd'.repeat(32) }, proposalSalt: salt }
        } as GovernedCallOrder,
        material,
        chain,
        opened: openedFor(approveIt)
      })
    ).rejects.toThrow(/company's pay-record key/);
    /* RED WHEN: an approval of the proposal for one key passes as the approval of the proposal for another. */
    expect(() =>
      refuseARaiseThatIsNotTheRecordedOne({ accountPure }, {
        ...approveIt,
        of: { governance: { kind: 'pay-key', commitment: 'cd'.repeat(32) }, proposalSalt: salt }
      } as GovernedCallOrder)
    ).toThrow(/not for the change asked for here/);
  });

  it('THE CHANGE IS CARRIED OUT WITH THE NEW KEY AT THE EPOCH AFTER THE CHAINS NEWEST, AND THE KEY IN FORCE AT THE NEWEST', async () => {
    const inForce = '3c'.repeat(31) + '00';
    const key = '4d'.repeat(31) + '00';
    const commitment = hex(accountPure.payKeyCommitmentOf(bytes(key)));
    const proposal = hex(
      accountPure.proposalIdOf(accountPure.payKeyPayload(bytes(commitment)), accountPure.noVault(), bytes(salt))
    );
    const carry: GovernedCallOrder = {
      circuit: 'rotateCompanyKeys',
      commitment,
      proposal,
      proposalSalt: salt,
      previousPayKey: inForce,
      payKey: key
    };
    const atEpochOne = {
      ...depsWith([], []),
      accountLedger: () =>
        anAccountLedger({
          proposals: { member: () => true },
          signerRoles: { member: () => false },
          payKeyEpochs: payKeyEpochsOf(['a1'.repeat(32), hex(accountPure.payKeyCommitmentOf(bytes(inForce)))])
        })
    };
    const handed: CallHanded[] = [];
    await build(
      { ...atEpochOne, contracts: depsWith([], handed).contracts },
      { account: ACCOUNT, order: carry, material, chain }
    );
    /* RED WHEN: the change is carried out under another commitment or proposal than the approved one. */
    expect(handed[0]!.asked.args).toEqual([bytes(commitment), bytes(proposal)]);
    const record = recordHandedIn(handed[0]!.asked);
    /* RED WHEN: the keys are answered at other epochs than the chain's newest and the next, so the account cannot mask the one in force. */
    expect(Reflect.get(record, 'payKeys')).toEqual({ '1': bytes(inForce), '2': bytes(key) });
    expect(Reflect.get(record, 'proposalSalt')).toEqual(bytes(salt));
    /* RED WHEN: a new key that does not make the approved commitment is carried out. */
    await expect(
      build(atEpochOne, {
        account: ACCOUNT,
        order: { ...carry, payKey: '5e'.repeat(31) + '00' } as GovernedCallOrder,
        material,
        chain,
        opened: openedFor(carry)
      })
    ).rejects.toThrow(/company's pay-record key/);
  });
});

describe("A VAULT'S OWN APPROVALS NEEDED, AND A WITHDRAWAL, BUILT ON THE DEVICE", () => {
  const VAULT = 'b1'.repeat(32);
  const vaultChange = { kind: 'vault-threshold', vault: VAULT, threshold: '2' } as const;
  const vaultRoundId = (vault: string, t: bigint, salt: string) =>
    hexOf(
      accountPure.proposalIdOf(
        accountPure.setVaultThresholdPayload(bytes(vault), t),
        accountPure.noVault(),
        bytes(salt)
      )
    );
  const setTheVault: GovernedCallOrder = {
    circuit: 'setVaultThreshold',
    vault: VAULT,
    threshold: '2',
    proposal: vaultRoundId(VAULT, 2n, SALT),
    proposalSalt: SALT
  };
  const withdraw: GovernedCallOrder = { circuit: 'cancel', proposal: idOf(run, half.proposalSalt) };

  it("a vault's change is setVaultThreshold with the vault, the number and the proposal, and reads only the proposal's salt", async () => {
    const handed: CallHanded[] = [];
    await build(depsWith([], handed), { account: ACCOUNT, order: setTheVault, material, chain });
    /* RED WHEN: the vault's change is built for another vault, another number or another proposal, or in another order. */
    expect(handed[0]!.asked.args).toEqual([bytes(VAULT), 2n, bytes(vaultRoundId(VAULT, 2n, SALT))]);
    expect(handed[0]!.asked.circuitId).toBe('setVaultThreshold');
    const r = recordForOneCall(setTheVault, material);
    expect(r.proposalSalt).toEqual(bytes(SALT));
    expect(() => r.assetBlinding).toThrow(NotReadByAnApproval);
  });

  it("A VAULT'S CHANGE FOR ANOTHER VAULT OR ANOTHER NUMBER THAN THE PROPOSAL'S IS NOT BUILT", async () => {
    for (const order of [
      { ...setTheVault, vault: 'b2'.repeat(32) },
      { ...setTheVault, threshold: '3' },
      { ...setTheVault, proposalSalt: 'ee'.repeat(32) }
    ] as GovernedCallOrder[]) {
      const log: string[] = [];
      /* RED WHEN: a proposal approved for one vault's approvals carries out another's, or another number. */
      expect(() => refuseARaiseThatIsNotTheRecordedOne({ accountPure }, order)).toThrow(/not for this change/u);
      await expect(
        build(depsWith(log, []), { account: ACCOUNT, order, material, chain, opened: openedFor(setTheVault) })
      ).rejects.toThrow(/does not match the company's own record of this proposal/u);
      expect(log).toEqual([]);
    }
  });

  it("a withdrawal is cancel with the proposal's identity alone, and only for the proposal this device opened", async () => {
    const handed: CallHanded[] = [];
    await build(depsWith([], handed), { account: ACCOUNT, order: withdraw, material, chain });
    expect(handed[0]!.asked.args).toEqual([bytes(idOf(run, half.proposalSalt))]);
    expect(handed[0]!.asked.circuitId).toBe('cancel');
    const log: string[] = [];
    /* RED WHEN: a device withdraws whatever proposal it is handed rather than the one it opened. */
    await expect(
      build(depsWith(log, []), {
        account: ACCOUNT,
        order: { circuit: 'cancel', proposal: 'dd'.repeat(32) },
        material,
        chain,
        opened: openedFor(withdraw)
      })
    ).rejects.toThrow(/does not match the company's own record of this proposal/u);
    expect(log).toEqual([]);
  });

  it("A CHANGE'S IDENTITY IS THE ONE THE CONTRACT'S OWN FUNCTIONS MAKE FROM ITS PAYLOAD AND SALT, UNDER NO VAULT", () => {
    const id = identityOfAChange({ accountPure }, vaultChange, SALT);
    /* RED WHEN: a device files a proposal under an identity the chain will not compute for the same change. */
    expect(id).toEqual({
      digest: hexOf(accountPure.setVaultThresholdPayload(bytes(VAULT), 2n)),
      chainId: vaultRoundId(VAULT, 2n, SALT),
      noVault: hexOf(accountPure.noVault())
    });
    expect(identityOfAChange({ accountPure }, vaultChange, 'ee'.repeat(32)).chainId).not.toBe(id.chainId);
    expect(identityOfAChange({ accountPure }, { kind: 'threshold', threshold: '2' }, SALT).chainId).toBe(
      thresholdRoundId(2n, SALT)
    );
    /* A device not given the function for a vault's change makes no identity for one. */
    const { setVaultThresholdPayload: _gone, ...without } = accountPure;
    expect(() => identityOfAChange({ accountPure: without }, vaultChange, SALT)).toThrow(
      /approvals needed, so nothing was built/u
    );
  });
});

describe('A SPENDING POLICY AND ITS BAR, CARRIED OUT ONLY AS THE CHANGE THE COMPANY WROTE DOWN', () => {
  /* The contract's functions for a policy, stood in for by hashes over the same parts. */
  const policyPure = {
    ...accountPure,
    setPolicyPayload: (vault: Uint8Array, key: Uint8Array, commitment: Uint8Array) =>
      sha(Buffer.from('policy'), vault, key, commitment),
    setPolicyBarPayload: (bar: bigint) => sha(Buffer.from('policy-bar'), bar),
    assetKeyOf: (asset: Uint8Array, blinding: Uint8Array) => sha(Buffer.from('asset-key'), asset, blinding)
  };
  const VAULT = 'b1'.repeat(32);
  const ASSET = 'a5'.repeat(32);
  const BLINDING = '5b'.repeat(32);
  const COMMITMENT = 'c3'.repeat(32);
  const keyOf = (asset: string, blinding: string) => policyPure.assetKeyOf(bytes(asset), bytes(blinding));
  const policyRoundId = (salt: string) =>
    hexOf(
      policyPure.proposalIdOf(
        policyPure.setPolicyPayload(bytes(VAULT), keyOf(ASSET, BLINDING), bytes(COMMITMENT)),
        policyPure.noVault(),
        bytes(salt)
      )
    );
  const barRoundId = (bar: bigint, salt: string) =>
    hexOf(policyPure.proposalIdOf(policyPure.setPolicyBarPayload(bar), policyPure.noVault(), bytes(salt)));
  const setPolicy: Extract<GovernedCallOrder, { circuit: 'setPolicy' }> = {
    circuit: 'setPolicy',
    vault: VAULT,
    commitment: COMMITMENT,
    proposal: policyRoundId(SALT),
    proposalSalt: SALT,
    asset: ASSET,
    assetBlinding: BLINDING,
    payKey: 'cc'.repeat(32),
    policy: { terms: { bands: [], periodLimit: '0', periodStart: '0', periodLength: '0' }, blinding: '' }
  };
  const setBar: Extract<GovernedCallOrder, { circuit: 'setPolicyBar' }> = {
    circuit: 'setPolicyBar',
    bar: '2',
    proposal: barRoundId(2n, SALT),
    proposalSalt: SALT
  };

  it("IS CARRIED OUT WHEN THE VAULT, THE CURRENCY'S KEY, THE COMMITMENT OR THE BAR, AND THE SALT, MAKE THE PROPOSAL NAMED", () => {
    /* The positive control: the identity made again from the honest order is the proposal's. */
    expect(() => refuseARaiseThatIsNotTheRecordedOne({ accountPure: policyPure }, setPolicy)).not.toThrow();
    expect(() => refuseARaiseThatIsNotTheRecordedOne({ accountPure: policyPure }, setBar)).not.toThrow();
  });

  it("CARRIES THE CURRENCY, THE EPOCH-0 PAY KEY AND THE POLICY'S OPENING, AND REFUSES THE BLINDING THE CIRCUIT DERIVES", () => {
    const bands = ['1', '2', '3', '4'].map((n) => ({ ceiling: `${n}000`, approvals: n }));
    const opening = {
      terms: { bands, periodLimit: '1', periodStart: '0', periodLength: '1' },
      blinding: 'c3'.repeat(32)
    };
    const r = recordForOneCall({ ...setPolicy, policy: opening }, material);
    /* RED WHEN: the pay key the circuit derives the currency's key from is not handed in, or handed under another epoch. */
    expect(r.payKeys).toEqual({ '0': bytes(setPolicy.payKey) });
    expect(r.assetId).toEqual(bytes(ASSET));
    /* RED WHEN: the record answers a blinding the circuit no longer reads, so a stale one could be proved against. */
    expect(() => r.assetBlinding).toThrow(/assetBlinding/u);
  });

  it('A POLICY FOR ANOTHER VAULT, CURRENCY, BLINDING OR COMMITMENT, OR A BAR OF ANOTHER NUMBER, IS REFUSED BY ITS IDENTITY ALONE', () => {
    for (const order of [
      { ...setPolicy, vault: 'b2'.repeat(32) },
      { ...setPolicy, asset: 'a6'.repeat(32) },
      { ...setPolicy, assetBlinding: '5c'.repeat(32) },
      { ...setPolicy, commitment: 'c4'.repeat(32) },
      { ...setPolicy, proposalSalt: 'ee'.repeat(32) },
      { ...setBar, bar: '3' },
      { ...setBar, proposalSalt: 'ee'.repeat(32) }
    ]) {
      /* RED WHEN: the identity of a policy or a bar carried out is not made again from every part of the order - such a
       * carrying out would then be refused only by the check that the device opened it, and this one never seen. */
      expect(
        () => refuseARaiseThatIsNotTheRecordedOne({ accountPure: policyPure }, order),
        JSON.stringify(order)
      ).toThrow(/not for this change/u);
    }
  });

  it("A POLICY IS CARRIED OUT ONLY WITH THE ASSET BLINDING THE COMPANY'S FIRST PAY KEY MAKES, AND NOTHING IS BUILT OTHERWISE", async () => {
    const log: string[] = [];
    const deriving = { ...depsWith(log, []), accountPure: { ...policyPure, assetBlindingOf: () => bytes(BLINDING) } };
    const carry = (order: typeof setPolicy, deps: GovernedCallDeps = deriving) =>
      buildGovernedCall(deps, { account: ACCOUNT, order, material, chain, opened: openedFor(raise) });
    /* RED WHEN: a stored blinding the contract would not derive from the pay key is carried, naming another currency's key. */
    await expect(carry({ ...setPolicy, assetBlinding: '5c'.repeat(32) })).rejects.toThrow(
      /holds an asset blinding its first pay key does not make/u
    );
    /* RED WHEN: a device without the contract's derivation carries a policy on a blinding it never checked. */
    await expect(carry(setPolicy, depsWith(log, []))).rejects.toThrow(
      /not given the account's function for the company's asset blinding/u
    );
    expect(log).toEqual([]);
  });

  it('A BAR THAT IS NOT A WHOLE NUMBER OF AT LEAST ONE IS REFUSED BEFORE ANY IDENTITY IS MADE FOR IT', () => {
    for (const bar of ['0', '1.5', '-1', '', '00']) {
      const order = { ...setBar, bar, proposal: barRoundId(0n, SALT) };
      /* RED WHEN: the bar's own number is not checked, so a change needing no approvals at all has an identity made for it. */
      expect(() => refuseARaiseThatIsNotTheRecordedOne({ accountPure: policyPure }, order), bar).toThrow(
        /at least one approval|not a whole number/u
      );
    }
  });

  it("THE WORKER SAYS WHERE THE BAR IS KEPT ONLY BY THE CONTRACT'S OWN FUNCTION, AND NAMES IT WHEN IT WAS NOT GIVEN ONE", async () => {
    const ask = (pure: typeof pureCircuits) =>
      answerVaultAsk(async () => workerDepsWith({ accountPure: pure }), {
        id: 1,
        network: 'undeployed',
        ask: 'policy-bar-key'
      });
    /* RED WHEN: the key is made any other way than by the contract's own function. */
    await expect(ask({ ...pureCircuits, policyBarKey: () => new Uint8Array(32).fill(0x0b) })).resolves.toMatchObject({
      ok: true,
      value: '0b'.repeat(32)
    });
    /* RED WHEN: a worker without the function fails on an unnamed call rather than saying what it was not given. */
    const { policyBarKey: _gone, ...withoutIt } = pureCircuits;
    // @ts-expect-error a worker given an account without the function, which the compiled account always has
    await expect(ask(withoutIt)).rejects.toThrow(
      /not given the account's function for the key its policy bar is kept under/u
    );
  });
});

/* The other kinds a device builds are pinned for another salt elsewhere: a spending policy and its bar in 'A POLICY FOR ANOTHER VAULT ...', a run's raise in 'A RAISE WHOSE RUN AND SALT ...', and a recovery of the record anchor in an-anchor-is-built-only-where-a-refusal-costs-nothing.test.ts. */
describe("A SEAT, A REMOVAL, A THRESHOLD, A VAULT'S THRESHOLD, AN ADOPTION AND THE PAY-RECORD KEY, CARRIED OUT OR RAISED, REFUSE A SALT THAT DOES NOT MAKE THEIR PROPOSAL", () => {
  const S = '6c'.repeat(32);
  const OTHER_SALT = '6d'.repeat(32);
  const V = 'ab'.repeat(32);
  const C = 'cd'.repeat(32);
  const L = '1e'.repeat(32);
  const idFor = (g: RoundChangeOnTheWire) =>
    hex(accountPure.proposalIdOf(payloadOf(g), accountPure.noVault(), bytes(S)));
  const raised = {
    assetId: '44'.repeat(32),
    assetBlinding: '55'.repeat(32),
    proposalSalt: S,
    changeAmount: '0',
    changeBatchDigest: '77'.repeat(32)
  };
  const seatG = { kind: 'add-signer', address: L, scope: V } as const;
  const removalG = { kind: 'remove-signer', leaf: L, retirement: V } as const;
  const thresholdG = { kind: 'threshold', threshold: '2' } as const;
  const vaultG = { kind: 'vault-threshold', vault: V, threshold: '2' } as const;
  const adoptG = { kind: 'adopt-vault', vault: V } as const;
  const payKeyG = { kind: 'pay-key', commitment: C } as const;
  /* Each honest order, then the same order handed another salt. */
  const kinds: [string, GovernedCallOrder, (salt: string) => GovernedCallOrder][] = [
    [
      'an invitation raised',
      { circuit: 'propose', governance: seatG, half: raised, proposal: idFor(seatG) },
      (salt) => ({
        circuit: 'propose',
        governance: seatG,
        half: { ...raised, proposalSalt: salt },
        proposal: idFor(seatG)
      })
    ],
    [
      'a removal carried out',
      {
        circuit: 'removeSignerAndSetThreshold',
        leaf: L,
        threshold: '0',
        retirement: V,
        proposal: idFor(removalG),
        proposalSalt: S,
        removing: true
      },
      (salt) => ({
        circuit: 'removeSignerAndSetThreshold',
        leaf: L,
        threshold: '0',
        retirement: V,
        proposal: idFor(removalG),
        proposalSalt: salt,
        removing: true
      })
    ],
    [
      'a threshold carried out',
      { circuit: 'setThreshold', threshold: '2', proposal: idFor(thresholdG), proposalSalt: S },
      (salt) => ({ circuit: 'setThreshold', threshold: '2', proposal: idFor(thresholdG), proposalSalt: salt })
    ],
    [
      "a vault's threshold carried out",
      { circuit: 'setVaultThreshold', vault: V, threshold: '2', proposal: idFor(vaultG), proposalSalt: S },
      (salt) => ({
        circuit: 'setVaultThreshold',
        vault: V,
        threshold: '2',
        proposal: idFor(vaultG),
        proposalSalt: salt
      })
    ],
    [
      'a vault adopted',
      { circuit: 'adopt', vault: V, proposal: idFor(adoptG), proposalSalt: S },
      (salt) => ({ circuit: 'adopt', vault: V, proposal: idFor(adoptG), proposalSalt: salt })
    ],
    [
      'a change of the company raised',
      { circuit: 'propose', governance: thresholdG, half: raised, proposal: idFor(thresholdG) },
      (salt) => ({
        circuit: 'propose',
        governance: thresholdG,
        half: { ...raised, proposalSalt: salt },
        proposal: idFor(thresholdG)
      })
    ],
    [
      "a vault's adoption raised",
      { circuit: 'propose', adoption: adoptG, half: raised, proposal: idFor(adoptG) },
      (salt) => ({
        circuit: 'propose',
        adoption: adoptG,
        half: { ...raised, proposalSalt: salt },
        proposal: idFor(adoptG)
      })
    ],
    [
      "the pay-record key's proposal raised",
      { circuit: 'propose', payKey: payKeyG, half: raised, proposal: idFor(payKeyG) },
      (salt) => ({
        circuit: 'propose',
        payKey: payKeyG,
        half: { ...raised, proposalSalt: salt },
        proposal: idFor(payKeyG)
      })
    ]
  ];

  it.each(kinds)(
    '%s is refused with another salt, by its own identity and against the record this device opened',
    async (_name, honest, withSalt) => {
      /* The honest order passes: its parts and its salt make the proposal it names. */
      expect(() => refuseARaiseThatIsNotTheRecordedOne({ accountPure }, honest)).not.toThrow();
      const other = withSalt(OTHER_SALT);
      /* RED WHEN: this kind's identity is not made again with the salt it was handed, so a call for another proposal than the one named reaches the account's circuit. */
      expect(() => refuseARaiseThatIsNotTheRecordedOne({ accountPure }, other)).toThrow(
        /another identity|not the one the company wrote down|not for this change/u
      );
      const log: string[] = [];
      /* RED WHEN: a salt other than the one sealed in the record this device opened reaches the call. */
      await expect(
        build(depsWith(log, []), { account: ACCOUNT, order: other, material, chain, opened: openedFor(honest) })
      ).rejects.toThrow(/does not match the company's own record of this proposal/u);
      expect(log).toEqual([]);
    }
  );
});

describe('EVERY RUN OPEN NOW, WITH THE SIGNERS REMOVED SINCE ITS RAISE, IS READ FROM THE CHAIN ITSELF', () => {
  /* The newest state: two runs and one governance proposal open, two signers removed since the account began. */
  const holds: Record<string, bigint> = {
    ['a1'.repeat(32)]: 1n,
    ['a2'.repeat(32)]: 2n,
    ['a3'.repeat(32)]: 0n
  };
  const open: [Uint8Array, Proposal][] = ['a1', 'a2', 'a3'].map((x) => [
    bytes(x.repeat(32)),
    aProposalRecord({ removals: holds[x.repeat(32)]! })
  ]);
  const view = anAccountLedger({
    proposals: { [Symbol.iterator]: () => open[Symbol.iterator]() },
    proposalState: { member: (id: Uint8Array) => hex(id) !== 'a3'.repeat(32) },
    removals: 2n
  });
  const deps: Pick<GovernedCallDeps, 'accountLedger' | 'runtimeState'> = {
    accountLedger: () => view,
    runtimeState: { deserialize: () => new ContractState() }
  };

  it('gives each run open on the chain with the signers removed since its raise, and no governance proposal, whatever any list says', () => {
    /*
     * RED WHEN: a governance proposal a removal outran is counted as a run, or a run is missed - a run raised after every
     * removal included, at 0, since the next removal makes it need one approval more.
     */
    expect(runsOutrunIn(deps, [{ state: Uint8Array.of(1) }])).toEqual({ ['a1'.repeat(32)]: 1, ['a2'.repeat(32)]: 0 });
    expect(runsOutrunIn(deps, [])).toEqual({});
  });
});

describe('A RAISE PAST ITS DEADLINE', () => {
  it("a send or a resend once this device's clock reaches the deadline its record carries is refused before anything is built", async () => {
    const at = Number(RAISE_BY) * 1000;
    for (const order of [
      raise,
      { circuit: 'propose', governance: { kind: 'threshold', threshold: '2' }, half, proposal: '' } as GovernedCallOrder
    ]) {
      const fixed =
        order.circuit === 'propose' && !('run' in order)
          ? ({ ...order, proposal: openedFor(order).chainId } as GovernedCallOrder)
          : order;
      const log: string[] = [];
      const late = build({ ...depsWith(log, []), now: () => at }, { account: ACCOUNT, order: fixed, material, chain });
      /* RED WHEN: a raise the chain can never take is built and proved, its fee paid for a refusal. */
      await expect(late).rejects.toBeInstanceOf(RaiseTooLate);
      await expect(late).rejects.toThrow(
        `only before ${new Date(at).toISOString()}, and by this device's clock that time has passed, so it can never be raised. Nothing was built or sent.`
      );
      expect(log).toEqual([]);
      /* RED WHEN: a raise a millisecond before its deadline is refused. */
      const ok: string[] = [];
      await build({ ...depsWith(ok, []), now: () => at - 1 }, { account: ACCOUNT, order: fixed, material, chain });
      expect(ok[0]).toBe('reached buildCall');
    }
  });
});

describe("A RUN'S WINDOW PAST THE ACCOUNT'S CAP", () => {
  it("a run whose window closes past the cap from this device's clock, less its margin, is refused before anything is built", async () => {
    const closesAt = 4_000_000_000;
    const order = { ...raise, run: { ...run, closesAt: String(closesAt) } };
    const lastFine = (closesAt - RUN_WINDOW_CAP_SECONDS + CLOCK_AHEAD_SECONDS) * 1000;
    const log: string[] = [];
    const late = build(
      { ...depsWith(log, []), now: () => lastFine - 1000 },
      { account: ACCOUNT, order, material, chain }
    );
    /* RED WHEN: a run the chain refuses for its window is built and proved, or refused without the clock's margin. */
    await expect(late).rejects.toBeInstanceOf(RunWindowTooLong);
    await expect(late).rejects.toThrow('within 28 days of its raise');
    expect(log).toEqual([]);
    /* RED WHEN: a window that closes exactly at the cap, less the margin, is refused for it. */
    const fine = build({ ...depsWith([], []), now: () => lastFine }, { account: ACCOUNT, order, material, chain });
    await expect(fine).rejects.not.toBeInstanceOf(RunWindowTooLong);
  });
});
