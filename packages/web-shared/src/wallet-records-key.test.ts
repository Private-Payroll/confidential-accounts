/** The page's side of a records-key ask and of asking who holds a company: what it sends, and what it believes of the answer. */
import { TEST_MNEMONIC } from '@midnightntwrk/testkit-js';
import { identityFromWords } from 'midnight-identity';
import { committeeKeyFor } from 'midnight-identity/profile/committee-key';
import type { VaultAddress } from 'midnight-identity/profile/company-label';
import { holdersAnswerFor, recordsKeyAnswerFor, recordsKeySignedBy } from 'midnight-identity/profile/records-key';
import { type HoldersRequest, parseAsk, type RecordsKeyRequest } from 'midnight-identity/profile/request';
import { accountAddressFrom, companyLabelFrom, vaultAddressFrom } from 'vaults-core/testing/branded-ids.js';
import { describe, expect, it } from 'vitest';

import { asItCrosses, aWalletThatAnswers, type Crossing, isCrossing } from './testing/a-wallet-that-answers.js';
import { standIn } from './testing/stand-in.js';
import { askWalletToSignRecordsKey, askWalletWhoHolds } from './wallet-records-key.js';

const WALLET = 'https://wallet.example';
const US = 'https://payroll.example';
const CO = companyLabelFrom('co_1f2e3d4c5b6a79880a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f6071');
const ACCOUNT = accountAddressFrom('dbe119a304f8e7ea882353435c1d536cf2faf4298236a9aae77670e750af65c8');
const VAULT = vaultAddressFrom('54ef954a25aefff8e1675af10a852ef29d5de5c63a51b64b978bf7bd0eaeca4e');
/** A page may hold it in either case; the brand says only that it was read as an address. */
const VAULT_IN_CAPITALS = standIn<VaultAddress>(VAULT.toUpperCase());
const SEAT = '5a'.repeat(32);
const identity = identityFromWords(TEST_MNEMONIC);
const mine = committeeKeyFor(identity, CO);
/* Who holds the account and the vault, as the wallet reads them off the chain. */
const SEATS = { committee: [mine], threshold: 1, seats: [SEAT] };
const HELD = { vault: VAULT, account: ACCOUNT, committee: [mine], threshold: 1 };

/** The ask as the wallet's own parser takes it. */
const recordsKeyAsked = (ask: unknown): RecordsKeyRequest => {
  const read = parseAsk(ask, US, 1_000);
  if (read.kind !== 'records-key') throw new Error('that asks for no records key');
  return read;
};
const holdersAsked = (ask: unknown): HoldersRequest => {
  const read = parseAsk(ask, US, 1_000);
  if (read.kind !== 'holders') throw new Error('that does not ask who holds a company');
  return read;
};
const withoutRoles = ({ roles: _roles, ...rest }: HoldersRequest): HoldersRequest => rest;
const walletAnswering = (answer: (ask: unknown) => unknown) => aWalletThatAnswers(WALLET, answer);
/** What was sent first, which is there once the ask was answered. */
const firstOf = ([first]: readonly Crossing[]): Crossing => {
  if (first === undefined) throw new Error('nothing was asked');
  return first;
};
const changed = (value: unknown, more: Crossing): Crossing => ({ ...(isCrossing(value) ? value : {}), ...more });

/** As a wallet that kept this account for the company answers. */
const honestly = (ask: unknown) => recordsKeyAnswerFor(identity, recordsKeyAsked(ask), SEATS, 1_000, HELD, ACCOUNT);
const input = {
  company: CO,
  account: ACCOUNT,
  seat: SEAT.toUpperCase(),
  atOrigin: US,
  name: 'Us',
  rdns: 'example.us',
  nonce: 'n1',
  now: () => 1_000
};

