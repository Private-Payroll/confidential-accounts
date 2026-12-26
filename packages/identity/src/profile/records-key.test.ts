import * as L from '@midnightntwrk/ledger-v9';
import { x25519 } from '@noble/curves/ed25519.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { describe, expect, it } from 'vitest';

import { identityFromSecret } from '../keys/derivation.js';
import { committeeKeyFor, committeeSigningKeyFor } from './committee-key.js';
import { type AccountAddress, companyLabelOf, readAccountAddress } from './company-label.js';
import {
  DIRECTORY_ENTRY_STATEMENT_TAG,
  directoryEntrySignedBy,
  directoryEntryStatementBytes,
  HOLDERS_ANSWER_SCHEMA,
  holdersAnswerFor,
  type LeafOf,
  readHoldersAnswer,
  readRecordsKeyAnswer,
  RECORDS_KEY_ANSWER_SCHEMA,
  RECORDS_KEY_STATEMENT_TAG,
  recordsKeyAnswerFor,
  RecordsKeyRefused,
  recordsKeySignedBy,
  recordsKeyStatementBytes,
  recordsPublicKeyOf,
  SEAT_BLINDING_DOMAIN,
  seatBlinding,
  type SeatOpening,
  signDirectoryEntry,
  signRecordsKey,
  walletKeyProvedBy
} from './records-key.js';
import {
  type HoldersRequest,
  MOST_READER_NAME,
  MOST_ROLES_ASKED,
  MOST_SECRET_READERS,
  parseAsk,
  type RecordsKeyRequest,
  type UnlockRequest
} from './request.js';
import { unlockKeyFor } from './unlock.js';

/* A signer's records key and seat, signed by their wallet with the committee key the chain lists for them,
 * and checked by anybody holding the statement, the committee key and the company's label. */
const me = identityFromSecret(new Uint8Array(32).fill(3));
const somebodyElse = identityFromSecret(new Uint8Array(32).fill(9));
const CO = companyLabelOf(new Uint8Array(32).fill(0xc1));
const OTHER_CO = companyLabelOf(new Uint8Array(32).fill(0xd2));
const accountAt = (byte: string): AccountAddress => {
  const read = readAccountAddress(byte.repeat(32));
  if (read === null) throw new Error('that is not an account address');
  return read;
};
const ACCOUNT = accountAt('a7');
const SEAT = '5e'.repeat(32);
const ANOTHER_SEAT = '6f'.repeat(32);
const companyKey = new Uint8Array(32).fill(4);
const PAGE = 'https://payroll.example';
const NOW = 1_755_000_000_000;
/** The records-key ask of a page for the seat `SEAT`, as a wallet reads it, with `over` replacing any of its fields. */
const recordsKeyAsk = (over: Record<string, unknown> = {}): RecordsKeyRequest => {
  const parsed = parseAsk(
    {
      schema: 'midnight-identity/disclosure-request/v1',
      kind: 'records-key',
      requester: { name: 'Payroll', rdns: 'example.payroll' },
      purpose: 'To check your records key.',
      nonce: 'r1',
      expiresAt: NOW + 60_000,
      company: CO,
      account: ACCOUNT,
      seat: SEAT,
      ...over
    },
    PAGE,
    NOW
  );
  if (parsed.kind !== 'records-key') throw new Error('the ask is not a records-key ask');
  return parsed;
};
/** The unlock ask of the same page for the company of `request`, whose key the company's records open under. */
const unlockOf = (request: RecordsKeyRequest | HoldersRequest): UnlockRequest => ({ ...request, kind: 'unlock' });
const hex = (b: Uint8Array): string => Buffer.from(b).toString('hex');
const flip = (h: string, at = 0): string => h.slice(0, at) + (h[at] === '0' ? '1' : '0') + h.slice(at + 1);
/*
 * The leaf an opening makes is the account's own `signerLeaf`, which the caller supplies; any function of the
 * opening's public key, blinding and scope stands for it here, since only whether it matches the seat is read.
 */
const leafOf: LeafOf = (o) => hex(sha256(new TextEncoder().encode(`${o.publicKey}:${o.blinding}:${o.scope}`)));
/** A seat made for `walletKey` under `salt`, as a seating device makes one, with the leaf `leafOf` makes of it. */
const seatMadeFor = (
  walletKey: { tag: string; value: string },
  salt: string
): { seat: string; opening: SeatOpening } => {
  const opening: SeatOpening = {
    publicKey: '2c'.repeat(32),
    scope: '3d'.repeat(32),
    blinding: seatBlinding(walletKey, salt),
    walletKey: { tag: 'schnorr', value: walletKey.value },
    salt
  };
  return { seat: leafOf(opening)!, opening };
};

describe("A SEAT'S OPENING PROVES THE WALLET KEY ITS LEAF WAS MADE FOR, AND NO OTHER", () => {
  const mine = committeeKeyFor(me, CO);
  const theirs = committeeKeyFor(somebodyElse, CO);
  const { seat, opening } = seatMadeFor(mine, '11'.repeat(32));

  it('the blinding is the hash of the key and the salt, under its own domain', () => {
    /* RED WHEN: the blinding is made any other way: without the domain, the key or the salt. */
    const enc = new TextEncoder();
    const bytes = new Uint8Array([
      ...enc.encode(SEAT_BLINDING_DOMAIN),
      0,
      ...enc.encode('schnorr'),
      0,
      ...Buffer.from(mine.value, 'hex'),
      ...Buffer.from('11'.repeat(32), 'hex')
    ]);
    expect(opening.blinding).toBe(hex(sha256(bytes)));
    /* RED WHEN: two salts, or two keys, give one blinding. */
    expect(seatBlinding(mine, '12'.repeat(32))).not.toBe(opening.blinding);
    expect(seatBlinding(theirs, '11'.repeat(32))).not.toBe(opening.blinding);
    /* RED WHEN: a key that is not a schnorr key, or a salt that is not 32 bytes, makes a blinding. */
    expect(() => seatBlinding({ tag: 'ecdsa', value: mine.value }, '11'.repeat(32))).toThrow(/Nothing was made/);
    expect(() => seatBlinding(mine, '11'.repeat(31))).toThrow(/Nothing was made/);
  });

  it('proves the key for the seat its leaf is, and nothing for any other key or seat', () => {
    expect(walletKeyProvedBy(opening, seat, leafOf)).toEqual({ tag: 'schnorr', value: mine.value });
    /* RED WHEN: the opening names another key, its leaf unchanged: the blinding is not that key's. */
    expect(walletKeyProvedBy({ ...opening, walletKey: theirs }, seat, leafOf)).toBeNull();
    /* RED WHEN: an opening for another seat proves a key for this one. */
    expect(walletKeyProvedBy(seatMadeFor(theirs, '11'.repeat(32)).opening, seat, leafOf)).toBeNull();
    /* RED WHEN: the leaf is not checked: another salt, its blinding true to it, makes another leaf. */
    const again = seatMadeFor(mine, '13'.repeat(32)).opening;
    expect(walletKeyProvedBy(again, seat, leafOf)).toBeNull();
    /* RED WHEN: an opening proves anything with no leaf worked out, or with a leaf that could not be. */
    expect(walletKeyProvedBy(opening, seat, null)).toBeNull();
    expect(walletKeyProvedBy(opening, seat, () => null)).toBeNull();
    expect(
      walletKeyProvedBy(opening, seat, () => {
        throw new Error('no');
      })
    ).toBeNull();
    /* RED WHEN: something that is not an opening proves anything. */
    expect(walletKeyProvedBy({ ...opening, salt: 'zz' }, seat, leafOf)).toBeNull();
    expect(walletKeyProvedBy(null, seat, leafOf)).toBeNull();
  });
});

