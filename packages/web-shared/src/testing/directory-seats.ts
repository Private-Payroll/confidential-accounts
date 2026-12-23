/**
 * Seats in a company's directory, and the chain's read of who holds them, for tests that drive the server's relays.
 * Every seat is made as a device makes one (`seatOpenedFor`); every seat but the first is invited by the first, as `applyFiling` requires.
 */
import { sha256 } from '@noble/hashes/sha2.js';
import { identityFromSecret } from 'midnight-identity';
import { committeeKeyFor } from 'midnight-identity/profile/committee-key';
import { signDirectoryEntry } from 'midnight-identity/profile/records-key';
import { type Hex, signingPublicKeyOf, toHex, utf8 } from 'vaults-core/core/crypto.js';
import { seatBlinding, type SeatOpening, type WalletKey } from 'vaults-core/core/seat-opening.js';
import type { SealedAccount } from 'vaults-core/core/types.js';
import { MidnightCommitments } from 'vaults-core/midnight/commitments.js';
import { retirementDigestOf } from 'vaults-core/midnight/retirement-digest.js';
import { directoryEntryMade, type DirectoryFiling, type RetireChange } from 'vaults-core/midnight/seat-directory.js';
import { accountAddressFrom } from 'vaults-core/testing/branded-ids.js';

import { invitedAsRaised } from './invitation-approved.js';

/** A company as these tests hold it: the reads of its account and directory, and the write that files an entry. */
export interface CompanyWithADirectory {
  read<T>(
    fn: (reads: {
      getAccount(): Promise<SealedAccount | null>;
      directoryFilingsOf(): Promise<DirectoryFiling[]>;
    }) => Promise<T>
  ): Promise<T>;
  write<T>(fn: (ops: { fileDirectory(filing: DirectoryFiling): Promise<boolean> }) => Promise<T>): Promise<T>;
}

/** A company's viewing key in a test whose device never opens its directory: the server never opens an entry's proof. */
export const A_TEST_VIEWING_KEY = toHex(sha256(utf8("a test company's viewing key"))) as Hex;

/** The leaf the account's own compiled `signerLeaf` makes of an opening: what a device's vault worker checks against. */
export const leafOfTheContract = (o: Pick<SeatOpening, 'publicKey' | 'scope' | 'blinding'>): string | null =>
  MidnightCommitments.signerLeaf(o.publicKey as Hex, o.blinding as Hex, o.scope as Hex).toLowerCase();

/** A device's vault worker's answer for a set of openings, made with the compiled `signerLeaf`. */
export const leavesOfTheContract = async (openings: readonly SeatOpening[]): Promise<readonly (string | null)[]> =>
  openings.map(leafOfTheContract);

/** A seat made for `walletKey` as a seating device makes one: a salt and key drawn from `n`, every vault as its scope. */
export const seatOpenedFor = (
  walletKey: WalletKey,
  n: number,
  scope: Hex = MidnightCommitments.allVaults().toLowerCase() as Hex
): { readonly seat: string; readonly opening: SeatOpening } => {
  const key = { tag: 'schnorr', value: walletKey.value.toLowerCase() };
  const salt = toHex(sha256(utf8(`a test seat's salt:${n}:${key.value}`)));
  const opening: SeatOpening = {
    publicKey: toHex(sha256(utf8(`a test seat's public key:${n}`))),
    scope: scope.toLowerCase(),
    blinding: seatBlinding(key, salt),
    walletKey: key,
    salt
  };
  return { seat: leafOfTheContract(opening)!, opening };
};

interface DirectoryStore {
  getAccount(accountId: string): SealedAccount | null;
  fileDirectory(accountId: string, filing: DirectoryFiling): boolean;
}

