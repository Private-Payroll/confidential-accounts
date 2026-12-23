import { identityFromSecret } from 'midnight-identity';
import { recordsPublicKeyOf, signDirectoryEntry } from 'midnight-identity/profile/records-key';
import { type Hex, newSigningKeypair, seal, sign } from 'vaults-core/core/crypto.js';
import {
  seatInvitationMessage,
  seatInvitationRefusal,
  type SeatInvitationTerms,
  type SignedSeatInvitation,
  signSeatInvitation
} from 'vaults-core/core/invitation.js';
import { scopeOfRole } from 'vaults-core/core/seat-rights.js';
import {
  believedDirectory as believedWith,
  directoryReplayed as replayedWith
} from 'vaults-core/midnight/directory-replayed.js';
import {
  asAMember,
  type ChainHolders,
  type Directory,
  type DirectoryEntry,
  type DirectoryFiling,
  emptyDirectory,
  entryFilingMessage,
  filerSeatIn,
  filerSeatOf,
  proofsOpenedWith,
  signerSeatOf
} from 'vaults-core/midnight/seat-directory.js';
import { accountAddressFrom, companyLabelFrom } from 'vaults-core/testing/branded-ids.js';
import { leafOfTheContract, seatOpenedFor } from 'vaults-web-shared/testing/directory-seats.js';
import { invitedLeafOfTheTestChain, proposalMadeByHere } from 'vaults-web-shared/testing/invitation-approved.js';
import { describe, expect, it } from 'vitest';

import {
  ACCOUNT,
  ADA,
  applyFiling,
  asMember,
  atTheServer,
  believedDirectory,
  BO,
  chainOf,
  claim,
  claimOf,
  CO,
  CY,
  directoryReplayed,
  entryFor,
  FOUNDER,
  FOUNDING,
  invitationFor,
  LABEL,
  malFor,
  onTheChain,
  refusal,
  retireFiling,
  seatOf,
  sha,
  signedAsIs,
  VIEWING,
  who,
  withAll
} from './seat-directory.test-support.js';