describe('A RECORDS KEY AND A SEAT, SIGNED BY THE WALLET WITH THE COMMITTEE KEY', () => {
  const statement = signRecordsKey(me, CO, ACCOUNT, companyKey, SEAT);
  const mine = committeeKeyFor(me, CO);

  it("signs the records key the company key opens, worked out in the records' own domain", () => {
    /* RED WHEN: the key signed for is derived any other way than the company's records are sealed to it. */
    const secret = hkdf(
      sha256,
      companyKey,
      new TextEncoder().encode('confidential-accounts/company-records-wrapping/v1'),
      new Uint8Array(0),
      32
    );
    expect(statement.recordsKey).toBe(hex(x25519.getPublicKey(secret)));
    expect(recordsPublicKeyOf(companyKey)).toBe(statement.recordsKey);
    expect(statement.seat).toBe(SEAT);
    /* RED WHEN: a company key of zeros or of the wrong width yields a key. */
    expect(() => recordsPublicKeyOf(new Uint8Array(32))).toThrow(/Nothing was derived/);
    expect(() => recordsPublicKeyOf(new Uint8Array(31).fill(1))).toThrow(/Nothing was derived/);
  });

  it("checks against the signer's committee key for that company, and against nothing else", () => {
    /* RED WHEN: the check passes nothing, or the signing key is not the committee key. */
    expect(recordsKeySignedBy(CO, ACCOUNT, mine, statement)).toBe(true);
    /* RED WHEN: another person's committee key, or this person's for another company, passes. */
    expect(recordsKeySignedBy(CO, ACCOUNT, committeeKeyFor(somebodyElse, CO), statement)).toBe(false);
    expect(recordsKeySignedBy(CO, ACCOUNT, committeeKeyFor(me, OTHER_CO), statement)).toBe(false);
    /* RED WHEN: the label is not part of what is signed. */
    expect(recordsKeySignedBy(OTHER_CO, ACCOUNT, mine, statement)).toBe(false);
    /* RED WHEN: the records key is not part of what is signed - a key the service substitutes passes. */
    const substituted = recordsPublicKeyOf(new Uint8Array(32).fill(5));
    expect(recordsKeySignedBy(CO, ACCOUNT, mine, { ...statement, recordsKey: substituted })).toBe(false);
    /* RED WHEN: the seat is not part of what is signed - a statement from a seat somebody left passes for another. */
    expect(recordsKeySignedBy(CO, ACCOUNT, mine, { ...statement, seat: ANOTHER_SEAT })).toBe(false);
    /* RED WHEN: a signature with one bit changed passes. */
    expect(recordsKeySignedBy(CO, ACCOUNT, mine, { ...statement, signature: flip(statement.signature, 70) })).toBe(
      false
    );
  });

  it('never throws on what is not a statement, a committee key or a label', () => {
    expect(recordsKeySignedBy(CO, ACCOUNT, { tag: 'ecdsa', value: mine.value }, statement)).toBe(false);
    expect(recordsKeySignedBy(CO, ACCOUNT, { tag: 'schnorr', value: 'ab' }, statement)).toBe(false);
    // @ts-expect-error a bare string is not a label
    expect(recordsKeySignedBy('co_nope', ACCOUNT, mine, statement)).toBe(false);
    expect(recordsKeySignedBy(CO, ACCOUNT, mine, { ...statement, signature: 'zz' })).toBe(false);
    // @ts-expect-error null is not a statement
    expect(recordsKeySignedBy(CO, ACCOUNT, mine, null)).toBe(false);
    expect(
      recordsKeySignedBy(CO, ACCOUNT, mine, { ...statement, recordsKey: statement.recordsKey.toUpperCase() })
    ).toBe(false);
    expect(recordsKeySignedBy(CO, ACCOUNT, mine, { ...statement, seat: 'ab' })).toBe(false);
    expect(() => signRecordsKey(me, CO, ACCOUNT, companyKey, 'not a seat')).toThrow(/no records key was signed/);
  });

  it("IS NEVER A CHANGE TO A CONTRACT'S RULES, AND NO SUCH CHANGE IS EVER A STATEMENT", () => {
    const bytes = recordsKeyStatementBytes(CO, ACCOUNT, statement.recordsKey, SEAT)!;
    const tag = new TextEncoder().encode(RECORDS_KEY_STATEMENT_TAG);
    /* RED WHEN: what is signed does not begin with the statement's own tag. */
    expect(hex(bytes.subarray(0, tag.length))).toBe(hex(tag));
    /* RED WHEN: the account is not among what is signed. */
    expect(bytes).toHaveLength(tag.length + 1 + CO.length + 1 + 32 + 32 + 32);
    expect(hex(bytes.subarray(tag.length + 1 + CO.length + 1, tag.length + 1 + CO.length + 1 + 32))).toBe(ACCOUNT);
    /* The ledger's own signatures are made a different way: it does not take the statement's as one of its own even over these bytes. */
    expect(L.verifySignature(mine, bytes, { tag: 'schnorr', value: statement.signature })).toBe(false);
    /* A maintenance update this key would sign begins with the ledger's own tag, which is not the statement's. */
    const update = new L.MaintenanceUpdate(
      L.sampleContractAddress(),
      [new L.ReplaceAuthority(new L.ContractMaintenanceAuthority([mine], 1, 1n))],
      0n
    );
    const data = update.dataToSign;
    expect(hex(data.subarray(0, tag.length))).not.toBe(hex(tag));
    /* RED WHEN: the statement's signature would pass as the maintenance update's, or the reverse. */
    expect(L.verifySignature(mine, data, { tag: 'schnorr', value: statement.signature })).toBe(false);
    const maintenance = L.signData(committeeSigningKeyFor(me, CO), data);
    expect(L.verifySignature(mine, data, maintenance)).toBe(true);
    expect(recordsKeySignedBy(CO, ACCOUNT, mine, { ...statement, signature: maintenance.value })).toBe(false);
  });
});