describe("ASKING THE PERSON'S WALLET TO SIGN THEIR RECORDS KEY, AND TO SAY WHO HOLDS THE COMPANY AND ITS VAULT", () => {
  it("sends an ask the wallet's own parser accepts, naming the vault only when one is asked about", async () => {
    const plain = walletAnswering(honestly);
    const read = await askWalletToSignRecordsKey(plain.view, WALLET, input);
    const sent = firstOf(plain.asked);
    /* RED WHEN: the seat travels in another spelling than the one the wallet signs, or a vault is named when none was asked about. */
    expect(sent['seat']).toBe(SEAT);
    expect('vault' in sent).toBe(false);
    expect(recordsKeySignedBy(CO, ACCOUNT, read.committeeKey, read.statement)).toBe(true);
    expect(read.vault).toBeNull();

    const withVault = walletAnswering(honestly);
    const both = await askWalletToSignRecordsKey(withVault.view, WALLET, {
      ...input,
      vault: VAULT_IN_CAPITALS
    });
    /* RED WHEN: the vault asked about is not on the wire, or what the wallet read of it does not come back. */
    expect(firstOf(withVault.asked)['vault']).toBe(VAULT);
    expect(recordsKeyAsked(withVault.asked[0]).vault).toBe(VAULT);
    expect(both.vault).toEqual(HELD);
    expect(both.seats).toEqual(SEATS);
    /* RED WHEN: an ask not made for a vault's first secret tells the wallet who would hold one. */
    expect('firstSecret' in firstOf(withVault.asked)).toBe(false);
  });

  it("sends the vault's readers, each key with the name this page holds, only when it is given them for a first secret", async () => {
    const READERS = [{ key: 'A1'.repeat(32), name: 'Ada' }, { key: 'b2'.repeat(32) }];
    const asking = walletAnswering(honestly);
    await askWalletToSignRecordsKey(asking.view, WALLET, { ...input, vault: VAULT, firstSecret: { readers: READERS } });
    const sent = firstOf(asking.asked);
    /* RED WHEN: the readers this page will seal the secret to do not reach the wallet, or reach it in a spelling the wallet refuses. */
    expect(sent['firstSecret']).toEqual({ readers: [{ key: 'a1'.repeat(32), name: 'Ada' }, { key: 'b2'.repeat(32) }] });
    expect(recordsKeyAsked(sent).firstSecret).toEqual(sent['firstSecret']);
  });

  it('HANDS THE WALLET THE INVITATION IT IS GIVEN, WHOLE, SO A WALLET THAT KEPT NO ACCOUNT CAN KEEP THE ONE IT NAMES', async () => {
    const invitedBy = {
      committeeKey: { tag: 'schnorr' as const, value: '1d'.repeat(32) },
      statement: {
        account: ACCOUNT,
        signingKey: '2b'.repeat(32),
        wrappingKey: '3c'.repeat(32),
        seat: '7c'.repeat(32),
        signature: '4d'.repeat(64)
      },
      /* The inviter's own seat's opening travels whole too: the wallet checks it against the inviter's seat. */
      opening: {
        publicKey: '5e'.repeat(32),
        scope: '6f'.repeat(32),
        blinding: '7a'.repeat(32),
        walletKey: { tag: 'schnorr' as const, value: '1d'.repeat(32) },
        salt: '8b'.repeat(32)
      }
    };
    const w = walletAnswering(honestly);
    await askWalletToSignRecordsKey(w.view, WALLET, { ...input, invitedBy });
    /* RED WHEN: the invitation is dropped or changed on the way, and the wallet cannot tell which account the inviter named. */
    expect(recordsKeyAsked(w.asked[0]).invitedBy).toEqual(invitedBy);
    const plain = walletAnswering(honestly);
    await askWalletToSignRecordsKey(plain.view, WALLET, input);
    expect('invitedBy' in firstOf(plain.asked)).toBe(false);
  });

  it('BELIEVES AN ANSWER TO ITS OWN QUESTION, AND NOTHING ELSE', async () => {
    /* RED WHEN: an answer about another vault, about none, for another seat, to another nonce or from another page is taken. */
    for (const [why, bend, code] of [
      [
        'another vault',
        (a: Crossing) => ({ ...a, vault: changed(a['vault'], { vault: 'ee'.repeat(32) }) }),
        'not-an-answer'
      ],
      ['no vault', (a: Crossing) => ({ ...a, vault: undefined }), 'not-an-answer'],
      [
        'another seat',
        (a: Crossing) => ({ ...a, statement: changed(a['statement'], { seat: '6b'.repeat(32) }) }),
        'not-signed'
      ],
      ['another nonce', (a: Crossing) => ({ ...a, nonce: 'n2' }), 'nonce-mismatch'],
      ['another page', (a: Crossing) => ({ ...a, origin: 'https://elsewhere.example' }), 'origin-mismatch']
    ] as const) {
      const bent = walletAnswering((ask) => bend(asItCrosses(honestly(ask))));
      /* Each refused by its own check. */
      await expect(askWalletToSignRecordsKey(bent.view, WALLET, { ...input, vault: VAULT }), why).rejects.toMatchObject(
        { name: 'WalletDidNotSignRecordsKey', code }
      );
    }
  });
});