describe('AN ENTRY, AS THE SERVER KEEPS IT: IN ITS SHAPE, SIGNED BY ITS FILING KEY, FOR A SEAT THE CHAIN HOLDS - AND NOTHING OPENED', () => {
  const chain = chainOf([ADA, BO]);
  const server = (dir: Directory, f: DirectoryFiling, person = 'ada', members = ['ada', 'bo', 'cy', 'mal']) =>
    refusal(() => atTheServer(dir, f, { label: LABEL, account: ACCOUNT, chain, who: who(person, members) }));

  it('an entry for a seat seated now, by the person it names, is kept, and the server holds neither its wallet key nor its opening', () => {
    const dir = atTheServer(emptyDirectory(CO), claim(ADA, 1), {
      label: LABEL,
      account: ACCOUNT,
      chain,
      who: who('ada')
    });
    expect(dir.seats.map((s) => [s.person, s.seat, s.signingKey, s.role])).toEqual([
      ['ada', ADA.seat, ADA.signing.publicKey, null]
    ]);
    /* RED WHEN: the server's directory holds a seat's wallet key or opening, so the server would learn them. */
    expect(dir.seats.map((s) => [s.committeeKey, s.opening])).toEqual([[undefined, undefined]]);
    /* RED WHEN: an entry carries its wallet key, the wallet's signature or its opening where the server can read them. */
    const filed = JSON.stringify(ADA.entry);
    expect(filed).not.toContain(ADA.committeeKey.value);
    expect(filed).not.toContain(ADA.opening.blinding);
    expect(filed).not.toContain(ADA.statement.signature);
  });

  it('keeps an entry whose sealed proof it cannot open, and one whose proof proves nothing: the server opens nothing', () => {
    /* RED WHEN: the server needs an entry's proof opened to keep it - sealed under a key it does not hold, or under none. */
    const sealedElsewhere = entryFor({
      ...ADA,
      person: 'ada',
      signingSecret: ADA.signing.secret,
      viewingKey: '6e'.repeat(32) as Hex
    });
    expect(server(emptyDirectory(CO), claimOf(sealedElsewhere, 1))).toBe('applied');
    const unsigned = { person: 'ada', statement: sealedElsewhere.statement, proof: seal('{}', '77'.repeat(32)) };
    const opensNothing = { ...unsigned, signature: sign(entryFilingMessage(CO, unsigned), ADA.signing.secret) };
    expect(server(emptyDirectory(CO), claimOf(opensNothing, 1))).toBe('applied');
    /* RED WHEN: the server judges whose wallet key a seat holds: Mal's entry for Ada's seat is kept, first come; a member's device refuses it. */
    const MAL = seatOf('mal', 7);
    expect(server(emptyDirectory(CO), claimOf(malFor(MAL, ADA.seat, ADA.opening), 1), 'mal')).toBe('applied');
  });

  it("REFUSES an entry that carries a seat's wallet key, its wallet's signature or its opening in the open", () => {
    const { proof: _proof, ...rest } = ADA.entry;
    /* RED WHEN: an entry is kept with anything beside its statement, proof, filing signature and person - a wallet key or an opening in the open. */
    const outsideItsShape = [
      { ...ADA.entry, committeeKey: ADA.committeeKey },
      { ...ADA.entry, opening: ADA.opening },
      { ...ADA.entry, statement: { ...ADA.entry.statement, signature: ADA.statement.signature } },
      rest
    ];
    for (const entry of outsideItsShape) {
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- an entry outside its type is the refusal under test.
      expect(server(emptyDirectory(CO), claimOf(entry as DirectoryEntry, 1))).toBe('not-a-change');
    }
  });

  it('REFUSES an entry not signed by the filing key it names, and one for another account', () => {
    /* RED WHEN: an entry is kept that its own filing key did not sign: anyone could enter a seat under another seat's key. */
    const otherKey = { ...ADA.entry, signature: BO.entry.signature };
    expect(server(emptyDirectory(CO), claimOf(otherKey, 1))).toBe('entry-not-filed-by-its-key');
    const swapped = { ...ADA.entry, proof: BO.entry.proof };
    expect(server(emptyDirectory(CO), claimOf(swapped, 1))).toBe('entry-not-filed-by-its-key');
    /* RED WHEN: an entry naming another account is kept for this company. */
    const identity = identityFromSecret(new Uint8Array(32).fill(1));
    const forElsewhere = entryFor({
      ...ADA,
      person: 'ada',
      signingSecret: ADA.signing.secret,
      statement: signDirectoryEntry(
        identity,
        LABEL,
        accountAddressFrom('ad'.repeat(32)),
        new Uint8Array(32).fill(101),
        ADA.signing.publicKey,
        ADA.seat
      )
    });
    expect(server(emptyDirectory(CO), claimOf(forElsewhere, 1))).toBe('entry-not-for-this-account');
  });

  it('REFUSES an entry for a seat the account does not hold now', () => {
    /* RED WHEN: the seat is not checked against the seats the chain holds now. */
    expect(
      refusal(() =>
        atTheServer(emptyDirectory(CO), claim(CY, 1), {
          label: LABEL,
          account: ACCOUNT,
          chain: chainOf([ADA, BO], 1, [CY]),
          who: who('cy')
        })
      )
    ).toBe('seat-not-seated');
  });

  it('KEEPS every claim on a seat - a second for one seat, one key or one person - and refuses an entry filed by somebody else', () => {
    const dir = atTheServer(emptyDirectory(CO), claim(ADA, 1), {
      label: LABEL,
      account: ACCOUNT,
      chain,
      who: who('ada')
    });
    /* RED WHEN: the server picks between claims on a seat, so whoever files first can keep the true holder out. */
    const sameSeat = seatOf('bo', 1);
    expect(server(dir, claimOf({ ...sameSeat.entry }, 2), 'bo')).toBe('applied');
    /* RED WHEN: the server refuses a claim for a filing key another claim names: only a member's device picks between them. */
    const identity = identityFromSecret(new Uint8Array(32).fill(2));
    const boSameKey = entryFor({
      person: 'bo',
      committeeKey: BO.committeeKey,
      opening: BO.opening,
      signingSecret: ADA.signing.secret,
      statement: signDirectoryEntry(
        identity,
        LABEL,
        ACCOUNT,
        new Uint8Array(32).fill(102),
        ADA.signing.publicKey,
        BO.seat
      )
    });
    expect(server(dir, claimOf(boSameKey, 2), 'bo')).toBe('applied');
    /* RED WHEN: the server refuses a claim for a records key another claim names. */
    const fresh = newSigningKeypair();
    const boSameWrapping = entryFor({
      person: 'bo',
      committeeKey: BO.committeeKey,
      opening: BO.opening,
      signingSecret: fresh.secret,
      statement: signDirectoryEntry(identity, LABEL, ACCOUNT, new Uint8Array(32).fill(101), fresh.publicKey, BO.seat)
    });
    expect(server(dir, claimOf(boSameWrapping, 2), 'bo')).toBe('applied');
    /* RED WHEN: a seat's filing key is its own records key. */
    const records = new Uint8Array(32).fill(102);
    const boOneKey = {
      ...BO.entry,
      statement: {
        ...BO.entry.statement,
        signingKey: recordsPublicKeyOf(records),
        wrappingKey: recordsPublicKeyOf(records)
      }
    };
    expect(server(dir, claimOf(boOneKey, 2), 'bo')).toBe('not-a-change');
    /* RED WHEN: the server refuses a person's second claim. */
    const boAsAda = entryFor({ ...BO, person: 'ada', signingSecret: BO.signing.secret });
    expect(server(dir, claimOf(boAsAda, 2), 'ada')).toBe('applied');
    /* RED WHEN: one signed-in person can file the entry of another. */
    expect(server(dir, claim(BO, 2), 'ada')).toBe('not-your-entry');
    /* RED WHEN: somebody who is not a member can enter a seat. */
    expect(server(dir, claim(BO, 2), 'bo', ['ada'])).toBe('not-a-member');
  });

  it('REFUSES a version that is not the next, and a filing for another company', () => {
    /* RED WHEN: a version is filed out of order. */
    expect(server(emptyDirectory(CO), claim(ADA, 2))).toBe('not-the-next-version');
    /* RED WHEN: a filing names one company and is filed in another's directory. */
    expect(
      refusal(() =>
        atTheServer(emptyDirectory('acc_other'), claim(ADA, 1), {
          label: LABEL,
          account: ACCOUNT,
          chain,
          who: who('ada')
        })
      )
    ).toBe('not-this-company');
  });
});