describe('THE RECORDS-KEY ASK: SIGNED ONLY FOR A SEAT THE ACCOUNT HOLDS NOW, AND READ BACK BY THE PAGE THAT ASKED', () => {
  const seats = {
    committee: [committeeKeyFor(me, CO)],
    threshold: 1,
    seats: [ANOTHER_SEAT, SEAT]
  };
  const expecting = { atOrigin: PAGE, expectingNonce: 'r1', company: CO, account: ACCOUNT, seat: SEAT };

  it('SIGNS ONLY FOR THE ACCOUNT THIS WALLET PINNED FOR THE COMPANY WHEN IT CREATED IT, WHERE IT PINNED ONE', () => {
    /* RED WHEN: a wallet that pinned the company's account signs a records key or an entry for another account carrying the label. */
    expect(() =>
      recordsKeyAnswerFor(me, recordsKeyAsk({ signingKey: '3c'.repeat(32) }), seats, NOW, undefined, accountAt('a8'))
    ).toThrow(/other than the one this wallet kept as its account/);
    const answer = recordsKeyAnswerFor(
      me,
      recordsKeyAsk({ signingKey: '3c'.repeat(32) }),
      seats,
      NOW,
      undefined,
      ACCOUNT
    );
    expect(recordsKeySignedBy(CO, ACCOUNT, answer.committeeKey, answer.statement)).toBe(true);
    expect(answer.entry?.account).toBe(ACCOUNT);
  });

  it('A WALLET THAT KEPT NO ACCOUNT SIGNS NOTHING, WHATEVER INVITATION THE PAGE HANDS OVER, WHICH IS ONLY READ', () => {
    /* The inviting signer: their wallet key, the entry their wallet signed and their own seat's opening, as the invitation carries them. */
    const inviterKey = committeeKeyFor(somebodyElse, CO);
    const { seat: INVITER_SEAT, opening } = seatMadeFor(inviterKey, '7a'.repeat(32));
    const entry = signDirectoryEntry(
      somebodyElse,
      CO,
      ACCOUNT,
      new Uint8Array(32).fill(6),
      '2b'.repeat(32),
      INVITER_SEAT
    );
    const invitedBy = { committeeKey: inviterKey, statement: entry, opening };
    const onChain = { committee: seats.committee, threshold: 1, seats: [...seats.seats, INVITER_SEAT] };
    /* RED WHEN: a wallet with no account kept signs for an account the page named, with or without an invitation. */
    expect(() => recordsKeyAnswerFor(me, recordsKeyAsk({ invitedBy }), onChain, NOW, undefined, null)).toThrow(
      /has not kept an account for this company/
    );
    expect(() => recordsKeyAnswerFor(me, recordsKeyAsk(), onChain, NOW, undefined, null)).toThrow(
      /has not kept an account for this company/
    );
    const signed = recordsKeyAnswerFor(me, recordsKeyAsk({ invitedBy }), onChain, NOW, undefined, ACCOUNT);
    expect(recordsKeySignedBy(CO, ACCOUNT, signed.committeeKey, signed.statement)).toBe(true);
    /* RED WHEN: an invitation is read anywhere but on a records-key ask, or a malformed one is taken. */
    expect(() => recordsKeyAsk({ invitedBy: { ...invitedBy, statement: { ...entry, signature: 'zz' } } })).toThrow(
      /is not a signer's committee key/
    );
    /* RED WHEN: an invitation without the inviter's own opening, or with one of another shape, is read. */
    const { opening: _none, ...noOpening } = invitedBy;
    expect(() => recordsKeyAsk({ invitedBy: noOpening })).toThrow(/their own seat's opening/);
    expect(() =>
      recordsKeyAsk({
        invitedBy: { ...invitedBy, opening: { ...opening, walletKey: { tag: 'ecdsa', value: inviterKey.value } } }
      })
    ).toThrow(/their own seat's opening/);
    /* RED WHEN: the opening is read and not handed on to the check whole. */
    expect(recordsKeyAsk({ invitedBy }).invitedBy?.opening).toEqual(opening);
    expect(() =>
      parseAsk(
        {
          schema: 'midnight-identity/disclosure-request/v1',
          kind: 'holders',
          requester: { name: 'Payroll', rdns: 'example.payroll' },
          purpose: 'x',
          nonce: 'h1',
          expiresAt: NOW + 60_000,
          company: CO,
          account: ACCOUNT,
          invitedBy
        },
        PAGE,
        NOW
      )
    ).toThrow(/an invitation/);
  });

  it("signs the records key of this company's key for the seat asked about, and hands back the seats it read", () => {
    const answer = recordsKeyAnswerFor(me, recordsKeyAsk(), seats, NOW, undefined, ACCOUNT);
    expect(answer.schema).toBe(RECORDS_KEY_ANSWER_SCHEMA);
    const companyKeyHere = unlockKeyFor(me, unlockOf(recordsKeyAsk()));
    /* RED WHEN: the statement is for any other records key than the one this company's key opens. */
    expect(answer.statement.recordsKey).toBe(recordsPublicKeyOf(companyKeyHere));
    expect(answer.statement.seat).toBe(SEAT);
    expect(recordsKeySignedBy(CO, ACCOUNT, answer.committeeKey, answer.statement)).toBe(true);
    /* RED WHEN: who holds the account, as the wallet read it, does not travel with the answer. */
    expect(answer.seats).toEqual(seats);
    /* No secret crosses. */
    expect(JSON.stringify(answer)).not.toContain(hex(companyKeyHere));
    expect(JSON.stringify(answer)).not.toContain(committeeSigningKeyFor(me, CO).value);
    const read = readRecordsKeyAnswer(answer, expecting);
    expect(read.ok && read.statement).toEqual(answer.statement);
    expect(read.ok && read.seats).toEqual(seats);
  });

  it('A SEAT THE ACCOUNT DOES NOT HOLD NOW IS REFUSED, AND NOTHING IS SIGNED', () => {
    /* RED WHEN: the wallet signs a seat somebody has left. */
    expect(() =>
      recordsKeyAnswerFor(me, recordsKeyAsk(), { ...seats, seats: [ANOTHER_SEAT] }, NOW, undefined, ACCOUNT)
    ).toThrow(RecordsKeyRefused);
    expect(() => recordsKeyAnswerFor(me, recordsKeyAsk(), { ...seats, seats: [] }, NOW, undefined, ACCOUNT)).toThrow(
      /not one this company's account holds now/
    );
  });

  it('the ask is read whole: a seat that is not one, or a seat on any other kind, is refused', () => {
    expect(() => recordsKeyAsk({ seat: 'AB'.repeat(32) })).toThrow(/not one \(64 lower-case hex characters\)/);
    expect(() => recordsKeyAsk({ seat: undefined })).toThrow(/not one/);
    expect(() => recordsKeyAsk({ wants: [] })).toThrow(/two different powers/);
    /* RED WHEN: a seat rides along on another kind of ask and is ignored. */
    expect(() =>
      parseAsk(
        {
          schema: 'midnight-identity/disclosure-request/v1',
          kind: 'sign-in',
          requester: { name: 'Payroll', rdns: 'example.payroll' },
          purpose: 'Sign in.',
          nonce: 'n',
          expiresAt: NOW + 60_000,
          seat: SEAT
        },
        PAGE,
        NOW
      )
    ).toThrow(/names a seat/);
  });

  it('THE PAGE REFUSES AN ANSWER TO ANY OTHER QUESTION, OR ONE NOT SIGNED FOR ITS SEAT', () => {
    const answer = recordsKeyAnswerFor(me, recordsKeyAsk(), seats, NOW, undefined, ACCOUNT);
    const code = (over: Record<string, unknown>, exp = expecting) => {
      const r = readRecordsKeyAnswer({ ...answer, ...over }, exp);
      return r.ok ? 'accepted' : r.code;
    };
    expect(code({})).toBe('accepted');
    expect(code({ schema: 'x' })).toBe('not-an-answer');
    expect(code({ origin: 'https://elsewhere.example' })).toBe('origin-mismatch');
    expect(code({ nonce: 'r2' })).toBe('nonce-mismatch');
    expect(code({ company: OTHER_CO })).toBe('other-company');
    /* RED WHEN: an answer signed for another seat than the one asked about is taken. */
    expect(code({}, { ...expecting, seat: ANOTHER_SEAT })).toBe('not-signed');
    /* RED WHEN: a statement signed by another key is taken. */
    expect(code({ committeeKey: committeeKeyFor(somebodyElse, CO) })).toBe('not-signed');
    /* RED WHEN: seats in a shape no wallet writes are taken as who holds the account. */
    expect(code({ seats: { ...seats, seats: [SEAT, SEAT] } })).toBe('not-an-answer');
    expect(code({ seats: { ...seats, seats: ['nope'] } })).toBe('not-an-answer');
    expect(code({ seats: { ...seats, committee: [{ tag: 'ecdsa', value: '11'.repeat(32) }] } })).toBe('not-an-answer');
  });

  describe('WITH A VAULT NAMED', () => {
    const VAULT = '9a'.repeat(32);
    const held = { vault: VAULT, account: ACCOUNT as string, committee: seats.committee, threshold: 1 };

    it('the ask names one vault by its address, never the account itself, and nothing else of a payment', () => {
      expect(recordsKeyAsk({ vault: VAULT.toUpperCase() }).vault).toBe(VAULT);
      /* RED WHEN: a vault that is not an address, or the company's account named as its own vault, is taken. */
      expect(() => recordsKeyAsk({ vault: 'co_x' })).toThrow(
        /names one of its vaults by something that is not a vault's address/
      );
      expect(() => recordsKeyAsk({ vault: ACCOUNT })).toThrow(
        /names one of its vaults by something that is not a vault's address/
      );
      /* RED WHEN: a transaction rides along on a records-key ask and is ignored. */
      expect(() => recordsKeyAsk({ vault: VAULT, transaction: 'AAAA' })).toThrow(
        /carries a transaction or names a vault/
      );
      /* RED WHEN: a vault is let through on a kind that does not read it. */
      expect(() =>
        parseAsk(
          {
            schema: 'midnight-identity/disclosure-request/v1',
            kind: 'sign-in',
            requester: { name: 'Payroll', rdns: 'example.payroll' },
            purpose: 'Sign in.',
            nonce: 'n',
            expiresAt: NOW + 60_000,
            vault: VAULT
          },
          PAGE,
          NOW
        )
      ).toThrow(/carries a transaction or names a vault/);
    });

    it('the answer carries who holds the vault as the wallet read it, and the wallet signs nothing without that read', () => {
      const answer = recordsKeyAnswerFor(me, recordsKeyAsk({ vault: VAULT }), seats, NOW, held, ACCOUNT);
      /* RED WHEN: the vault the wallet read does not travel with the answer, or travels changed. */
      expect(answer.vault).toEqual(held);
      /* RED WHEN: the wallet signs for a vault it did not read, or read another vault in its place. */
      expect(() => recordsKeyAnswerFor(me, recordsKeyAsk({ vault: VAULT }), seats, NOW, undefined, ACCOUNT)).toThrow(
        /has not read the vault the page names/
      );
      expect(() =>
        recordsKeyAnswerFor(
          me,
          recordsKeyAsk({ vault: VAULT }),
          seats,
          NOW,
          { ...held, vault: '9b'.repeat(32) },
          ACCOUNT
        )
      ).toThrow(/has not read the vault the page names/);
      /* RED WHEN: the wallet signs while the vault it read is pinned to another company's account. */
      expect(() =>
        recordsKeyAnswerFor(
          me,
          recordsKeyAsk({ vault: VAULT }),
          seats,
          NOW,
          { ...held, account: 'ad'.repeat(32) },
          ACCOUNT
        )
      ).toThrow(/belongs to a different company account/);
      /* An ask that names no vault is answered with none. */
      expect('vault' in recordsKeyAnswerFor(me, recordsKeyAsk(), seats, NOW, held, ACCOUNT)).toBe(false);
    });

    it('THE PAGE TAKES AN ANSWER ONLY WHEN IT SAYS WHO HOLDS THE VAULT IT ASKED ABOUT', () => {
      const answer = recordsKeyAnswerFor(me, recordsKeyAsk({ vault: VAULT }), seats, NOW, held, ACCOUNT);
      const withVault = { ...expecting, vault: VAULT };
      const read = readRecordsKeyAnswer(answer, withVault);
      expect(read.ok && read.vault).toEqual(held);
      const code = (over: Record<string, unknown>) => {
        const r = readRecordsKeyAnswer({ ...answer, ...over }, withVault);
        return r.ok ? 'accepted' : r.code;
      };
      /* RED WHEN: an answer about another vault, or about none, or in a shape no wallet writes, is taken. */
      expect(code({ vault: { ...held, vault: '9b'.repeat(32) } })).toBe('not-an-answer');
      expect(code({ vault: undefined })).toBe('not-an-answer');
      expect(code({ vault: { ...held, account: 'nope' } })).toBe('not-an-answer');
      expect(code({ vault: { ...held, committee: [{ tag: 'ecdsa', value: '11'.repeat(32) }] } })).toBe('not-an-answer');
      expect(code({ vault: { ...held, threshold: -1 } })).toBe('not-an-answer');
      /* A page that asked about no vault reads none, whatever the answer carries. */
      const none = readRecordsKeyAnswer(answer, expecting);
      expect(none.ok && none.vault).toBeNull();
    });

    describe("WHEN THE ASK IS MADE FOR THE VAULT'S FIRST SECRET", () => {
      const ADA = { key: 'a1'.repeat(32), name: 'Ada' };
      const UNNAMED = { key: 'b2'.repeat(32) };
      const forFirst = (firstSecret: unknown, over: Record<string, unknown> = {}) =>
        recordsKeyAsk({ vault: VAULT, firstSecret, ...over });

      it("carries the vault's readers, each by the key its copy is sealed to and the name the page holds, and an ask without them is unchanged", () => {
        const read = forFirst({ readers: [{ key: ADA.key.toUpperCase(), name: 'Ada' }, UNNAMED] });
        /* RED WHEN: the readers the page sends are dropped, renamed, or their keys are kept in another spelling. */
        expect(read.firstSecret).toEqual({ readers: [ADA, UNNAMED] });
        expect(read.vault).toBe(VAULT);
        /* RED WHEN: an ask that says nothing about a first secret is read as one. */
        expect('firstSecret' in recordsKeyAsk({ vault: VAULT })).toBe(false);
        expect('firstSecret' in recordsKeyAsk()).toBe(false);
      });

      it('refuses readers that are malformed, repeated, or not about a vault, and refuses them on any other kind', () => {
        const malformed = /says who will hold the secret of the vault it names by something that is not a list of keys/;
        /* RED WHEN: a reader whose key is not one, or whose name is not a short text, is shown as if it were. */
        expect(() => forFirst({ readers: [{ key: 'not-a-key', name: 'Ada' }] })).toThrow(malformed);
        expect(() => forFirst({ readers: [{ key: ADA.key, name: '' }] })).toThrow(malformed);
        expect(() => forFirst({ readers: [{ key: ADA.key, name: 7 }] })).toThrow(malformed);
        expect(() => forFirst({ readers: [{ key: ADA.key, name: 'x'.repeat(MOST_READER_NAME + 1) }] })).toThrow(
          malformed
        );
        expect(
          forFirst({ readers: [{ key: ADA.key, name: 'x'.repeat(MOST_READER_NAME) }] }).firstSecret?.readers[0]?.name
        ).toHaveLength(MOST_READER_NAME);
        /* RED WHEN: an empty list, or not a list, is read as nobody holding the secret. */
        expect(() => forFirst({ readers: [] })).toThrow(malformed);
        expect(() => forFirst({ readers: 'Ada' })).toThrow(malformed);
        expect(() => forFirst(null)).toThrow(malformed);
        expect(() =>
          forFirst({
            readers: Array.from({ length: MOST_SECRET_READERS + 1 }, (_, i) => ({
              key: i.toString(16).padStart(64, '0')
            }))
          })
        ).toThrow(malformed);
        /* RED WHEN: one key is listed twice, so the screen would show one person as two. */
        expect(() => forFirst({ readers: [ADA, { key: ADA.key.toUpperCase(), name: 'Ada again' }] })).toThrow(
          malformed
        );
        /* RED WHEN: readers arrive with no vault to say whose secret they will hold. */
        expect(() => recordsKeyAsk({ firstSecret: { readers: [ADA] } })).toThrow(
          /names who will hold a vault's secret but no vault/
        );
        /* RED WHEN: readers are let through on an ask that does not show them. */
        expect(() =>
          parseAsk(
            {
              schema: 'midnight-identity/disclosure-request/v1',
              kind: 'sign-in',
              requester: { name: 'Payroll', rdns: 'example.payroll' },
              purpose: 'Sign in.',
              nonce: 'n',
              expiresAt: NOW + 60_000,
              firstSecret: { readers: [ADA] }
            },
            PAGE,
            NOW
          )
        ).toThrow(/who will hold a vault's secret, or a filing key/);
      });
    });
  });
});

describe('A STATEMENT AND AN ENTRY ARE FOR ONE ACCOUNT: ANOTHER ACCOUNT CARRYING THE SAME LABEL IS NOT IT', () => {
  const OTHER = accountAt('a8');
  const mine = committeeKeyFor(me, CO);
  it('A RECORDS-KEY STATEMENT SIGNED FOR ONE ACCOUNT DOES NOT VERIFY FOR ANOTHER', () => {
    const statement = signRecordsKey(me, CO, ACCOUNT, companyKey, SEAT);
    /* RED WHEN: the account is not part of what is signed, so a statement for one account passes for another. */
    expect(recordsKeySignedBy(CO, ACCOUNT, mine, statement)).toBe(true);
    expect(recordsKeySignedBy(CO, OTHER, mine, statement)).toBe(false);
    // @ts-expect-error a bare string is not an account's address
    expect(recordsKeySignedBy(CO, 'not an account', mine, statement)).toBe(false);
    expect(recordsKeyStatementBytes(CO, OTHER, statement.recordsKey, SEAT)).not.toEqual(
      recordsKeyStatementBytes(CO, ACCOUNT, statement.recordsKey, SEAT)
    );
  });
  it('AN ENTRY IS FALSE FOR ANY ACCOUNT BUT THE ONE IT NAMES AND WAS SIGNED FOR', () => {
    const entry = signDirectoryEntry(me, CO, ACCOUNT, companyKey, '3c'.repeat(32), SEAT);
    expect(entry.account).toBe(ACCOUNT);
    /* RED WHEN: an entry signed for one account is believed for another. */
    expect(directoryEntrySignedBy(CO, OTHER, mine, entry)).toBe(false);
    /* RED WHEN: an entry is believed for the account it names, when its signature is over another. */
    const forOther = signDirectoryEntry(me, CO, OTHER, companyKey, '3c'.repeat(32), SEAT);
    expect(directoryEntrySignedBy(CO, ACCOUNT, mine, { ...forOther, account: ACCOUNT })).toBe(false);
    expect(directoryEntrySignedBy(CO, OTHER, mine, forOther)).toBe(true);
  });
});

describe('A DIRECTORY ENTRY, SIGNED BY THE WALLET WITH THE COMMITTEE KEY, IN THE SAME PRESS AS THE RECORDS KEY', () => {
  const FILING = '3c'.repeat(32);
  const entry = signDirectoryEntry(me, CO, ACCOUNT, companyKey, FILING, SEAT);
  const mine = committeeKeyFor(me, CO);

  it('signs the filing key, the records key the company key opens and the seat, and checks against that committee key only', () => {
    /* RED WHEN: the wrapping key signed is anything but the records key this company key opens. */
    expect(entry.wrappingKey).toBe(recordsPublicKeyOf(companyKey));
    expect(directoryEntrySignedBy(CO, ACCOUNT, mine, entry)).toBe(true);
    /* RED WHEN: an entry verifies under another wallet's key, another company's label, or with any part changed. */
    expect(directoryEntrySignedBy(CO, ACCOUNT, committeeKeyFor(somebodyElse, CO), entry)).toBe(false);
    expect(directoryEntrySignedBy(OTHER_CO, ACCOUNT, mine, entry)).toBe(false);
    for (const part of ['signingKey', 'wrappingKey', 'seat'] as const) {
      expect(directoryEntrySignedBy(CO, ACCOUNT, mine, { ...entry, [part]: flip(entry[part]) }), part).toBe(false);
    }
  });

  it('IS NEVER THE RECORDS-KEY STATEMENT, AND THE RECORDS-KEY STATEMENT IS NEVER AN ENTRY', () => {
    expect(DIRECTORY_ENTRY_STATEMENT_TAG).not.toBe(RECORDS_KEY_STATEMENT_TAG);
    const statement = signRecordsKey(me, CO, ACCOUNT, companyKey, SEAT);
    /* RED WHEN: the two statements share a domain, so one signature passes as the other. */
    expect(
      directoryEntrySignedBy(CO, ACCOUNT, mine, {
        account: ACCOUNT,
        signingKey: statement.recordsKey,
        wrappingKey: statement.recordsKey,
        seat: SEAT,
        signature: statement.signature
      })
    ).toBe(false);
    expect(
      Buffer.from(directoryEntryStatementBytes(CO, ACCOUNT, FILING, entry.wrappingKey, SEAT)!).toString('utf8')
    ).toContain(DIRECTORY_ENTRY_STATEMENT_TAG);
    expect(directoryEntryStatementBytes(CO, ACCOUNT, 'nope', entry.wrappingKey, SEAT)).toBeNull();
  });

  it('THE RECORDS-KEY ANSWER CARRIES THE ENTRY EXACTLY WHEN THE ASK NAMED A FILING KEY, AND THE PAGE REFUSES ONE THAT IS NOT FOR IT', () => {
    const seats = { committee: [mine], threshold: 1, seats: [SEAT] };
    const expecting = { atOrigin: PAGE, expectingNonce: 'r1', company: CO, account: ACCOUNT, seat: SEAT };
    /* RED WHEN: an entry is signed when the page asked for none. */
    expect(recordsKeyAnswerFor(me, recordsKeyAsk(), seats, NOW, undefined, ACCOUNT).entry).toBeUndefined();
    const answer = recordsKeyAnswerFor(me, recordsKeyAsk({ signingKey: FILING }), seats, NOW, undefined, ACCOUNT);
    /* RED WHEN: the entry is for another filing key, records key or seat than the ask's, or does not verify. */
    const companyKeyHere = unlockKeyFor(me, unlockOf(recordsKeyAsk()));
    expect({ ...answer.entry, signature: '' }).toEqual({
      account: ACCOUNT,
      signingKey: FILING,
      wrappingKey: recordsPublicKeyOf(companyKeyHere),
      seat: SEAT,
      signature: ''
    });
    expect(directoryEntrySignedBy(CO, ACCOUNT, answer.committeeKey, answer.entry!)).toBe(true);
    const read = readRecordsKeyAnswer(answer, { ...expecting, signingKey: FILING });
    expect(read.ok && read.entry).toEqual(answer.entry);
    /* RED WHEN: the page takes an entry for another filing key, or an answer with no entry, as the one it asked for. */
    const other = readRecordsKeyAnswer(answer, { ...expecting, signingKey: '4d'.repeat(32) });
    expect(other.ok ? 'accepted' : other.code).toBe('not-signed');
    const none = readRecordsKeyAnswer(recordsKeyAnswerFor(me, recordsKeyAsk(), seats, NOW, undefined, ACCOUNT), {
      ...expecting,
      signingKey: FILING
    });
    expect(none.ok ? 'accepted' : none.code).toBe('not-signed');
    /* RED WHEN: the page takes an entry whose signature does not verify against the wallet's committee key. */
    const forged = {
      ...answer,
      entry: { ...answer.entry!, signature: answer.entry!.signature.replace(/^./u, (c) => (c === '0' ? '1' : '0')) }
    };
    const unsigned = readRecordsKeyAnswer(forged, { ...expecting, signingKey: FILING });
    expect(unsigned.ok ? 'accepted' : unsigned.code).toBe('not-signed');
    /* RED WHEN: the page takes an entry whose wrapping key is not the records key the same answer signed, even one the wallet signed. */
    const otherWrapping = {
      ...answer,
      entry: signDirectoryEntry(me, CO, ACCOUNT, new Uint8Array(32).fill(0x5e), FILING, SEAT)
    };
    const moved = readRecordsKeyAnswer(otherWrapping, { ...expecting, signingKey: FILING });
    expect(moved.ok ? 'accepted' : moved.code).toBe('not-signed');
    /* RED WHEN: a filing key rides along on another kind of ask and is ignored, or is not a key. */
    expect(() => recordsKeyAsk({ signingKey: 'zz' })).toThrow(/key your filings are signed with/);
    expect(() =>
      parseAsk(
        {
          schema: 'midnight-identity/disclosure-request/v1',
          kind: 'sign-in',
          requester: { name: 'Payroll', rdns: 'example.payroll' },
          purpose: 'Sign in.',
          nonce: 'n',
          expiresAt: NOW + 60_000,
          signingKey: FILING
        },
        PAGE,
        NOW
      )
    ).toThrow(/or a filing key/);
  });
});

describe('THE HOLDERS ASK: PUBLIC CHAIN FACTS, NO PRESS, AND NOTHING ELSE', () => {
  const VAULT = '9a'.repeat(32);
  /* A founding seat no longer held: the deploy's seat is answered whoever holds the account now. */
  const FOUNDING = '5f'.repeat(32);
  const ask = (over: Record<string, unknown> = {}): HoldersRequest => {
    const parsed = parseAsk(
      {
        schema: 'midnight-identity/disclosure-request/v1',
        kind: 'holders',
        requester: { name: 'Payroll', rdns: 'example.payroll' },
        purpose: 'Who holds the company.',
        nonce: 'h1',
        expiresAt: NOW + 60_000,
        company: CO,
        account: ACCOUNT,
        ...over
      },
      PAGE,
      NOW
    );
    if (parsed.kind !== 'holders') throw new Error('the ask is not a holders ask');
    return parsed;
  };
  const holders = {
    committee: [committeeKeyFor(me, CO)],
    threshold: 1,
    seats: [SEAT],
    approvals: 2,
    adoptedVaults: [VAULT],
    retiredVaults: ['e7'.repeat(32)],
    vaultThresholds: [{ vault: VAULT, threshold: 3 }],
    policyBar: 3,
    seatBar: 3,
    founding: FOUNDING,
    foundingCommittee: [committeeKeyFor(me, CO)]
  };
  const expecting = { atOrigin: PAGE, expectingNonce: 'h1', company: CO, account: ACCOUNT };

  it('ANSWERS WITH WHAT THE WALLET READ AND NO PRIVATE FIELD', () => {
    const answer = holdersAnswerFor(ask(), holders, NOW);
    expect(answer.schema).toBe(HOLDERS_ANSWER_SCHEMA);
    /* RED WHEN: the answer carries any field but the public chain facts and the echo of the ask. */
    expect(Object.keys(answer).sort()).toEqual(['account', 'at', 'company', 'holders', 'nonce', 'origin', 'schema']);
    expect(Object.keys(answer.holders).sort()).toEqual([
      'adoptedVaults',
      'approvals',
      'committee',
      'founding',
      'foundingCommittee',
      'policyBar',
      'retiredVaults',
      'seatBar',
      'seats',
      'threshold',
      'vaultThresholds'
    ]);
    /* RED WHEN: the founding seat the wallet read from the deploy is not handed on as read. */
    expect(answer.holders.founding).toBe(FOUNDING);
    /* RED WHEN: whatever else the wallet's read carries is passed on rather than only the five facts named. */
    // @ts-expect-error holders carry no company key
    const carrying = holdersAnswerFor(ask(), { ...holders, companyKey: 'aa'.repeat(32) }, NOW);
    expect(Object.keys(carrying.holders).sort()).toEqual([
      'adoptedVaults',
      'approvals',
      'committee',
      'founding',
      'foundingCommittee',
      'policyBar',
      'retiredVaults',
      'seatBar',
      'seats',
      'threshold',
      'vaultThresholds'
    ]);
    /* RED WHEN: a key the wallet holds crosses: no committee secret, no company key, no signature. */
    const said = JSON.stringify(answer);
    expect(said).not.toContain(committeeSigningKeyFor(me, CO).value);
    expect(said).not.toContain(hex(unlockKeyFor(me, unlockOf(ask()))));
    expect(said).not.toMatch(/signature/);
    const read = readHoldersAnswer(answer, expecting);
    /* RED WHEN: who holds an account is read without the account the wallet read it for. */
    expect(read.ok && read.holders).toEqual({ ...holders, account: ACCOUNT });
  });

  it('THE PAGE REFUSES AN ANSWER TO ANOTHER QUESTION, OR HOLDERS IN A SHAPE NO WALLET WRITES', () => {
    const answer = holdersAnswerFor(ask(), holders, NOW);
    const code = (message: unknown, exp: Parameters<typeof readHoldersAnswer>[1]) => {
      const r = readHoldersAnswer(message, exp);
      return r.ok ? 'accepted' : r.code;
    };
    expect(code(answer, expecting)).toBe('accepted');
    /* RED WHEN: an answer for another nonce or another company is taken. */
    expect(code({ ...answer, nonce: 'h2' }, expecting)).toBe('nonce-mismatch');
    expect(code({ ...answer, company: OTHER_CO }, expecting)).toBe('other-company');
    /* RED WHEN: holders in a shape no wallet writes are taken. */
    expect(code({ ...answer, holders: { ...holders, approvals: 0 } }, expecting)).toBe('not-an-answer');
    expect(code({ ...answer, holders: { ...holders, adoptedVaults: [VAULT, VAULT] } }, expecting)).toBe(
      'not-an-answer'
    );
    /* RED WHEN: a vault said to be both adopted and retired is taken, or vaults retired in a shape no wallet writes. */
    for (const retiredVaults of [[VAULT], ['not a vault'], 'none', null])
      expect(code({ ...answer, holders: { ...holders, retiredVaults } }, expecting), String(retiredVaults)).toBe(
        'not-an-answer'
      );
    /* RED WHEN: a reader that does not say which vaults were retired is read as saying there are none. */
    const { retiredVaults: _r, ...unsaid } = holders;
    const older = readHoldersAnswer({ ...answer, holders: unsaid }, expecting);
    expect(older.ok && 'retiredVaults' in older.holders).toBe(false);
    /* RED WHEN: holders with no founding seat, or one that is not a seat, are taken: a page would anchor to nothing. */
    const { founding: _f, ...noFounding } = holders;
    expect(code({ ...answer, holders: noFounding }, expecting)).toBe('not-an-answer');
    expect(code({ ...answer, holders: { ...holders, founding: 'AB'.repeat(32) } }, expecting)).toBe('not-an-answer');
    /* RED WHEN: holders with no committee the deploy held the account by are taken: the founding seat's entry could then be anybody's. */
    expect(code({ ...answer, holders: { ...holders, foundingCommittee: [] } }, expecting)).toBe('not-an-answer');
    /* RED WHEN: holders with no seat bar are taken, so a page would judge a change of who is seated against no bar. */
    const { seatBar: _b, ...noBar } = holders;
    expect(code({ ...answer, holders: noBar }, expecting)).toBe('not-an-answer');
    /* RED WHEN: a seat bar below the account's stored policy bar is taken, so a removal short of the chain's bar would pass. */
    expect(code({ ...answer, holders: { ...holders, seatBar: 2 } }, expecting)).toBe('not-an-answer');
    /* RED WHEN: a seat bar below the account's threshold is taken where no policy bar is stored. */
    expect(code({ ...answer, holders: { ...holders, policyBar: null, seatBar: 1 } }, expecting)).toBe('not-an-answer');
    expect(code({ ...answer, holders: { ...holders, policyBar: null, seatBar: 2 } }, expecting)).toBe('accepted');
    /* RED WHEN: a vault's own approvals in a shape no wallet writes are taken. */
    expect(code({ ...answer, holders: { ...holders, vaultThresholds: [{ vault: VAULT }] } }, expecting)).toBe(
      'not-an-answer'
    );
    /* RED WHEN: a wallet whose read carries no seat bar answers anyway. */
    // @ts-expect-error a read with no seat bar is not holders
    expect(() => holdersAnswerFor(ask(), noBar, NOW)).toThrow(/did not read the approvals the account asks for/);
    expect(code({ ...answer, holders: { ...holders, foundingCommittee: [{ tag: 'schnorr' }] } }, expecting)).toBe(
      'not-an-answer'
    );
  });

  it('A PAGE ASKS WHETHER THE FOUNDING SEAT HAS SEALED, AND IS TOLD ONLY WHEN IT ASKED, PLAINLY', () => {
    const request = ask({ foundingSealed: true });
    /* RED WHEN: the question a page asked is dropped from the ask. */
    expect(request.foundingSealed).toBe(true);
    const exp = { ...expecting, foundingSealed: true as const };
    for (const sealed of [true, false]) {
      const read = readHoldersAnswer(holdersAnswerFor(request, holders, NOW, sealed), exp);
      /* RED WHEN: what the wallet read is not passed on as read. */
      expect(read.ok && read.foundingSealed).toBe(sealed);
    }
    const answer = holdersAnswerFor(request, holders, NOW, true);
    const takes = (message: unknown, e: Parameters<typeof readHoldersAnswer>[1] = exp) =>
      readHoldersAnswer(message, e).ok;
    /* RED WHEN: a page that asked takes an answer that says nothing, or says it in no wallet's shape, as not sealed or sealed. */
    for (const foundingSealed of [undefined, 'true', 1, null]) {
      expect(takes({ ...answer, foundingSealed }), JSON.stringify(foundingSealed)).toBe(false);
    }
    /* RED WHEN: a page that did not ask takes an answer that volunteers it. */
    expect(takes(answer, expecting)).toBe(false);
    /* RED WHEN: a wallet answers the question without reading it, or answers it when nobody asked. */
    expect(() => holdersAnswerFor(request, holders, NOW)).toThrow(/did not read whether the company's founding seat/);
    expect(() => holdersAnswerFor(ask(), holders, NOW, true)).toThrow(
      /did not read whether the company's founding seat/
    );
    /* RED WHEN: an ask that says it with anything but true is answered. */
    for (const bad of [false, 'true', 1, null]) {
      expect(() => ask({ foundingSealed: bad }), JSON.stringify(bad)).toThrow(/something other than true/);
    }
  });

  it('A PAGE ABOUT TO RAISE OR APPROVE A RUN ASKS WHAT THE ACCOUNT HOLDS UNDER SOME OF ITS ROLES, AND IS TOLD EXACTLY THOSE, IN ITS ORDER', () => {
    const asked = ['d4'.repeat(32), 'a1'.repeat(32)];
    const request = ask({ roles: asked });
    /* RED WHEN: the entries a page asked about are dropped from the ask, or reordered. */
    expect(request.roles).toEqual(asked);
    const roles = [
      { key: asked[0]!, value: 'ee'.repeat(32) },
      { key: asked[1]!, value: null }
    ];
    const answer = holdersAnswerFor(request, holders, NOW, undefined, undefined, roles);
    /* RED WHEN: what the wallet read under each entry is not passed on as read, in the order asked. */
    expect(answer.roles).toEqual(roles);
    expect(answer.foundingSealed).toBeUndefined();
    const exp = { ...expecting, roles: asked };
    const read = readHoldersAnswer(answer, exp);
    expect(read.ok && read.roles).toEqual(roles);
    const takes = (message: unknown, e: Parameters<typeof readHoldersAnswer>[1] = exp) =>
      readHoldersAnswer(message, e).ok;
    /* RED WHEN: a page that asked takes an answer that says nothing of the entries - a vault's marker would read as absent. */
    expect(takes({ ...answer, roles: undefined })).toBe(false);
    /* RED WHEN: an answer that leaves one out, answers another, reorders them, or holds a value in no wallet's shape is taken. */
    for (const bad of [
      [roles[0]],
      [roles[1], roles[0]],
      [roles[0], { key: 'ff'.repeat(32), value: null }],
      [roles[0], { key: asked[1], value: 'EE'.repeat(32) }],
      [roles[0], { key: asked[1] }],
      [...roles, roles[1]],
      'x'
    ]) {
      expect(takes({ ...answer, roles: bad }), JSON.stringify(bad).slice(0, 60)).toBe(false);
    }
    /* RED WHEN: a page that asked nothing about entries takes an answer that volunteers them. */
    expect(takes(answer, expecting)).toBe(false);
    /* RED WHEN: a wallet answers an ask about entries without reading them, answers entries nobody asked about, or answers others. */
    expect(() => holdersAnswerFor(request, holders, NOW)).toThrow(/did not read the entries of the account/);
    expect(() => holdersAnswerFor(ask(), holders, NOW, undefined, undefined, roles)).toThrow(
      /did not read the entries of the account/
    );
    expect(() => holdersAnswerFor(request, holders, NOW, undefined, undefined, [roles[1]!, roles[0]!])).toThrow(
      /did not read the entries of the account/
    );
    /* RED WHEN: an ask names no entries, an entry in no shape, one twice, or more than the most allowed, and is answered. */
    for (const bad of [
      [],
      ['zz'],
      [asked[0], asked[0]],
      Array.from({ length: MOST_ROLES_ASKED + 1 }, (_, i) => i.toString(16).padStart(64, '0')),
      'a1'
    ]) {
      expect(() => ask({ roles: bad }), JSON.stringify(bad).slice(0, 40)).toThrow(/between 1 and/);
    }
    /* An ask may ask whether the founding seat has sealed and name entries together, and is answered about both. */
    const bothAsk = ask({ foundingSealed: true, roles: asked });
    const both = readHoldersAnswer(holdersAnswerFor(bothAsk, holders, NOW, false, undefined, roles), {
      ...exp,
      foundingSealed: true
    });
    expect(both.ok && [both.foundingSealed, both.roles]).toEqual([false, roles]);
  });

  it('THE ASK REFUSES ANY FIELD BUT THE LABEL AND THE ACCOUNT', () => {
    /* RED WHEN: a holders ask carries a seat, a filing key, a vault, details to hand over, a key to seal to, or anything else, and is answered with no press. */
    for (const extra of [
      { seat: SEAT },
      { signingKey: '3c'.repeat(32) },
      { vault: VAULT },
      { wants: [] },
      { inboxPublicKey: '11'.repeat(32) },
      { anything: 1 }
    ]) {
      expect(() => ask(extra), JSON.stringify(extra)).toThrow();
    }
    expect(() => ask({ anything: 1 })).toThrow(/'anything'/);
  });
});