/** Who holds each company's account, as the chain answers the server: one entry per seat claimed. */
export const directorySeats = () => {
  const holding = new Map<string, { committee: { tag: string; value: string }[]; seats: string[]; inviter: Hex }>();
  const directory = {
    /** Files `person`'s entry, signed by a wallet made from `n` and naming the key `signingSecret` files with; the chain holds that seat from now on. */
    claim(
      store: DirectoryStore,
      account: string,
      person: string,
      signingSecret: string,
      n: number,
      viewingKey: Hex = A_TEST_VIEWING_KEY
    ): string {
      const rec = store.getAccount(account)!;
      const identity = identityFromSecret(new Uint8Array(32).fill(n));
      if (rec.companyLabel == null || rec.contractAddress == null)
        throw new Error('the company has no label or address yet');
      const committeeKey = committeeKeyFor(identity, rec.companyLabel);
      const { seat, opening } = seatOpenedFor(committeeKey, n);
      const statement = signDirectoryEntry(
        identity,
        rec.companyLabel,
        accountAddressFrom(rec.contractAddress),
        new Uint8Array(32).fill((n + 100) % 256),
        signingPublicKeyOf(signingSecret as Hex),
        seat
      );
      const h = holding.get(account) ?? { committee: [], seats: [], inviter: signingSecret as Hex };
      /* The first seat is the founding one, which nobody invited; every later one is invited by it. */
      const invited =
        h.seats.length === 0
          ? undefined
          : invitedAsRaised(
              {
                company: account,
                invitation: toHex(sha256(utf8(`a test invitation:${account}:${person}`))),
                person,
                name: person,
                role: 'admin',
                leaf: seat as Hex
              },
              h.inviter
            );
      if (
        !store.fileDirectory(account, {
          company: account,
          version: h.seats.length + 1,
          change: {
            kind: 'claim',
            entry: directoryEntryMade({
              company: account,
              person,
              committeeKey,
              signed: statement,
              opening,
              signingSecret: signingSecret as Hex,
              viewingKey,
              ...(invited === undefined ? {} : { invited })
            })
          }
        })
      ) {
        throw new Error(`the directory of ${account} did not take ${person}'s entry`);
      }
      h.committee.push(committeeKey);
      h.seats.push(seat);
      holding.set(account, h);
      return seat;
    },
    /** `claim` on a company in the database: the entry is filed there, and refused out loud if the directory does not take it. */
    claimOn: async (
      at: CompanyWithADirectory,
      account: string,
      person: string,
      signingSecret: string,
      n: number,
      viewingKey: Hex = A_TEST_VIEWING_KEY
    ): Promise<string> => {
      const rec = await at.read((r) => r.getAccount());
      const filings: DirectoryFiling[] = [];
      const seat = directory.claim(
        { getAccount: () => rec, fileDirectory: (_company, filing) => filings.push(filing) > 0 },
        account,
        person,
        signingSecret,
        n,
        viewingKey
      );
      for (const filing of filings) {
        if (!(await at.write((ops) => ops.fileDirectory(filing))))
          throw new Error(`the directory of ${account} did not take ${person}'s entry`);
      }
      return seat;
    },
    /** The chain's read, as `handInWiring` takes it. */
    directoryChain: async (accountId: string, seats: readonly string[]) => {
      const h = holding.get(accountId);
      return h === undefined
        ? null
        : {
            seats: { committee: [...h.committee], threshold: 1, seats: seats.filter((x) => h.seats.includes(x)) },
            approvals: 1,
            seatBar: 1,
            retiredOnChain: () => null
          };
    }
  };
  return directory;
};

/** What an account that carried no removal records for each seat's retirement: nothing. */
export const noRetirementOnChain = async (seats: readonly string[]): Promise<ReadonlyMap<string, string | null>> =>
  new Map(seats.map((seat) => [seat, null]));

/** What an account that carried the removal of each seat `retirements` names records for it: that retirement's digest. */
export const retirementsOnChain =
  (company: string, retirements: readonly RetireChange[]) =>
  async (seats: readonly string[]): Promise<ReadonlyMap<string, string | null>> => {
    const recorded = new Map(
      retirements.map(({ seat, statement, threshold }) => [
        seat.toLowerCase(),
        retirementDigestOf(company, seat, { statement, threshold })
      ])
    );
    return new Map(seats.map((seat) => [seat, recorded.get(seat.toLowerCase()) ?? null]));
  };