describe("EVERY CLAIM ON A SEAT IS KEPT; A MEMBER'S DEVICE BELIEVES THE FIRST WHOSE PROOF PROVES, SO NO MEMBER AND NO SERVER CAN KEEP A TRUE SEAT OUT", () => {
  const MAL = seatOf('mal', 7);
  const members = ['ada', 'bo', 'cy', 'mal'];
  const everyone = [ADA, BO, CY, MAL];
  const chain = chainOf(everyone, 2);
  const now = { approvals: 2, seatBar: 2, seats: everyone.map((s) => s.seat) };
  /* The chain as it files a retirement: the carry took the seat's leaf off the account. */
  const filedOn = ({ change }: DirectoryFiling): ChainHolders =>
    change.kind === 'retire'
      ? chainOf(
          everyone.filter((s) => s.seat !== change.seat),
          2,
          everyone.filter((s) => s.seat === change.seat)
        )
      : chain;
  /* Mal claims every other seat first, each with that seat's own opening; then the true holders file, then Mal her own. */
  const squats = [ADA, BO, CY].map((s, i) => claimOf(malFor(MAL, s.seat, s.opening), i + 1));
  const claims = [...squats, claim(ADA, 4), claim(BO, 5), claim(CY, 6), claim(MAL, 7)];
  const atServer = (filings: readonly DirectoryFiling[]) =>
    filings.reduce((d, f) => {
      const person = f.change.kind === 'claim' ? f.change.entry.person : 'mal';
      return atTheServer(d, f, { label: LABEL, account: ACCOUNT, chain: filedOn(f), who: who(person, members) });
    }, emptyDirectory(CO));

  it("a member's claims on every seat, filed before the true holders', and a retirement the chain never carried, still leave each true seat believed on a member's device", () => {
    const kept = atServer(claims);
    const carried = retireFiling(kept, { kind: 'retire', seat: BO.seat, threshold: 2 });
    const retireBo = retireFiling(kept, { kind: 'retire', seat: BO.seat, threshold: 3 }, kept.version + 1, false);
    /* RED WHEN: the server refuses a true holder's claim because a squatter claimed the seat first. */
    const after = atServer([...claims, carried]);
    expect(after.seats.map((x) => [x.seat, x.person])).toEqual([
      [ADA.seat, 'mal'],
      [BO.seat, 'mal'],
      [CY.seat, 'mal'],
      [ADA.seat, 'ada'],
      [BO.seat, 'bo'],
      [CY.seat, 'cy'],
      [MAL.seat, 'mal']
    ]);
    /* The chain carried Bo's removal at two approvals, so his leaf is off the account the device reads. */
    const believed = directoryReplayed(CO, [...claims, retireBo], LABEL, ACCOUNT, {
      ...now,
      seats: now.seats.filter((x) => x !== BO.seat)
    });
    /* RED WHEN: a member's device believes a squatter's claim, or believes a seat's second claim over the first that proves. */
    expect(believed.dir.seats.map((x) => [x.seat, x.person, x.signingKey, x.retired])).toEqual([
      [ADA.seat, 'ada', ADA.signing.publicKey, null],
      [BO.seat, 'bo', BO.signing.publicKey, null],
      [CY.seat, 'cy', CY.signing.publicKey, null],
      [MAL.seat, 'mal', MAL.signing.publicKey, null]
    ]);
    /* RED WHEN: a member's device believes a retirement whose digest is not the one the chain recorded for that seat. */
    expect(believed.refused.get(8)).toBe('retirement-not-carried');
    expect([1, 2, 3].map((v) => believed.refused.get(v))).toEqual([
      'key-not-in-its-leaf',
      'key-not-in-its-leaf',
      'key-not-in-its-leaf'
    ]);
  });

  it('the server keeps a retirement only as the chain recorded it, whatever its threshold, and refuses a bad shape and a wrong version', () => {
    const kept = atServer(claims);
    const server = (f: DirectoryFiling) =>
      refusal(() =>
        atTheServer(kept, f, { label: LABEL, account: ACCOUNT, chain: filedOn(f), who: who('mal', members) })
      );
    /* RED WHEN: the server refuses a retirement the chain carried, for a seat with a claim or with none. */
    expect(server(retireFiling(kept, { kind: 'retire', seat: CY.seat, threshold: 2 }))).toBe('applied');
    expect(server(retireFiling(kept, { kind: 'retire', seat: 'ee'.repeat(32), threshold: 2 }))).toBe('applied');
    /* RED WHEN: the server refuses a retirement the chain recorded for its threshold, which only the approving devices judge. */
    expect(server(retireFiling(kept, { kind: 'retire', seat: BO.seat, threshold: 1 }))).toBe('applied');
    const good = retireFiling(kept, { kind: 'retire', seat: BO.seat, threshold: 2 });
    /* RED WHEN: the server keeps a retirement no removal the chain carried names, or one whose terms are not the ones it recorded. */
    expect(
      server(retireFiling(kept, { kind: 'retire', seat: 'ef'.repeat(32), threshold: 2 }, kept.version + 1, false))
    ).toBe('retirement-not-carried');
    expect(server({ ...good, change: { ...good.change, threshold: 3 } })).toBe('retirement-not-carried');
    /* RED WHEN: the server keeps a change out of its shape. */
    expect(server(retireFiling(kept, { kind: 'retire', seat: BO.seat, threshold: 0 }))).toBe('not-a-change');
    expect(server({ ...good, change: { ...good.change, threshold: 1.5 } })).toBe('not-a-change');
    /* RED WHEN: the server keeps a change at a version that is not the next. */
    expect(server({ ...good, version: kept.version + 2 })).toBe('not-the-next-version');
  });

  it("the server reads no retirement: whether a seat files is the chain's read alone", () => {
    const kept = atServer([claim(ADA, 1), claim(BO, 2)]);
    const retiring = retireFiling(kept, { kind: 'retire', seat: BO.seat, threshold: 2 });
    const retired = atTheServer(kept, retiring, {
      label: LABEL,
      account: ACCOUNT,
      chain: filedOn(retiring),
      who: who('ada', members)
    });
    /* RED WHEN: the server stops a seat the chain still holds because its directory names a retirement. */
    expect(typeof filerSeatOf(retired, chain.seats, 'bo', BO.signing.publicKey)).toBe('object');
    expect(typeof signerSeatOf(retired, chain.seats, BO.signing.publicKey)).toBe('object');
    expect(typeof filerSeatIn(retired, BO.signing.publicKey)).toBe('object');
    expect(filerSeatOf(retired, chainOf([ADA], 2, [BO]).seats, 'bo', BO.signing.publicKey)).toBe('seat-not-seated');
  });

  it('a lookup by person alone no longer picks a seat when the person filed under two filing keys', () => {
    /* Bo claims a seat the chain later stops holding, then enters his own seat again under a new filing key. */
    const gone = seatOpenedFor(BO.committeeKey, 61);
    const fresh = newSigningKeypair();
    const bosWallet = identityFromSecret(new Uint8Array(32).fill(2));
    const elsewhere = entryFor({
      person: 'bo',
      committeeKey: BO.committeeKey,
      opening: gone.opening,
      signingSecret: BO.signing.secret,
      statement: signDirectoryEntry(
        bosWallet,
        LABEL,
        ACCOUNT,
        new Uint8Array(32).fill(161),
        BO.signing.publicKey,
        gone.seat
      )
    });
    const again = entryFor({
      person: 'bo',
      committeeKey: BO.committeeKey,
      opening: BO.opening,
      signingSecret: fresh.secret,
      statement: signDirectoryEntry(bosWallet, LABEL, ACCOUNT, new Uint8Array(32).fill(162), fresh.publicKey, BO.seat)
    });
    const held = chainOf([ADA, BO], 2);
    const then = { ...held, seats: { ...held.seats, seats: [...held.seats.seats, gone.seat] } };
    const kept = [claimOf(elsewhere, 1), claim(BO, 2), claimOf(again, 3)].reduce(
      (d, f) => atTheServer(d, f, { label: LABEL, account: ACCOUNT, chain: then, who: who('bo') }),
      emptyDirectory(CO)
    );
    /* RED WHEN: the person's first claim is taken for them, so their filing under the key their seat holds now is refused. */
    expect(filerSeatOf(kept, held.seats, 'bo', BO.signing.publicKey)).toMatchObject({
      seat: BO.seat,
      signingKey: BO.signing.publicKey
    });
    expect(filerSeatOf(kept, held.seats, 'bo', fresh.publicKey)).toMatchObject({
      seat: BO.seat,
      signingKey: fresh.publicKey
    });
    expect(signerSeatOf(kept, held.seats, BO.signing.publicKey)).toMatchObject({ seat: BO.seat });
    /* RED WHEN: a filing key is taken for a person who did not file it. */
    expect(filerSeatOf(kept, held.seats, 'ada', fresh.publicKey)).toBe('no-entry');
  });
});