describe("ASKING THE PERSON'S WALLET WHAT THE COMPANY'S ACCOUNT HOLDS UNDER SOME OF ITS ROLES", () => {
  const HOLDERS = {
    ...SEATS,
    approvals: 1,
    vaultThresholds: [],
    policyBar: null,
    seatBar: 1,
    adoptedVaults: [],
    founding: SEAT,
    foundingCommittee: [mine]
  };
  const asked = ['d4'.repeat(32), 'a1'.repeat(32)];
  const held = (key: string) => (key === asked[0] ? 'ee'.repeat(32) : null);
  const answering = (withRoles: boolean) => (ask: unknown) => {
    const request = holdersAsked(ask);
    return holdersAnswerFor(
      request,
      HOLDERS,
      1_000,
      undefined,
      undefined,
      withRoles ? (request.roles ?? []).map((key) => ({ key, value: held(key) })) : undefined
    );
  };
  const whoHolds = {
    company: CO,
    account: ACCOUNT,
    atOrigin: US,
    name: 'Us',
    rdns: 'example.us',
    nonce: 'n2',
    now: () => 1_000
  };

  it("sends the entries asked in an ask the wallet's own parser takes, and hands back what the wallet read under each, in the order asked", async () => {
    const w = walletAnswering(answering(true));
    const read = await askWalletWhoHolds(w.view, WALLET, { ...whoHolds, roles: asked });
    /* RED WHEN: the entries are not on the wire, or the wallet's parser does not take them as asked. */
    expect(firstOf(w.asked)['roles']).toEqual(asked);
    expect(holdersAsked(w.asked[0]).roles).toEqual(asked);
    /* RED WHEN: what the wallet read under each entry does not come back, or comes back in another order. */
    expect(read.roles).toEqual([
      { key: asked[0], value: 'ee'.repeat(32) },
      { key: asked[1], value: null }
    ]);
    const plain = walletAnswering(answering(false));
    const none = await askWalletWhoHolds(plain.view, WALLET, whoHolds);
    /* RED WHEN: an ask that names no entries carries the field, or its answer is read as holding some. */
    expect('roles' in firstOf(plain.asked)).toBe(false);
    expect(none.roles).toBeUndefined();
  });

  it('BELIEVES NO ANSWER THAT LEAVES OUT THE ENTRIES IT ASKED ABOUT', async () => {
    /* A wallet that reads the account and says nothing of the entries asked: what a page must never take as "nothing held". */
    const w = walletAnswering((ask) => holdersAnswerFor(withoutRoles(holdersAsked(ask)), HOLDERS, 1_000));
    /* RED WHEN: an answer silent about the entries asked is taken, so a vault's policy marker reads as absent. */
    await expect(askWalletWhoHolds(w.view, WALLET, { ...whoHolds, roles: asked })).rejects.toThrow(
      /does not say what the account holds under each of the entries asked about/u
    );
  });
});
