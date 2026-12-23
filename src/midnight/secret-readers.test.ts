import { identityFromSecret } from 'midnight-identity';
import { committeeKeyFor } from 'midnight-identity/profile/committee-key';
import { signRecordsKey } from 'midnight-identity/profile/records-key';
import type { RosterVaultKeys } from 'vaults-core/core/vault-keys.js';
import { recordsKeypairFrom } from 'vaults-core/midnight/company-nonce-secret.js';
import {
  READER_REFUSAL,
  readerRefusalOf,
  rosterRefusalOf,
  type RosterToCheck,
  type SecretReadersToCheck
} from 'vaults-core/midnight/secret-readers.js';
import { accountAddressFrom, companyLabelFrom } from 'vaults-core/testing/branded-ids.js';
import { leafOfTheContract, seatOpenedFor } from 'vaults-web-shared/testing/directory-seats.js';
import { describe, expect, it } from 'vitest';

/* Every seat a vault's secret is sealed to, and every signer's keys, checked on the device that approves it; each check
 * reads only what it is handed. */
const whyNot = (input: SecretReadersToCheck): string | null => readerRefusalOf(input)?.says ?? null;
const CO = companyLabelFrom(`co_${'c1'.repeat(32)}`);
const ACCOUNT = 'ac'.repeat(32);
const ACCOUNT_ADDRESS = accountAddressFrom(ACCOUNT);
const leaf = (n: number): string => n.toString(16).padStart(2, '0').repeat(32);
const signer = (n: number, name: string, given?: string) => {
  const identity = identityFromSecret(new Uint8Array(32).fill(n));
  const companyKey = new Uint8Array(32).fill(n + 100);
  const committeeKey = committeeKeyFor(identity, CO) as { tag: string; value: string };
  /* Each signer's seat as a seating device makes it: its leaf commits to their wallet key, and its opening shows that. */
  const { seat: made, opening } = seatOpenedFor(committeeKey, n);
  const seat = given ?? made;
  const statement = signRecordsKey(identity, CO, ACCOUNT_ADDRESS, companyKey, seat);
  const entry: RosterVaultKeys = {
    signerId: name.toLowerCase(),
    userId: name.toLowerCase(),
    name,
    filingKey: '00'.repeat(32),
    keys: {
      committeeKey,
      recordsKey: statement.recordsKey,
      recordsKeyStatement: statement.signature,
      recordsKeySeat: statement.seat
    }
  };
  return { identity, companyKey, committeeKey, statement, entry, seat, opening };
};
const ada = signer(1, 'Ada');
const bo = signer(2, 'Bo');
const cy = signer(3, 'Cy');
const all = [ada, bo, cy];

const VAULT = '9a'.repeat(32);
/* The vault, as the signer's own wallet read it off the vault: pinned to the account. */
const vaultRead = (over: Partial<{ vault: string; account: string }> = {}) => ({
  vault: VAULT,
  account: ACCOUNT,
  ...over
});
/* The seats the account holds and the vault, as one wallet read them. */
const seatsOf = (seats: readonly string[]) => ({ seats, vault: vaultRead() });

/* The company's directory as this device believes it: each seat's entry with its opening, and the compiled `signerLeaf`. */
const directoryOf = (seats: readonly { seat: string; opening: (typeof ada)['opening'] }[]) => ({
  seats: seats.map((s) => ({ seat: s.seat, opening: s.opening, retired: null })),
  leafOf: leafOfTheContract
});
/* A run sealed to every seat the account holds, read by the signer's wallet, each seat named as the roster names it. */
const good = (): SecretReadersToCheck => ({
  readers: all.map((s) => s.seat),
  seats: seatsOf(all.map((s) => s.seat)),
  sealable: all.map((s) => s.seat),
  vault: VAULT,
  account: ACCOUNT,
  names: new Map(all.map((s) => [s.seat, s.entry.name]))
});
/* The account as read, with the vault read some other way. */
const withVault = (vault: ReturnType<typeof vaultRead> | null): SecretReadersToCheck => ({
  ...good(),
  seats: { ...good().seats!, vault }
});
/* Every signer's keys from the roster, against the seats the account holds and the directory believed. */
const goodRoster = (): RosterToCheck => ({
  company: CO,
  roster: all.map((s) => s.entry),
  account: ACCOUNT,
  seats: seatsOf(all.map((s) => s.seat)),
  directory: directoryOf(all)
});
const rosterWhyNot = (over: Partial<RosterToCheck>): string | null =>
  rosterRefusalOf({ ...goodRoster(), ...over })?.says ?? null;