describe("A SEAT GOES TO THE PERSON A SEAT OF THE COMPANY INVITED: EVERY ENTRY BUT THE FOUNDING SEAT'S CARRIES ITS INVITATION", () => {
  const DEE = seatOf('dee', 4);
  /** The invitation for Dee, naming her seat, as the founding seat or `by` signs it, with any term a case changes. */
  const forDee = (over: Partial<SeatInvitationTerms> = {}, by?: Hex) =>
    invitationFor('dee', { leaf: DEE.seat as Hex, ...over }, by);
  /** Dee's entry, carrying `invited` as given (`null`: none). */
  const deesWith = (invited: SignedSeatInvitation | null) =>
    entryFor({ ...DEE, person: 'dee', signingSecret: DEE.signing.secret, invited });
  /** What a member's device makes of Dee's entry filed after Ada's and Bo's, and of every filing before it. */
  const judged = (dees: DirectoryEntry, before: DirectoryFiling[] = [claim(ADA, 1), claim(BO, 2)]) => {
    const replayed = directoryReplayed(CO, [...before, claimOf(dees, before.length + 1)], LABEL, ACCOUNT);
    return replayed.refused.get(before.length + 1) ?? 'applied';
  };

  it('the founding seat is believed with no invitation, and an invited seat with the one its inviter signed', () => {
    /* RED WHEN: the seat the account's deploy seated needs an invitation nobody could have signed, so no company could start. */
    expect(directoryReplayed(CO, [claim(ADA, 1)], LABEL, ACCOUNT).refused.size).toBe(0);
    /* RED WHEN: an entry carrying the invitation a held seat signed for its person is refused. */
    expect(judged(DEE.entry)).toBe('applied');
    expect(judged(deesWith(forDee({}, BO.signing.secret)))).toBe('applied');
  });

  it("an entry with no invitation is not believed, unless it is the founding seat's", () => {
    /* RED WHEN: a seat other than the founding one is believed without an invitation a seat of the company signed for it. */
    expect(judged(deesWith(null))).toBe('not-invited');
    /* RED WHEN: an invitation for another company, or one changed after its seat signed it, stands in for this company's. */
    expect(judged(deesWith(forDee({ company: 'acc_elsewhere' })))).toBe('not-invited');
    const signed = forDee();
    expect(judged(deesWith({ ...signed, terms: { ...signed.terms, role: 'limited' } }))).toBe('not-invited');
  });

  it("a member's device given no founding seat believes no entry, the founding seat's own included", () => {
    const noFounding = replayedWith(
      CO,
      [claim(ADA, 1), claim(BO, 2)],
      LABEL,
      ACCOUNT,
      asAMember(
        proofsOpenedWith(CO, [VIEWING]),
        leafOfTheContract,
        null,
        onTheChain,
        invitedLeafOfTheTestChain,
        proposalMadeByHere
      )
    );
    /* RED WHEN: a judge that knows no founding seat takes some seat for it, and believes an entry no seat invited. */
    expect([noFounding.refused.get(1), noFounding.refused.get(2)]).toEqual(['not-invited', 'inviter-not-seated']);
    expect(noFounding.dir.seats).toEqual([]);
  });

  it('an entry whose invitation names another person is not believed', () => {
    /* RED WHEN: Dee files her entry under the invitation a seat signed for somebody else. */
    expect(judged(deesWith(invitationFor('eli', { leaf: DEE.seat as Hex })))).toBe('invited-someone-else');
  });

  it('an entry whose invitation was signed by a key the directory holds no seat for, or by a retired seat, is not believed', () => {
    /* RED WHEN: an invitation signed by a key that holds no seat in the directory seats anybody. */
    expect(judged(deesWith(forDee({}, newSigningKeypair().secret)))).toBe('inviter-not-seated');
    /* RED WHEN: a seat signs an invitation the directory believes before the inviting seat's own entry is in it. */
    expect(judged(deesWith(forDee({}, BO.signing.secret)), [claim(ADA, 1)])).toBe('inviter-not-seated');
    /* RED WHEN: a seat the company retired still seats people with invitations it signs. */
    const both = believedDirectory(CO, [claim(ADA, 1), claim(BO, 2)], LABEL, ACCOUNT);
    const retireBo = retireFiling(both, { kind: 'retire', seat: BO.seat, threshold: 1 });
    expect(directoryReplayed(CO, [claim(ADA, 1), claim(BO, 2), retireBo], LABEL, ACCOUNT).refused.size).toBe(0);
    expect(judged(deesWith(forDee({}, BO.signing.secret)), [claim(ADA, 1), claim(BO, 2), retireBo])).toBe(
      'inviter-not-seated'
    );
  });

  it('an entry under a re-issued invitation is believed only as exactly the invitation it replaces, signed by a seat the directory holds', () => {
    const both = believedDirectory(CO, [claim(ADA, 1), claim(BO, 2)], LABEL, ACCOUNT);
    const retireBo = retireFiling(both, { kind: 'retire', seat: BO.seat, threshold: 1 });
    const afterBoLeft = [claim(ADA, 1), claim(BO, 2), retireBo];
    /* Dee's seat was proposed under Bo's invitation; Bo has left since, so it seats her no longer. */
    const bos = forDee({}, BO.signing.secret);
    expect(judged(deesWith(bos), afterBoLeft)).toBe('inviter-not-seated');
    /* A re-issue carries every term of the invitation it replaces, the proposal included, under a new id, signed by `by`. */
    const reissueOf = (o: SignedSeatInvitation, over: Partial<SeatInvitationTerms> = {}, by: Hex = FOUNDER.secret) =>
      signSeatInvitation(
        {
          ...o.terms,
          invitation: sha('a re-issue for dee'),
          replaces: { invitation: o.terms.invitation, signedBy: o.signedBy, signature: o.signature },
          ...over
        },
        by
      );
    /* Re-issued by the founding seat, for the same person, name, role and seat: believed. */
    expect(judged(deesWith(reissueOf(bos)), afterBoLeft)).toBe('applied');
    /* RED WHEN: a re-issue gives the seat another name than the invitation it replaces, and the directory enters it under that name. */
    expect(judged(deesWith(reissueOf(bos, { name: 'Deirdre' })), afterBoLeft)).toBe('not-the-invitation-it-replaces');
    /* RED WHEN: a re-issue gives the seat another role than the proposal its approvers agreed to. */
    const asApprover = { role: 'approver' as const, invite: { ...bos.terms.invite!, scope: scopeOfRole('approver') } };
    expect(judged(deesWith(reissueOf(bos, asApprover)), afterBoLeft)).not.toBe('applied');
    /* RED WHEN: a re-issue names as replaced an invitation no seat of this company signed. */
    const strangers = forDee({}, newSigningKeypair().secret);
    expect(judged(deesWith(reissueOf(strangers)), afterBoLeft)).toBe('not-the-invitation-it-replaces');
  });

  it('an entry filed under the invitation of an inviter who left, then filed again under its re-issue, is believed only as the second', () => {
    const both = believedDirectory(CO, [claim(ADA, 1), claim(BO, 2)], LABEL, ACCOUNT);
    const retireBo = retireFiling(both, { kind: 'retire', seat: BO.seat, threshold: 1 });
    const bos = forDee({}, BO.signing.secret);
    const reissued = signSeatInvitation(
      {
        ...bos.terms,
        invitation: sha('dee re-issued'),
        replaces: { invitation: bos.terms.invitation, signedBy: bos.signedBy, signature: bos.signature }
      },
      FOUNDER.secret
    );
    const filings = [claim(ADA, 1), claim(BO, 2), retireBo];
    const first = claimOf(deesWith(bos), filings.length + 1);
    const again = claimOf(deesWith(reissued), filings.length + 2);
    const replayed = directoryReplayed(CO, [...filings, first, again], LABEL, ACCOUNT);
    /* RED WHEN: the entry under the invitation of an inviter who left is believed, so a seat nobody now vouches for is entered. */
    expect(replayed.refused.get(first.version)).toBe('inviter-not-seated');
    /* RED WHEN: the same seat's entry filed again under its re-issue is refused for the first one, so the person stays locked out. */
    expect(replayed.refused.has(again.version)).toBe(false);
    expect(replayed.dir.seats.some((x) => x.seat === deesWith(reissued).statement.seat)).toBe(true);
  });

  it('an entry whose invitation was signed by a seat whose role may not file a proposal is not believed', () => {
    /* No change gives a seat such a role, so the directory holding one is made here as the judge would read it. */
    const both = believedDirectory(CO, [claim(ADA, 1), claim(BO, 2)], LABEL, ACCOUNT);
    const boLimited = {
      ...both,
      seats: both.seats.map((x) => (x.seat === BO.seat ? { ...x, role: 'limited' as const } : x))
    };
    /* RED WHEN: a limited seat seats somebody with an invitation it signs: only a seat whose role may file a proposal invites. */
    expect(
      refusal(() =>
        applyFiling(boLimited, claimOf(deesWith(forDee({}, BO.signing.secret)), 3), {
          label: LABEL,
          account: ACCOUNT,
          chain: null
        })
      )
    ).toBe('inviter-may-not-invite');
    /* The same invitation, signed by a seat whose role may file a proposal, is believed. */
    expect(judged(deesWith(forDee({}, BO.signing.secret)))).toBe('applied');
  });

  it("a seated member cannot enter their own seat under another invitee's person and link invitation", () => {
    /* Cy holds the viewing key, so he can read the invitation a link carried for Dee, which names no seat. */
    const deesLink = forDee({ leaf: undefined });
    const cyAsDee = entryFor({ ...CY, person: 'dee', signingSecret: CY.signing.secret, invited: deesLink });
    /* RED WHEN: an invitation that names no seat and no proposal raised for it seats whichever seat files it, so Cy's seat is entered as Dee's. */
    expect(judged(cyAsDee)).toBe('not-the-approved-invitation');
    /* And Dee's own invitation, naming her seat, does not seat his. */
    expect(judged(entryFor({ ...CY, person: 'dee', signingSecret: CY.signing.secret, invited: forDee() }))).toBe(
      'invited-another-leaf'
    );
  });

  it('a seat is entered with the role its invitation gives, and the founding seat with none', () => {
    const eve = seatOf('eve', 6, LABEL, 6, scopeOfRole('approver'));
    const eves = entryFor({
      ...eve,
      person: 'eve',
      signingSecret: eve.signing.secret,
      invited: invitationFor('eve', { leaf: eve.seat as Hex, role: 'approver' })
    });
    const replayed = directoryReplayed(CO, [claim(ADA, 1), claim(BO, 2), claimOf(eves, 3)], LABEL, ACCOUNT);
    /* RED WHEN: an invited approver is entered with no role, which files what an admin files. */
    expect(replayed.dir.seats.map((x) => [x.person, x.role])).toEqual([
      ['ada', null],
      ['bo', 'admin'],
      ['eve', 'approver']
    ]);
  });

  it('an entry whose invitation names a role no seat can hold is refused for that, and the read goes on', () => {
    const signed = forDee();
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- a role outside the type is the refusal under test.
    const terms = { ...signed.terms, role: 'owner' as SeatInvitationTerms['role'] };
    const owner = { ...signed, terms, signature: sign(seatInvitationMessage(terms), FOUNDER.secret) };
    /* RED WHEN: an invitation naming a role nothing defines passes as a seat invitation. */
    expect(seatInvitationRefusal(owner)).toMatch(/role/u);
    const eli = seatOf('eli', 5);
    const elisByDee = entryFor({
      ...eli,
      person: 'eli',
      signingSecret: eli.signing.secret,
      invited: invitationFor('eli', { leaf: eli.seat as Hex }, DEE.signing.secret)
    });
    const replayed = directoryReplayed(
      CO,
      [claim(ADA, 1), claim(BO, 2), claimOf(deesWith(owner), 3), claimOf(elisByDee, 4)],
      LABEL,
      ACCOUNT
    );
    /* RED WHEN: a seat is entered at a role nothing defines instead of being refused with its own reason. */
    expect(replayed.refused.get(3)).toBe('role-not-known');
    /* RED WHEN: a seat entered at an unknown role stops the whole read of the directory when it signs an invitation. */
    expect(replayed.refused.get(4)).toBe('inviter-not-seated');
    expect(replayed.dir.seats.map((x) => x.person)).toEqual(['ada', 'bo']);
  });

  it('a seat joined by a link or a code is believed only at the role of the proposal its approvers agreed to', () => {
    const fay = seatOf('fay', 7, LABEL, 7, scopeOfRole('approver'));
    const fays = (invited: SignedSeatInvitation) =>
      entryFor({ ...fay, person: 'fay', signingSecret: fay.signing.secret, invited });
    /* The proposal the approvers agreed to seats Fay as an initiator; the inviting seat signs her terms again as an approver. */
    const agreed = invitationFor('fay', { leaf: fay.seat as Hex, role: 'initiator' });
    const swapped = signSeatInvitation(
      { ...agreed.terms, role: 'approver', invite: { ...agreed.terms.invite!, scope: scopeOfRole('approver') } },
      FOUNDER.secret
    );
    /* RED WHEN: a seat joined by a link enters at a role the proposal its approvers signed does not commit to. */
    expect(judged(fays(swapped))).toBe('not-the-approved-invitation');
    /* RED WHEN: a seat joined by a link enters on terms that name no proposal at all. */
    const { invite: _i, proposal: _p, ...unraised } = swapped.terms;
    expect(judged(fays(signSeatInvitation(unraised, FOUNDER.secret)))).toBe('not-the-approved-invitation');
    /* The same seat, invited at the role its proposal was raised for: believed at that role. */
    const asAgreed = invitationFor('fay', { leaf: fay.seat as Hex, role: 'approver' });
    expect(judged(fays(asAgreed))).toBe('applied');
  });

  it('a seat joined by a link or a code is believed only at the leaf the chain shows its proposal took', () => {
    const before = [claim(ADA, 1), claim(BO, 2)];
    const asJudgedBy = (took: (proposal: string) => string | null) =>
      replayedWith(
        CO,
        [...before, claimOf(DEE.entry, 3)],
        LABEL,
        ACCOUNT,
        asAMember(proofsOpenedWith(CO, [VIEWING]), leafOfTheContract, FOUNDING, onTheChain, took, proposalMadeByHere)
      ).refused.get(3) ?? 'applied';
    /* RED WHEN: a leafed invitation is believed on the leaf it names alone, though the chain shows its proposal took no seat, or another. */
    expect(asJudgedBy(() => null)).toBe('invited-another-leaf');
    expect(asJudgedBy(() => CY.seat)).toBe('invited-another-leaf');
    expect(asJudgedBy(invitedLeafOfTheTestChain)).toBe('applied');
  });

  it('an inviting seat offers only vaults within its own, and one at every vault offers any', () => {
    const [V1, V2] = [sha('vault one'), sha('vault two')];
    const bo = seatOf('bo', 2, LABEL, 12, scopeOfRole('admin', [V1]));
    const bos = entryFor({
      ...bo,
      person: 'bo',
      signingSecret: bo.signing.secret,
      invited: invitationFor('bo', { leaf: bo.seat as Hex, vaults: [V1] })
    });
    const gil = (vaults: Hex[] | undefined) => {
      const g = seatOf('gil', 8, LABEL, 8, scopeOfRole('admin', vaults));
      return entryFor({
        ...g,
        person: 'gil',
        signingSecret: g.signing.secret,
        invited: invitationFor(
          'gil',
          { leaf: g.seat as Hex, ...(vaults === undefined ? {} : { vaults }) },
          bo.signing.secret
        )
      });
    };
    const before = [claim(ADA, 1), claimOf(bos, 2)];
    /* RED WHEN: a seat scoped to one vault seats somebody on another vault, or on every vault. */
    expect(judged(gil([V2]), before)).toBe('vaults-beyond-the-inviter');
    expect(judged(gil(undefined), before)).toBe('vaults-beyond-the-inviter');
    /* Within its own vault it seats; and the founding seat, at every vault, seats on any. */
    expect(judged(gil([V1]), before)).toBe('applied');
    expect(
      judged(
        entryFor({
          ...DEE,
          person: 'dee',
          signingSecret: DEE.signing.secret,
          invited: forDee({ vaults: [V2], invite: undefined })
        }),
        before
      )
    ).not.toBe('vaults-beyond-the-inviter');
  });

  it('an entry is believed only for the leaf its invitation names', () => {
    /* RED WHEN: a seat added from a code is entered at another leaf than the one its code carried. */
    expect(judged(deesWith(forDee({ leaf: CY.seat as Hex })))).toBe('invited-another-leaf');
    expect(judged(deesWith(forDee()))).toBe('applied');
  });
});

