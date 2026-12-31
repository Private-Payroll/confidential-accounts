import * as L from '@midnightntwrk/ledger-v9';
import { schnorr } from '@noble/curves/secp256k1.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { committeeSigningKeyFor } from 'midnight-identity/profile/committee-key';
import { joinedBy, SUPER_ADMIN_CHANGE_TAG, superAdminChangeBytes } from 'midnight-identity/profile/committee-sign';
import type { SuperAdminChangeOnTheWire } from 'midnight-identity/profile/request';
import { describe, expect, it } from 'vitest';

import { type SuperAdminShown } from './committee-here.js';
import {
  approveFromAFile,
  fileCheckedAgainstTheChain,
  type FromTheChainDoors,
  joinFromAFile,
  joiningKeys,
  type JoiningSignature,
  PROPOSAL_FILE_FORMAT,
  type ProposalFile,
  proposalFileRead,
  proposalFileText,
  raiseFromTheChain,
  signatureListRefusal,
  type SuperAdminChangeApproved,
  superAdminChangeStands,
  type SuperAdminDoors,
  type SuperAdminSignature
} from './governance-from-the-chain.js';
import { governancePayloadOf } from './governed-call-builder.js';
import {
  A,
  ACCOUNT,
  ACCOUNT_ADDRESS,
  ADD_CAROL,
  ADOPTED,
  alice,
  approvedBy,
  B,
  bob,
  bytes,
  C,
  carol,
  changeOf,
  companyOnChain,
  CREATED,
  doorsOf,
  failed,
  hex,
  joinedByAll,
  joinSignatureOf,
  keyOf,
  LABEL,
  noSeat,
  O,
  olga,
  PEOPLE,
  type person,
  raise,
  REMOVE_CAROL,
  RETIRED,
  S,
  sentBy,
  statesOf,
  stranger,
  updateData,
  walletOf,
  world
} from './super-admins-over-a-test-chain.test-support.js';

// A change of the super admins carried from device to device as a file: raised, joined and approved by each wallet, sending nothing.
const withAGap = (first: SuperAdminSignature, third: SuperAdminSignature): SuperAdminSignature[] => {
  const list = new Array<SuperAdminSignature>(3);
  list[0] = first;
  list[2] = third;
  return list;
};