const rosterCode = (over: Partial<RosterToCheck>) => rosterRefusalOf({ ...goodRoster(), ...over })?.code ?? null;

describe("A SECRET RUN'S READERS, CHECKED BEFORE THIS DEVICE APPROVES IT", () => {
  it('passes a run sealed to exactly the seats the account holds, each once, in any order', () => {
    expect(whyNot(good())).toBeNull();
    /* The order the run holds them in is the run's own. */
    expect(whyNot({ ...good(), readers: [...good().readers].reverse() })).toBeNull();
    /* Spelled in capitals, a seat is the same seat. */
    expect(whyNot({ ...good(), readers: good().readers.map((r) => r.toUpperCase()) })).toBeNull();
  });

  it('A SEAT THE SERVICE SUBSTITUTES IS REFUSED BEFORE APPROVAL, AND THE SIGNER IT LEAVES OUT IS NAMED', () => {
    /* The service puts a seat of its own in Bo's place in the run: the account does not hold it. */
    const readers = [ada.seat, leaf(0x5e), cy.seat];
    /* RED WHEN: a reader the account does not seat passes. */
    expect(whyNot({ ...good(), readers })).toMatch(/also be sealed to 1 key that no signer of this company signed for/);
    /* RED WHEN: a signer the run drops is not named as the roster names them. */
    expect(whyNot({ ...good(), readers: [ada.seat, cy.seat] })).toMatch(/would not be sealed to Bo, so they could not/);
    expect(whyNot({ ...good(), readers: [ada.seat] })).toMatch(
      /would not be sealed to Bo, Cy, so those signers could not/
    );
    /* RED WHEN: one reader listed twice stands in for another. */
    expect(whyNot({ ...good(), readers: [ada.seat, ada.seat, cy.seat] })).toMatch(/sealed twice to the same signer/);
  });

  it('A ROSTER THAT DID NOT READ DOES NOT STOP THE CHECK: a signer left out is counted, a seat with no name is given by its seat', () => {
    /* RED WHEN: the check rests on the roster, so a run is refused, or passed, because the roster did not read. */
    expect(whyNot({ ...good(), names: null })).toBeNull();
    /* RED WHEN: with no roster to name them, the signer left out goes unsaid. */
    expect(whyNot({ ...good(), names: null, readers: [ada.seat, cy.seat] })).toMatch(
      /would not be sealed to 1 signer the company's account holds, so they could not/
    );
    /* RED WHEN: a seat the roster gives no name for is left out of what the person reads. */
    expect(whyNot({ ...good(), names: new Map([[ada.seat, 'Ada']]), readers: [ada.seat] })).toMatch(
      new RegExp(`would not be sealed to ${bo.seat}, ${cy.seat}, so those signers`)
    );
  });

  it('A SEAT HELD WITH NO SEALING KEY PUBLISHED IS NOT OWED A COPY, AND IS REFUSED AS A READER', () => {
    /* Cy holds a seat and has published no sealing key on the account. */
    const sealable = [ada.seat, bo.seat];
    /* RED WHEN: a run that leaves out only a seat with no published key is refused, so creation waits on that signer. */
    expect(whyNot({ ...good(), sealable, readers: [ada.seat, bo.seat] })).toBeNull();
    /* RED WHEN: a copy sealed to a seat that published no key passes, so a key no signer published reads the secret. */
    expect(readerRefusalOf({ ...good(), sealable })?.code).toBe(READER_REFUSAL.readerNotASigner);
    /* RED WHEN: a seat that published a key may be left out. */
    expect(readerRefusalOf({ ...good(), sealable, readers: [ada.seat] })?.code).toBe(READER_REFUSAL.signerLeftOut);
  });

  it('A SIGNER WHO HAS LEFT IS REFUSED AS A READER, BY THE SEATS THE ACCOUNT HOLDS', () => {
    /* Cy has left: the account seats two. */
    const seats = seatsOf([ada.seat, bo.seat]);
    /* RED WHEN: the two who remain are refused. */
    expect(whyNot({ ...good(), seats, readers: [ada.seat, bo.seat] })).toBeNull();
    /* RED WHEN: a signer who has left is still a reader. */
    expect(readerRefusalOf({ ...good(), seats })?.code).toBe(READER_REFUSAL.readerNotASigner);
  });

  it("NO COMMITTEE IS READ: WHOEVER THE SUPER ADMINS PUT ON THE ACCOUNT'S OR THE VAULT'S, AT ANY THRESHOLD, CHANGES NOTHING", () => {
    const temporary = { tag: 'schnorr', value: '77'.repeat(32) };
    /* RED WHEN: the reader check reads any committee the wallet carries: a key no seat was made for, one listed twice, or the vault's own. */
    for (const committees of [
      { committee: [temporary], threshold: 1, vault: { ...vaultRead(), committee: [temporary], threshold: 1 } },
      {
        committee: [ada.committeeKey, ada.committeeKey, bo.committeeKey],
        threshold: 2,
        vault: { ...vaultRead(), committee: [ada.committeeKey, ada.committeeKey], threshold: 2 }
      },
      {
        committee: all.map((s) => s.committeeKey),
        threshold: 2,
        vault: { ...vaultRead(), committee: [bo.committeeKey, temporary], threshold: 1 }
      }
    ]) {
      expect(readerRefusalOf({ ...good(), seats: { ...good().seats!, ...committees } })).toBeNull();
      expect(rosterRefusalOf({ ...goodRoster(), seats: { ...goodRoster().seats!, ...committees } })).toBeNull();
    }
    /* RED WHEN: a device whose wallet read nothing approves anyway. */
    expect(whyNot({ ...good(), seats: null })).toMatch(/wallet has not read who holds this vault on the chain/);
    expect(rosterWhyNot({ seats: null })).toMatch(/wallet has not read who holds this company's account/);
  });

  it("THE VAULT IS THE ONE THE SIGNER'S OWN WALLET READ: none read, another vault read, or one pinned to another account, is refused", () => {
    /* RED WHEN: the vault is taken as held with no read of it by the signer's wallet - from a service's report, say. */
    expect(readerRefusalOf(withVault(null))?.code).toBe('wallet-read-nothing');
    expect(readerRefusalOf({ ...good(), seats: { seats: good().seats!.seats } })?.code).toBe('wallet-read-nothing');
    /* RED WHEN: a read of some other vault, held as it should be, stands in for this one. */
    expect(readerRefusalOf(withVault(vaultRead({ vault: '9b'.repeat(32) })))?.code).toBe('wallet-read-nothing');
    /* RED WHEN: a vault pinned to another company's account passes. */
    expect(readerRefusalOf(withVault(vaultRead({ account: 'ad'.repeat(32) })))).toEqual({
      code: 'vault-not-the-companys',
      says: expect.stringMatching(/belongs to a different company account/)
    });
    /* Spelled in capitals, it is the same vault and the same account. */
    expect(
      readerRefusalOf({ ...withVault(vaultRead({ vault: VAULT.toUpperCase() })), account: ACCOUNT.toUpperCase() })
    ).toBeNull();
  });

  it('names the kind of each refusal, so a screen can say what resolves it', () => {
    const code = (over: Partial<SecretReadersToCheck>) => readerRefusalOf({ ...good(), ...over })?.code ?? null;
    /* RED WHEN: a refusal is filed under a kind whose remedy is not its own. */
    expect(code({})).toBeNull();
    expect(code({ seats: null })).toBe(READER_REFUSAL.walletReadNothing);
    expect(code({ seats: { ...good().seats!, vault: vaultRead({ account: 'ad'.repeat(32) }) } })).toBe(
      'vault-not-the-companys'
    );
    expect(code({ readers: [ada.seat, bo.seat, cy.seat, leaf(0x60)] })).toBe('reader-not-a-signer');
    expect(code({ readers: [ada.seat, ada.seat, bo.seat, cy.seat] })).toBe('reader-not-a-signer');
    expect(code({ readers: [ada.seat, bo.seat] })).toBe('signer-left-out');
  });
});

describe("EVERY SIGNER'S KEYS, CHECKED AGAINST THE ACCOUNT BEFORE A VAULT IS MADE OR ITS FIRST SECRET APPROVED", () => {
  it('passes every signer whose records key their own wallet signed for their seat', () => {
    expect(rosterWhyNot({})).toBeNull();
    /* The key signed for is the key the company's records are sealed to. */
    expect(ada.statement.recordsKey).toBe(recordsKeypairFrom(ada.companyKey).publicKey);
  });

  it("A KEY THAT IS NOT A SIGNER'S OWN IS REFUSED: the roster's key for a signer must carry their wallet's signature for their seat", () => {
    const swapped = recordsKeypairFrom(new Uint8Array(32).fill(0x5f)).publicKey;
    /* The service rewrote Bo's roster entry with its own records key and kept Bo's signature beside it. */
    const roster = [ada.entry, { ...bo.entry, keys: { ...bo.entry.keys!, recordsKey: swapped } }, cy.entry];
    /* RED WHEN: the statement is not checked against the records key it sits beside. */
    expect(rosterWhyNot({ roster })).toMatch(/was not signed by Bo's own wallet/);
    /* RED WHEN: the statement is not checked against the seat it sits beside. */
    const moved = [ada.entry, { ...bo.entry, keys: { ...bo.entry.keys!, recordsKeySeat: cy.seat } }, cy.entry];
    expect(rosterWhyNot({ roster: moved })).toMatch(/was not signed by Bo's own wallet/);
    /* RED WHEN: a statement signed by a key the service made, with that key put in as Bo's wallet key, passes - Bo's seat was not made for it. */
    const impostor = signer(9, 'Bo', bo.seat);
    expect(rosterWhyNot({ roster: [ada.entry, impostor.entry, cy.entry] })).toMatch(
      /the wallet key that signed Bo's records key is not the one their seat on the company's account was made for/
    );
  });

  it('A SIGNER WHO HAS NOT GIVEN OR SIGNED THEIR KEYS YET IS PASSED OVER, SO A VAULT DOES NOT WAIT ON THEM', () => {
    /* RED WHEN: an entry with no keys, no statement or no seat for it stops a vault being made. */
    for (const keys of [
      null,
      { ...bo.entry.keys!, recordsKeyStatement: null },
      { ...bo.entry.keys!, recordsKeySeat: null }
    ]) {
      expect(rosterWhyNot({ roster: [ada.entry, { ...bo.entry, keys }, cy.entry] })).toBeNull();
    }
    /* RED WHEN: a signer the roster gives no keys for at all stops a vault being made. */
    expect(rosterWhyNot({ roster: [ada.entry, cy.entry] })).toBeNull();
  });

  it('A SIGNER WHO HAS LEFT IS REFUSED BY THE SEATS THE ACCOUNT HOLDS', () => {
    /* Cy has left: the account seats two. */
    const seats = seatsOf([ada.seat, bo.seat]);
    /* RED WHEN: the two who remain are refused. */
    expect(rosterWhyNot({ seats, roster: [ada.entry, bo.entry] })).toBeNull();
    /* RED WHEN: a signer who has left still passes. */
    expect(rosterWhyNot({ seats })).toMatch(
      /the seat Cy's wallet signed their records key for is not one the company's account holds now/
    );
  });

  it("A SWAP AT THE SAME COUNT - CY OUT, DEE IN - WITH CY'S OLD GENUINE STATEMENT REPLAYED BY THE SERVICE, IS REFUSED", () => {
    /* Cy was replaced by Dee, yet the service serves the roster as before, with Cy's genuine statement. */
    const dee = signer(4, 'Dee');
    /* RED WHEN: the check counts seats and does not hold each statement's seat to the seats the account holds now. */
    expect(rosterRefusalOf({ ...goodRoster(), seats: seatsOf([ada.seat, bo.seat, dee.seat]) })).toEqual({
      code: 'seat-not-held',
      says: expect.stringMatching(
        /the seat Cy's wallet signed their records key for is not one the company's account holds now/
      )
    });
  });

  it('A STATEMENT FOR A SEAT NO LONGER HELD IS REFUSED, AND TWO STATEMENTS FOR ONE SEAT ARE TOO', () => {
    /* Bo was seated again (a change of rights): the old seat is gone, the statement still names it. */
    /* RED WHEN: a statement for a seat the account no longer holds passes. */
    expect(rosterCode({ seats: seatsOf([ada.seat, leaf(0x77), cy.seat]) })).toBe('seat-not-held');
    /* RED WHEN: two entries signed for one seat both count. */
    const twice = signer(2, 'Bo', ada.seat);
    expect(rosterWhyNot({ roster: [ada.entry, twice.entry, cy.entry] })).toMatch(/signed for the same seat/);
  });

  it("A STATEMENT A SIGNER'S WALLET SIGNED FOR ANOTHER ACCOUNT CARRYING THE LABEL IS REFUSED", () => {
    const elsewhere = signRecordsKey(bo.identity, CO, accountAddressFrom('ad'.repeat(32)), bo.companyKey, bo.seat);
    const boElsewhere = { ...bo.entry, keys: { ...bo.entry.keys!, recordsKeyStatement: elsewhere.signature } };
    /* RED WHEN: a statement is checked for any account but the one this device is approving for. */
    expect(rosterCode({ roster: [ada.entry, boElsewhere, cy.entry] })).toBe('not-signed');
  });

  /* Bo's wallet holds a second seat, made for its key, in Cy's place: two seats, one wallet key. */
  const boAgain = seatOpenedFor(bo.committeeKey, 52);
  const boTwice = {
    seats: seatsOf([ada.seat, bo.seat, boAgain.seat]),
    directory: directoryOf([ada, bo, boAgain]),
    twin: {
      ...cy.entry,
      keys: {
        ...bo.entry.keys!,
        recordsKeySeat: boAgain.seat,
        recordsKeyStatement: signRecordsKey(bo.identity, CO, ACCOUNT_ADDRESS, bo.companyKey, boAgain.seat).signature
      }
    }
  };

  it('two seated signers giving one wallet key is refused', () => {
    /* RED WHEN: one wallet key holding two seats counts as two signers. */
    expect(
      rosterWhyNot({ seats: boTwice.seats, directory: boTwice.directory, roster: [ada.entry, bo.entry, boTwice.twin] })
    ).toMatch(/two seated signers give the same wallet key/);
  });

  it('names the kind of each refusal, so a screen can say what resolves it', () => {
    /* RED WHEN: a refusal is filed under a kind whose remedy is not its own. */
    expect(rosterCode({})).toBeNull();
    expect(rosterCode({ seats: null })).toBe(READER_REFUSAL.walletReadNothing);
    expect(rosterCode({ directory: null })).toBe(READER_REFUSAL.directoryUnread);
    expect(
      rosterCode({
        roster: [ada.entry, { ...bo.entry, keys: { ...bo.entry.keys!, recordsKeySeat: cy.seat } }, cy.entry]
      })
    ).toBe('not-signed');
    expect(rosterCode({ seats: seatsOf([ada.seat, leaf(0x77), cy.seat]) })).toBe('seat-not-held');
    /* The service's roster against the chain's seats: one signer twice. */
    expect(
      rosterCode({ seats: boTwice.seats, directory: boTwice.directory, roster: [ada.entry, bo.entry, boTwice.twin] })
    ).toBe('roster-not-the-chains');
  });
});

describe("A SIGNER'S KEY IS THE WALLET KEY THEIR SEAT WAS MADE FOR, AS THEIR ENTRY'S OPENING SHOWS, NEVER THE COMMITTEE", () => {
  it("REFUSES a wallet key that is not the one its seat's leaf was made for", () => {
    /* The service puts Mal's statement, for Bo's seat, in Bo's place. */
    const mal = signer(7, 'Bo', bo.seat);
    const roster = [ada.entry, mal.entry, cy.entry];
    /* RED WHEN: a key not in its seat's leaf is accepted. */
    expect(rosterCode({ roster })).toBe('not-signed');
    /* RED WHEN: a directory entry whose opening is not of its seat's leaf proves the key it names. */
    const forged = {
      ...goodRoster().directory!,
      seats: goodRoster().directory!.seats.map((x) =>
        x.seat === bo.seat ? { ...x, opening: { ...mal.opening, walletKey: mal.committeeKey } } : x
      )
    };
    expect(rosterCode({ roster, directory: forged })).toBe('not-signed');
    /* RED WHEN: a retired seat's entry still proves its key. */
    const retired = {
      ...goodRoster().directory!,
      seats: goodRoster().directory!.seats.map((x) => (x.seat === bo.seat ? { ...x, retired: {} } : x))
    };
    expect(rosterCode({ directory: retired })).toBe('not-signed');
    /* RED WHEN: with nothing to work the leaves out, an opening proves its key. */
    expect(rosterCode({ directory: { ...goodRoster().directory!, leafOf: null } })).toBe('not-signed');
  });
});