describe("AN ENTRY, AS A MEMBER'S DEVICE BELIEVES IT: ITS PROOF OPENED, ITS WALLET'S SIGNATURE CHECKED, AND ITS OPENING PROVING ITS KEY FOR ITS SEAT", () => {
  const chain = chainOf([ADA, BO]);
  const believed = (...filings: DirectoryFiling[]) =>
    believedDirectory(CO, filings, LABEL, ACCOUNT).seats.map((x) => x.seat);

  it("a seat's entry is believed by the wallet key its leaf was made for, and holds that key and its opening", () => {
    const dir = believedDirectory(CO, [claim(ADA, 1)], LABEL, ACCOUNT, { approvals: 1, seatBar: 1, seats: [ADA.seat] });
    /* RED WHEN: a device believes a seat's entry by anything but its opening, or keeps no key for it. */
    expect(dir.seats.map((x) => [x.seat, x.committeeKey?.value, x.opening?.blinding])).toEqual([
      [ADA.seat, ADA.committeeKey.value, ADA.opening.blinding]
    ]);
  });

  it('LEAVES OUT an entry the server made up, or one its wallet signed for another label or account', () => {
    /* RED WHEN: an entry is believed without its statement verifying against its wallet key: a fresh filing key for Ada's seat. */
    const fresh = newSigningKeypair();
    const forged = entryFor({
      ...ADA,
      person: 'ada',
      signingSecret: fresh.secret,
      statement: { ...ADA.statement, signingKey: fresh.publicKey }
    });
    expect(believed(claimOf(forged, 1))).toEqual([]);
    expect(
      refusal(() =>
        applyFiling(emptyDirectory(CO), claimOf(forged, 1), { label: LABEL, account: ACCOUNT, chain: null })
      )
    ).toBe('entry-not-signed');
    /* RED WHEN: a statement signed for another company's label is taken for this one. */
    const elsewhere = seatOf('ada', 1, companyLabelFrom(`co_${'d2'.repeat(32)}`));
    expect(
      refusal(() =>
        applyFiling(emptyDirectory(CO), claim(elsewhere, 1), { label: LABEL, account: ACCOUNT, chain: null })
      )
    ).toBe('entry-not-signed');
    /* RED WHEN: an entry is believed for an account its wallet did not sign for, its statement relabelled to this one. */
    const identity = identityFromSecret(new Uint8Array(32).fill(1));
    const signedElsewhere = signDirectoryEntry(
      identity,
      LABEL,
      accountAddressFrom('ad'.repeat(32)),
      new Uint8Array(32).fill(101),
      ADA.signing.publicKey,
      ADA.seat
    );
    const relabelled = entryFor({
      ...ADA,
      person: 'ada',
      signingSecret: ADA.signing.secret,
      statement: { ...signedElsewhere, account: ACCOUNT }
    });
    expect(
      refusal(() =>
        applyFiling(emptyDirectory(CO), claimOf(relabelled, 1), { label: LABEL, account: ACCOUNT, chain: null })
      )
    ).toBe('entry-not-signed');
  });

  it("LEAVES OUT an entry whose proof is not sealed under the company's key as this device holds it", () => {
    const sealedElsewhere = entryFor({
      ...ADA,
      person: 'ada',
      signingSecret: ADA.signing.secret,
      viewingKey: '6e'.repeat(32) as Hex
    });
    /* RED WHEN: a device believes an entry whose proof it could not open. */
    expect(
      refusal(() =>
        applyFiling(emptyDirectory(CO), claimOf(sealedElsewhere, 1), { label: LABEL, account: ACCOUNT, chain: null })
      )
    ).toBe('entry-not-opened');
    expect(believed(claimOf(sealedElsewhere, 1))).toEqual([]);
  });

  it("LEAVES OUT an entry whose wallet key is on the committee but is not the one its seat's leaf was made for", () => {
    /* Mal's wallet key is on the committee; her wallet signs an entry for Ada's seat, kept by the server first. */
    const MAL = seatOf('mal', 7);
    const device = (entry: DirectoryEntry) =>
      refusal(() =>
        applyFiling(emptyDirectory(CO), claimOf(entry, 1), {
          label: LABEL,
          account: ACCOUNT,
          chain: chainOf([ADA, BO], 1, [MAL]),
          who: who('mal', ['ada', 'bo', 'mal'])
        })
      );
    /* RED WHEN: a key on the committee but not in its seat's leaf is believed, carrying the seat's own opening. */
    expect(device(malFor(MAL, ADA.seat, ADA.opening))).toBe('key-not-in-its-leaf');
    /*
     * RED WHEN: an opening naming Mal's key, whose blinding is not the hash of that key under its salt, is believed: its
     * public key, blinding and scope are Ada's, so its leaf is her seat and only the blinding check stands between them.
     */
    const named = { ...ADA.opening, walletKey: { tag: 'schnorr', value: MAL.committeeKey.value } };
    expect(leafOfTheContract(named)).toBe(ADA.seat);
    expect(device(malFor(MAL, ADA.seat, named))).toBe('key-not-in-its-leaf');
    /* RED WHEN: a device believes it, replaying the same filing - and so a squatter the server kept first takes the seat. */
    expect(believed(claimOf(malFor(MAL, ADA.seat, ADA.opening), 1), claim(ADA, 2))).toEqual([ADA.seat]);
  });

  it('LEAVES OUT every entry where nothing worked out the leaf its opening makes', () => {
    /* RED WHEN: an entry is believed with no leaf to check its opening against. */
    expect(
      believedWith(
        CO,
        [claim(ADA, 1)],
        LABEL,
        ACCOUNT,
        asMember(() => null)
      ).seats
    ).toEqual([]);
  });

  it('LEAVES OUT a second entry under one wallet key, though each opening proves its own seat', () => {
    /* RED WHEN: one wallet enters two seats, each made for its key, so its key stands for two signers. */
    const adasWallet = identityFromSecret(new Uint8Array(32).fill(1));
    const adasSecond = seatOpenedFor(ADA.committeeKey, 51);
    const fresh = newSigningKeypair();
    const boByAda = entryFor({
      person: 'bo',
      committeeKey: ADA.committeeKey,
      opening: adasSecond.opening,
      signingSecret: fresh.secret,
      statement: signDirectoryEntry(
        adasWallet,
        LABEL,
        ACCOUNT,
        new Uint8Array(32).fill(150),
        fresh.publicKey,
        adasSecond.seat
      )
    });
    const dir = applyFiling(emptyDirectory(CO), claim(ADA, 1), { label: LABEL, account: ACCOUNT, chain: null });
    expect(refusal(() => applyFiling(dir, claimOf(boByAda, 2), { label: LABEL, account: ACCOUNT, chain: null }))).toBe(
      'key-taken'
    );
    /* The server, which holds no wallet key, keeps it; the device does not believe it. */
    const kept = atTheServer(emptyDirectory(CO), claim(ADA, 1), {
      label: LABEL,
      account: ACCOUNT,
      chain: { ...chain, seats: { ...chain.seats, seats: [...chain.seats.seats, adasSecond.seat] } },
      who: who('ada')
    });
    expect(
      refusal(() =>
        atTheServer(kept, claimOf(boByAda, 2), {
          label: LABEL,
          account: ACCOUNT,
          chain: { ...chain, seats: { ...chain.seats, seats: [...chain.seats.seats, adasSecond.seat] } },
          who: who('bo')
        })
      )
    ).toBe('applied');
  });
});