describe('A CHANGE OF THE SUPER ADMINS, RAISED, JOINED AND APPROVED FROM THE CHAIN', () => {
  it('a change is raised, joined and approved with nothing sent, and names a vault other keys hold without waiting on it', async () => {
    const w = world();
    const { file, joining } = await raise(w);
    /* RED WHEN: a key of the change that a contract these super admins hold lacks is not asked to join, or a vault other keys hold makes everyone join. */
    expect(joining).toEqual([C]);
    /* RED WHEN: a contract the account lists as adopted or retired, or the company's records say it created, is left out of the change. */
    expect(changeOf(file).contracts.map((c) => c.address)).toEqual([ACCOUNT, ADOPTED, RETIRED, CREATED]);
    const joined = await joinedByAll(w, proposalFileRead(proposalFileText(file)), joining);
    const carols: JoiningSignature = joined.joined!.find((j) => j.key.value === C.value)!;
    const signed = superAdminChangeBytes(LABEL, ACCOUNT, file.salt, changeOf(file));
    /* RED WHEN: a joining key's signature is over anything but the change's own bytes, which begin with their own tag. */
    expect(joinedBy(L, signed, C, carols.signature)).toBe(true);
    expect(
      Buffer.from(signed)
        .subarray(4, 4 + SUPER_ADMIN_CHANGE_TAG.length)
        .toString()
    ).toBe(SUPER_ADMIN_CHANGE_TAG);
    const byAlice: SuperAdminChangeApproved = await approveFromAFile(doorsOf(w, alice), joined);
    expect(byAlice.contracts.map((c) => [c.state, c.have])).toEqual([
      ['waiting', 1],
      ['waiting', 1],
      ['waiting', 1],
      ['not-held', 0]
    ]);
    expect(byAlice.ready).toBe(false);
    const byBob = await approveFromAFile(doorsOf(w, bob), byAlice.file);
    /* RED WHEN: a vault other keys hold keeps the change from being ready, or is not named as one these super admins do not hold. */
    expect([byBob.ready, byBob.done, byBob.held, byBob.notHeld]).toEqual([true, false, null, [CREATED]]);
    expect(statesOf(byBob)).toEqual(['ready', 'ready', 'ready', 'not-held']);
  });

  it('a change that landed reads as done from the chain, less the vaults other keys hold', async () => {
    const w = world();
    const f = await approvedBy(w, ADD_CAROL, [alice, bob]);
    for (const a of [ACCOUNT, ADOPTED, RETIRED])
      w.contracts[a] = { ...w.contracts[a]!, committee: [A, B, C], counter: w.contracts[a]!.counter + 1n };
    const now = await superAdminChangeStands(doorsOf(w, bob), f);
    /* RED WHEN: a contract that reads changed is taken as still to move, or a vault other keys hold is not named once the rest is done. */
    expect([now.done, now.ready, now.notHeld]).toEqual([true, false, [CREATED]]);
  });
  it('a super admin with no seat signs by file, and another device counts the signatures', async () => {
    const w = world();
    const { file, joining } = await raise(w);
    const joined = await joinedByAll(w, file, joining);
    /* RED WHEN: Bob's approval needs a seat, the company's records or the service. */
    const byBob = await approveFromAFile(noSeat(w), joined);
    expect(byBob.asked).toBe(true);
    expect(byBob.held).toMatch(/not every contract still to move has enough/);
    const counted = await superAdminChangeStands(doorsOf(w, alice), byBob.file);
    /* RED WHEN: a signature carried by file is not counted on another device. */
    expect(counted.contracts.map((c) => c.have)).toEqual([1, 1, 1, 0]);
    /* RED WHEN: a committee key no seat proves is not shown as a super admin, or a seat's name is not shown beside the key it proves. */
    expect(counted.seen.shown.map((s: SuperAdminShown) => s.seat?.person ?? null)).toEqual(['alice', null]);
    expect(counted.seen.iAmOne).toBe(true);
  });

  it("a signature from a key not on that contract's committee never counts, and a key holds standing only where it sits", async () => {
    const w = world();
    const { file, joining } = await raise(w);
    const joined = await joinedByAll(w, file, joining);
    const change = changeOf(joined);
    const sign = (who: ReturnType<typeof person>, address: string, counter: bigint) =>
      L.signData(
        committeeSigningKeyFor(who, LABEL),
        updateData(address, { committee: [...change.committee], threshold: change.threshold }, counter)
      );
    const forged: SuperAdminSignature[] = [
      /* The stranger's signature, put at Bob's place on the vault. */
      { address: ADOPTED, counter: '1', index: 1, signature: sign(stranger, ADOPTED, 1n) },
      /* Bob's signature on the vault, put under the account. */
      { address: ACCOUNT, counter: '3', index: 1, signature: sign(bob, ADOPTED, 1n) },
      /* Bob's signature on the retired vault at a counter it no longer holds. */
      { address: RETIRED, counter: '4', index: 1, signature: sign(bob, RETIRED, 4n) },
      /* Alice's signature on Olga's vault, which Alice does not hold. */
      { address: CREATED, counter: '0', index: 0, signature: sign(alice, CREATED, 0n) }
    ];
    const got = await superAdminChangeStands(doorsOf(w, alice), { ...joined, signatures: forged });
    /* RED WHEN: a signature counts where it does not verify under that contract's committee on the chain, at its counter. */
    expect(got.contracts.map((c) => c.have)).toEqual([0, 0, 0, 0]);
    /* RED WHEN: a wallet holding no place on any contract the change moves is asked to sign: Olga holds only the vault that is not these super admins'. */
    for (const who of [olga, stranger]) {
      const wallet = walletOf(who, { signUpdates: async () => failed('the wallet was asked') });
      expect((await approveFromAFile(doorsOf(w, who, { wallet }), joined)).asked).toBe(false);
    }
  });

  it('a sparse signature list is refused, from a file and from the service alike', async () => {
    const w = world();
    const { file, joining } = await raise(w);
    const joined = await joinedByAll(w, file, joining);
    const one = (await approveFromAFile(doorsOf(w, alice), joined)).file.signatures!;
    const sparse = withAGap(one[0]!, one[1]!);
    /* RED WHEN: a list with a gap in it is read as a list of signatures. */
    expect(signatureListRefusal(sparse)).toMatch(/gap/);
    expect(signatureListRefusal(one)).toBeNull();
    /* RED WHEN: an entry that is not a signature is read as one, from a list or from a file. */
    expect(signatureListRefusal([one[0]!, { ...one[1]!, index: -1 }])).toMatch(/not a signature/);
    expect(() =>
      proposalFileRead(JSON.stringify({ ...joined, signatures: [one[0], { ...one[1], signature: null }] }))
    ).toThrow(/signature in the file cannot be read/);
    const bobs = (await approveFromAFile(noSeat(w), joined)).file.signatures!;
    const fromService = withAGap(bobs[0]!, bobs[1]!);
    const withCollected = (collected: () => Promise<readonly SuperAdminSignature[]>) =>
      superAdminChangeStands(doorsOf(w, alice, { service: { collected } }), { ...joined, signatures: one });
    /* RED WHEN: any signature of a list from the service with a gap in it is counted. */
    expect((await withCollected(async () => fromService)).contracts.map((c) => c.have)).toEqual([1, 1, 1, 0]);
    /* RED WHEN: a service that cannot be asked stops the file's own signatures counting. */
    expect((await withCollected(async () => failed('no answer'))).contracts.map((c) => c.have)).toEqual([1, 1, 1, 0]);
    /* RED WHEN: signatures the service hands over are not counted beside the file's. */
    expect((await withCollected(async () => bobs)).ready).toBe(true);
  });

  it('a proposal adding a key that has not signed the change is never signed by a wallet or counted ready', async () => {
    const w = world();
    const { file, joining } = await raise(w);
    /* RED WHEN: a wallet is asked to sign any contract's update while a key the change adds has not signed the change itself. */
    await expect(
      approveFromAFile(
        doorsOf(w, alice, {
          wallet: walletOf(alice, {
            signUpdates: async () => {
              throw new Error('the wallet was asked');
            }
          })
        }),
        file
      )
    ).rejects.toThrow(/has not signed the change with its own key/);
    const joined = await joinedByAll(w, file, joining);
    const asks: Parameters<SuperAdminDoors['wallet']['signUpdates']>[0][] = [];
    let f = joined;
    for (const who of [alice, bob]) {
      const wallet = walletOf(who, {
        signUpdates: async (ask) => {
          asks.push(ask);
          return walletOf(who).signUpdates(ask);
        }
      });
      f = (await approveFromAFile(doorsOf(w, who, { wallet }), f)).file;
    }
    /* RED WHEN: the wallet's ask does not carry the change's exact bytes and the joining keys' signatures over them. */
    expect(asks.length).toBe(2);
    for (const ask of asks) {
      expect(hex(ask.bytes)).toBe(hex(superAdminChangeBytes(LABEL, ACCOUNT, file.salt, changeOf(file))));
      expect(ask.joined).toEqual(joined.joined);
      /* RED WHEN: the ask leaves out what the wallet rebuilds the bytes from: the salt and the change whole. */
      expect(hex(superAdminChangeBytes(ask.company, ask.account, ask.salt, ask.change))).toBe(hex(ask.bytes));
    }
    /* RED WHEN: a wallet asked to sign with a joining signature missing signs anyway, trusting the device that asked. */
    const lastAsk = asks[0]!;
    await expect(walletOf(alice).signUpdates({ ...lastAsk, joined: [] })).rejects.toThrow(
      /has not signed the change with its own key/
    );
    const got = await superAdminChangeStands(doorsOf(w, alice), { ...f, joined: [] });
    /* RED WHEN: a contract is counted ready before every key the change adds has signed it with its own key. */
    expect(got.joinsMissing).toEqual([C]);
    expect(got.held).toMatch(/joining key has not signed the change with its own key/);
    expect(statesOf(got)).toEqual(['waiting', 'waiting', 'waiting', 'not-held']);
    /* RED WHEN: the joining keys' own signatures do not release the same file. */
    expect((await superAdminChangeStands(doorsOf(w, alice), f)).ready).toBe(true);
  });

  it("a joining key's signature over other bytes is refused", async () => {
    const w = world();
    const { file } = await raise(w);
    const change = changeOf(file);
    const carolSigns = (b: Uint8Array) => joinSignatureOf(carol, b);
    const other = superAdminChangeBytes(LABEL, ACCOUNT, file.salt, { ...change, threshold: 3 });
    const right = superAdminChangeBytes(LABEL, ACCOUNT, file.salt, change);
    /* RED WHEN: a joining signature over another change is believed. */
    await expect(
      superAdminChangeStands(doorsOf(w, alice), { ...file, joined: [{ key: C, signature: carolSigns(other) }] })
    ).rejects.toThrow(/a joining key's signature is not over it/);
    /* RED WHEN: a key the change does not add can stand in for one it does. */
    await expect(
      superAdminChangeStands(doorsOf(w, alice), {
        ...file,
        joined: [{ key: O, signature: joinSignatureOf(olga, right) }]
      })
    ).rejects.toThrow(/from a key the change does not add/);
    /* RED WHEN: a joining signature is checked over the raw bytes rather than as the ledger checks a signature, so a real wallet's signature is refused and another scheme's believed. */
    await expect(
      superAdminChangeStands(doorsOf(w, alice), {
        ...file,
        joined: [{ key: C, signature: hex(schnorr.sign(right, bytes(committeeSigningKeyFor(carol, LABEL).value))) }]
      })
    ).rejects.toThrow(/a joining key's signature is not over it/);
    expect(joinedBy(L, right, C, carolSigns(right))).toBe(true);
    /* RED WHEN: a wallet's joining signature is added without being checked over the change's bytes. */
    await expect(
      joinFromAFile(
        doorsOf(w, carol, {
          wallet: walletOf(carol, { signJoin: async () => ({ signer: C, signature: carolSigns(other) }) })
        }),
        file
      )
    ).rejects.toThrow(/did not sign this change/);
    /* RED WHEN: a key the change does not add is asked to sign as a joining key. */
    await expect(joinFromAFile(doorsOf(w, olga), file)).rejects.toThrow(/not one this change adds/);
    /* RED WHEN: a change altered after it was raised is read under the identity it was raised with. */
    await expect(
      superAdminChangeStands(doorsOf(w, alice), { ...file, change: { ...change, threshold: 3 } })
    ).rejects.toThrow(/what our service holds is not the change that was signed/);
    /* RED WHEN: a key already on a contract's committee on the chain is asked to join it, or a key a contract lacks is not. */
    expect(joiningKeys(change.committee, [{ committee: [A, B] }])).toEqual([C]);
    expect(joiningKeys(change.committee, [{ committee: [A, B] }, { committee: [O] }])).toEqual([A, B, C]);
  });

  it("a joining key's own wallet signs the change, the device's check takes it, and the wallet refuses a key the change does not install", async () => {
    const w = world();
    const { file } = await raise(w);
    const joined = await joinFromAFile(doorsOf(w, carol), file);
    const carolJoined = joined.joined!.find((j) => j.key.value === C.value)!;
    /* RED WHEN: the wallet's joining signature is not one the device's check (`joinedBy`) takes over the change's bytes. */
    expect(
      joinedBy(L, superAdminChangeBytes(LABEL, ACCOUNT, file.salt, changeOf(file)), C, carolJoined.signature)
    ).toBe(true);
    /* RED WHEN: a wallet signs as a joining key for a key the change does not install. */
    const ask = {
      company: LABEL,
      account: ACCOUNT_ADDRESS,
      salt: file.salt,
      change: changeOf(file),
      bytes: superAdminChangeBytes(LABEL, ACCOUNT, file.salt, changeOf(file))
    };
    await expect(walletOf(stranger).signJoin(ask)).rejects.toThrow(/not one this change installs/);
    /* RED WHEN: the wallet signs bytes it did not rebuild from the change. */
    await expect(
      walletOf(carol).signJoin({
        ...ask,
        bytes: superAdminChangeBytes(LABEL, ACCOUNT, file.salt, { ...ask.change, threshold: 3 })
      })
    ).rejects.toThrow(/not the change it asks/);
  });

  it("a signers' proposal never carries or counts it, and the account never holds it open", async () => {
    const w = world();
    const { file } = await raise(w);
    const asked = (): never => failed('the account was asked');
    const signerDoors: FromTheChainDoors = {
      accountId: LABEL,
      account: ACCOUNT,
      material: { signingSecret: '', blinding: '' },
      indexer: { indexerUri: '', indexerWsUri: '' },
      builder: { proposalIdentity: asked, governedCall: asked, roundsOnChain: asked, accountCallChain: asked },
      send: {}
    };
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the overloads cannot take a signers' door with a change of the super admins, which is the refusal under test.
    const signersDoorForSuperAdmins = signerDoors as never;
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the overloads cannot take a super admins' door with a signers' change, which is the refusal under test.
    const superAdminsDoorForSigners = doorsOf(w, alice) as never;
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- a change outside the type the function accepts, and a stub account: the refusal under test.
    const [outsidePure, outsideChange] = [{ accountPure: {} }, { kind: 'super-admins' }] as [never, never];
    /* RED WHEN: a change of the super admins is approved, checked or raised as a proposal on the account. */
    await expect(approveFromAFile(signerDoors, file, async () => undefined)).rejects.toThrow(
      /never held open, approved or counted on the company's account/
    );
    await expect(fileCheckedAgainstTheChain(signerDoors, file)).rejects.toThrow(/never held open, approved or counted/);
    await expect(
      raiseFromTheChain(signersDoorForSuperAdmins, { change: ADD_CAROL, company: LABEL, account: ACCOUNT, summary: '' })
    ).rejects.toThrow(/never held open/);
    /* RED WHEN: the account's own functions make a payload for a change of the super admins. */
    expect(() => governancePayloadOf(outsidePure, outsideChange)).toThrow(
      /never raised, approved or counted on the company's account/
    );
    /* RED WHEN: a signers' proposal file carries the super admins' signatures and is read. */
    const { joined: _j, signatures: _s, ...plain } = file;
    const signers: ProposalFile = { ...plain, change: { kind: 'threshold', threshold: '2' } };
    expect(() => proposalFileRead(proposalFileText({ ...signers, signatures: [] }))).toThrow(
      /never carries or counts them/
    );
    expect(() => proposalFileRead(proposalFileText(signers))).not.toThrow();
    /* RED WHEN: a super admin's wallet alone raises a signers' proposal. */
    await expect(
      raiseFromTheChain(superAdminsDoorForSigners, { change: { kind: 'threshold', threshold: '2' }, summary: '' })
    ).rejects.toThrow(/a signer's own keys raise and approve/);
  });

  it('only a super admin raises one, the one install rule applies, and a lone key is warned of, never refused', async () => {
    const w = world();
    /* RED WHEN: a key not on the account's committee raises a change of the super admins. */
    await expect(
      raiseFromTheChain(doorsOf(w, olga), { change: ADD_CAROL, company: LABEL, account: ACCOUNT, summary: '' })
    ).rejects.toThrow(/not one of its super admins/);
    /* RED WHEN: a committee the install rule refuses is raised. */
    await expect(raise(w, { ...ADD_CAROL, threshold: 4 })).rejects.toThrow(/can never be met/);
    const lone = await raise(w, { kind: 'super-admins', committee: [A], threshold: 1 });
    /* RED WHEN: one key left is refused, or passes without a word. */
    expect(lone.warnings).toContain('one-left');
    /* RED WHEN: a key every contract these super admins hold has already is asked to join, for the sake of a vault other keys hold. */
    expect(lone.joining).toEqual([]);
    /* RED WHEN: a device shows a lone super admin's key without the warning. */
    const w1 = world({
      ...companyOnChain(),
      [ACCOUNT]: { ...companyOnChain()[ACCOUNT]!, committee: [A], threshold: 1 }
    });
    const seen = await superAdminChangeStands(doorsOf(w1, alice), (await raise(w1)).file);
    expect(seen.seen.warning).toBe('one-left');
    /* RED WHEN: a committee that needs every one of its keys is shown or raised without the warning, or is refused. */
    const all = await raise(w, { ...ADD_CAROL, threshold: 3 });
    expect(all.warnings).toContain('every-needed');
    expect((await superAdminChangeStands(doorsOf(w, alice), all.file)).seen.warning).toBe('every-needed');
    /* RED WHEN: a change that lets one of several super admins act alone passes without a word, or is refused. */
    expect((await raise(w, { ...ADD_CAROL, threshold: 1 })).warnings).toContain('one-enough');
    expect((await raise(w)).warnings).toEqual([]);
  });

  it('the keys that must join are read from each contract these super admins hold, so a removed key is never put back unsigned', async () => {
    const w = world();
    const noRecords = { createdByTheCompany: [] as string[] };
    const { file, joining } = await raiseFromTheChain(doorsOf(w, alice, noRecords), {
      change: ADD_CAROL,
      company: LABEL,
      account: ACCOUNT,
      summary: ''
    });
    expect(joining).toEqual([C]);
    const joined = await joinFromAFile(doorsOf(w, carol, noRecords), file);
    /* After the change was raised, another change takes Bob off the adopted vault. */
    w.contracts[ADOPTED] = { committee: [A], threshold: 1, counter: 2n };
    /* RED WHEN: a key a contract's committee on the chain does not hold is put back on it without that key's own signature. */
    expect((await superAdminChangeStands(doorsOf(w, alice, noRecords), joined)).joinsMissing).toEqual([B]);
    await expect(approveFromAFile(doorsOf(w, alice, noRecords), joined)).rejects.toThrow(/joining key has not signed/);
    let f = await joinFromAFile(doorsOf(w, bob, noRecords), joined);
    for (const who of [alice, bob]) f = (await approveFromAFile(doorsOf(w, who, noRecords), f)).file;
    await sentBy(w, f);
    for (const a of [ACCOUNT, ADOPTED, RETIRED]) expect(w.contracts[a]!.committee).toEqual([A, B, C]);
  });

  it("a vault is these super admins' own while enough of them are on it to sign, whoever else is", async () => {
    const w = world({ ...companyOnChain(), [ADOPTED]: { committee: [A, B, S], threshold: 2, counter: 1n } });
    const f = await approvedBy(w, ADD_CAROL, [alice, bob]);
    /* RED WHEN: a vault they can sign for is left behind as another's because one more key is on it. */
    expect((await superAdminChangeStands(doorsOf(w, alice), f)).notHeld).toEqual([CREATED]);
    w.contracts[ADOPTED] = { committee: [A, O, S], threshold: 2, counter: 1n };
    /* RED WHEN: a vault too few of them are on to ever sign for holds the change up. */
    expect((await superAdminChangeStands(doorsOf(w, alice), f)).notHeld).toEqual([ADOPTED, CREATED]);
    const swapped = world({ ...companyOnChain(), [CREATED]: { committee: [A, C], threshold: 2, counter: 0n } });
    const { file } = await raise(swapped, { kind: 'super-admins', committee: [A, C], threshold: 2 });
    const now = await superAdminChangeStands(doorsOf(swapped, alice), file);
    /* RED WHEN: a vault already at the change's committee, which the replaced super admins cannot sign for, is waited on for ever. */
    expect([statesOf(now), now.notHeld]).toEqual([['waiting', 'waiting', 'waiting', 'current'], []]);
  });

  it('a file that misstates who holds the account is refused before any wallet is asked, whatever its counter', async () => {
    const w = world();
    const crafted = (from: (typeof A)[], counter: string): ProposalFile => {
      const change: SuperAdminChangeOnTheWire = {
        kind: 'super-admins',
        from: { committee: from, threshold: 2 },
        committee: [A, B, S],
        threshold: 2,
        contracts: [
          { contract: 'account', address: ACCOUNT, counter },
          { contract: 'vault', address: ADOPTED, counter: '1' },
          { contract: 'vault', address: RETIRED, counter: '5' },
          { contract: 'vault', address: CREATED, counter: '0' }
        ]
      };
      const salt = '07'.repeat(32);
      return {
        format: PROPOSAL_FILE_FORMAT,
        company: LABEL,
        account: ACCOUNT,
        change,
        salt,
        summary: '',
        joined: [],
        signatures: [],
        chainId: hex(sha256(superAdminChangeBytes(LABEL, ACCOUNT, salt, change)))
      };
    };
    const never = {
      wallet: walletOf(bob, {
        signUpdates: async () => {
          throw new Error('the wallet was asked');
        }
      })
    };
    /* RED WHEN: the committee a file says it replaces is checked against the chain only while the account sits at the file's counter. */
    await expect(approveFromAFile(doorsOf(w, bob, never), crafted([A, B, S], '4'))).rejects.toThrow(
      /not held by the committee this change says it replaces/
    );
    /* RED WHEN: a file whose committee it replaces is not the account's committee on the chain is read at all. */
    await expect(superAdminChangeStands(doorsOf(w, bob), crafted([A, B, S], '3'))).rejects.toThrow(
      /not held by the committee this change says it replaces/
    );
    const told = crafted([A, B], '3');
    expect((await superAdminChangeStands(doorsOf(w, bob), told)).joinsMissing).toEqual([S]);
    await expect(approveFromAFile(doorsOf(w, bob, never), told)).rejects.toThrow(/joining keys? ha(s|ve) not signed/);
    const { file } = await raise(w);
    w.contracts[ACCOUNT] = { ...w.contracts[ACCOUNT]!, committee: [A], threshold: 1, counter: 4n };
    await expect(superAdminChangeStands(doorsOf(w, alice), file)).rejects.toThrow(
      /not held by the committee this change says it replaces/
    );
  });

  it('a change file that leaves out a vault these super admins hold is refused on the device before its wallet is asked, and one other keys hold is only named', async () => {
    const w = world({ ...companyOnChain(), [CREATED]: { committee: [A, B], threshold: 2, counter: 0n } });
    const noRecords = { createdByTheCompany: [] };
    const { file, joining } = await raiseFromTheChain(doorsOf(w, alice, noRecords), {
      change: ADD_CAROL,
      company: LABEL,
      account: ACCOUNT,
      summary: ''
    });
    expect(changeOf(file).contracts.map((c) => c.address)).toEqual([ACCOUNT, ADOPTED, RETIRED]);
    let f = file;
    for (const k of joining)
      f = await joinFromAFile(
        doorsOf(
          w,
          PEOPLE.find((p) => keyOf(p).value === k.value)!,
          noRecords
        ),
        f
      );
    f = (await approveFromAFile(doorsOf(w, alice, noRecords), f)).file;
    /* RED WHEN: a device signs a change that leaves out a vault its super admins hold, and only reports it. */
    let asked = false;
    const bobs = doorsOf(w, bob, {
      wallet: walletOf(bob, {
        signUpdates: async () => {
          asked = true;
          throw new Error('the wallet was asked');
        }
      })
    });
    await expect(approveFromAFile(bobs, f)).rejects.toThrow(/leaves out a vault the company's account does not list/);
    await expect(superAdminChangeStands(doorsOf(w, bob), f)).rejects.toThrow(
      /leaves out a vault the company's account does not list/
    );
    await expect(joinFromAFile(doorsOf(w, carol), file)).rejects.toThrow(
      /leaves out a vault the company's account does not list/
    );
    expect(asked).toBe(false);
    w.contracts[CREATED] = { committee: [O], threshold: 1, counter: 0n };
    const now = await superAdminChangeStands(doorsOf(w, bob), f);
    /* RED WHEN: a vault other keys hold, left out of the raise, stops the change for good, or is not named. */
    expect([now.held, now.notHeld]).toEqual([expect.stringMatching(/not every contract still to move/), [CREATED]]);
    w.unread.add(CREATED);
    /* RED WHEN: a left-out vault that cannot be read is passed over, or the refusal does not say to try again. */
    await expect(superAdminChangeStands(doorsOf(w, bob), f)).rejects.toThrow(
      /could not be asked who holds .*Try again/
    );
  });

  it('a raise is refused when any contract of the company cannot be read on the chain', async () => {
    const w = world(Object.fromEntries(Object.entries(companyOnChain()).filter(([a]) => a !== ADOPTED)));
    /* RED WHEN: a contract the chain cannot be asked about is left out of the change with a warning, not refused. */
    await expect(raise(w)).rejects.toThrow(/could not be asked who holds vault 1 of the 2 on the company's account/);
  });

  it('a change that ran is never signed again after the account came back to the committee it replaced', async () => {
    const w = world();
    const added = await approvedBy(w, ADD_CAROL, [alice, bob]);
    await sentBy(w, added);
    await sentBy(w, await approvedBy(w, REMOVE_CAROL, [alice, bob]));
    expect(w.contracts[ACCOUNT]).toMatchObject({ committee: [A, B], counter: 5n });
    /* RED WHEN: the old change, with Carol's old joining signature, is taken again by a device because the account holds its `from` once more. */
    await expect(approveFromAFile(doorsOf(w, alice), added)).rejects.toThrow(
      /not held by the committee this change says it replaces, at the counter/
    );
    await expect(superAdminChangeStands(doorsOf(w, alice), added)).rejects.toThrow(
      /not held by the committee this change says it replaces, at the counter/
    );
    /* RED WHEN: a wallet signs it, trusting the page that shows it again. */
    const change = changeOf(added);
    await expect(
      walletOf(alice).signUpdates({
        company: LABEL,
        account: ACCOUNT_ADDRESS,
        salt: added.salt,
        change,
        bytes: superAdminChangeBytes(LABEL, ACCOUNT, added.salt, change),
        joined: added.joined!,
        contracts: [{ contract: 'account', address: ACCOUNT, counter: '5' }]
      })
    ).rejects.toThrow(/raised when the account was at counter 3/);
    expect(w.contracts[ACCOUNT]!.committee).toEqual([A, B]);
  });
});