describe("A SEAT'S ROLE AND RIGHTS ARE THE ONES ITS INVITATION GAVE: NO CHANGE TO THE DIRECTORY CHANGES THEM", () => {
  const chain = chainOf([ADA, BO], 1);
  const dir = withAll([ADA, BO]);

  it("a quorum-signed change naming a seat's new role is refused at the service and on a member's device, and every seat keeps its role and rights", () => {
    /* A role changes only by removing the seat and inviting the person again at the new role. */
    const roleChange = signedAsIs(dir, { kind: 'role', seat: BO.seat, role: 'approver', threshold: 1 }, [ADA]);
    /* RED WHEN: the service keeps a change that gives a seated signer another role. */
    expect(
      refusal(() => atTheServer(dir, roleChange, { label: LABEL, account: ACCOUNT, chain, who: who('ada') }))
    ).toBe('not-a-change');
    /* RED WHEN: a member's device gives a seat a role its invitation did not, keeping the rights it was seated with. */
    expect(refusal(() => applyFiling(dir, roleChange, { label: LABEL, account: ACCOUNT, chain }))).toBe('not-a-change');
    const replayed = directoryReplayed(CO, [claim(ADA, 1), claim(BO, 2), roleChange], LABEL, ACCOUNT, {
      approvals: 1,
      seatBar: 1,
      seats: [ADA.seat, BO.seat]
    });
    expect(replayed.refused.get(3)).toBe('not-a-change');
    expect(replayed.dir.seats.map((x) => [x.person, x.role, x.rights])).toEqual(
      dir.seats.map((x) => [x.person, x.role, x.rights])
    );
  });
});
