import { type AccountAddress, type CompanyLabel, readAccountAddress } from 'midnight-identity/profile/company-label';
import { type CopyHandedIn, MOST_COPIES } from 'midnight-identity/profile/request';
import { type AssetRegistry, assets } from 'vaults-core/core/assets.js';
import type { Hex } from 'vaults-core/core/crypto.js';
import type { SealedAccount } from 'vaults-core/core/types.js';
import { SealedNotePool } from 'vaults-core/midnight/vault-pool.js';
import { type PrivateAmount, privateAmount } from 'vaults-ui';
import type { CompanyKeyHere } from 'vaults-web-shared/company-key-here.js';
import type { DeviceRecords, DeviceSigner } from 'vaults-web-shared/deposit-on-device.js';
import { deviceVaultHoldings } from 'vaults-web-shared/device-vault-holdings.js';
import { browserInFlightRecords } from 'vaults-web-shared/in-flight-in-this-browser.js';
import {
  companyKeyReleasedFor,
  type OpenedAccount,
  ownCopyReleasedFor,
  seatShownHere
} from 'vaults-web-shared/keyring.js';
import type { VaultRecordAsked } from 'vaults-web-shared/records-source.js';
import type { FreshJudge, ReadsThroughTheView } from 'vaults-web-shared/sealed-store-reach.js';
import { FilingNotBelieved } from 'vaults-web-shared/sealed-store-refusals.js';
import { coinsKeptOnThisDevice } from 'vaults-web-shared/vault-coins-kept-here.js';
import { unnamedKeptIn, vaultNotesHere } from 'vaults-web-shared/vault-notes-here.js';
import {
  deviceSignerFrom,
  type DirectoryRead,
  readersIn,
  recordsReadHere
} from 'vaults-web-shared/vault-page-doors.js';
import { wireOf } from 'vaults-web-shared/vault-payment-in-flight.js';
import type { VaultBuilderClient } from 'vaults-web-shared/vault-worker-client.js';
import type { VaultsReadOnce } from 'vaults-web-shared/vaults-read-in-the-view.js';

import { FAULT, Fault } from '../faults.js';
import {
  companyKeysFor,
  companyKeysQuietlyFor,
  directoryHereFor,
  filingJudgeFor,
  openedHere,
  openedQuietly,
  type PageView,
  sealedIn,
  storeReachIn,
  vaultOnChainIn,
  walletIndexerIn
} from './filing-judge.js';
import { keyringFor } from './keyring-person.js';
import { ACT_REFUSAL, type ActRefusal, refusalOf } from './refusals.js';
import { theVaultBuilder } from './vault-builder.js';

/* What a vault holds privately, read on this device from its sealed pool and the chain and handed to a screen as
 * amounts; a read of the money signs nothing and asks the wallet for nothing. */

/** The pool's record, the answer that the pool read is the newest, and the commitment a seat's copy is read under: the
 * shared code's names, passed and never shown. */
const LEDGER = { pool: 'pool', theNewest: 'the-newest', copyUnder: 'commitment' } as const;

/** Which of the four things a read of a vault's private money found. */
export const PRIVATE_MONEY = {
  held: 'held',
  nothingYet: 'nothing-yet',
  notBelieved: 'not-believed',
  unreadable: 'unreadable'
} as const;

/** Why a vault's private money could not be read: no company key here, the wallet did not answer, the chain or indexer
 * not reached, a ledger of another shape, no record of notes the chain holds, or anything else. */
export const COULD_NOT_READ = {
  noKeys: 'no-keys',
  walletRefused: 'wallet-refused',
  chain: 'chain',
  layout: 'layout',
  record: 'record',
  other: 'other'
} as const;
type CouldNotRead = (typeof COULD_NOT_READ)[keyof typeof COULD_NOT_READ];

/** What a read of a vault's private money found: when held, one amount for each listed token it holds, in the registry's
 * order, and a count of unlisted tokens, which have no decimals to be shown with. */
export type VaultPrivateMoney =
  | {
      readonly of: typeof PRIVATE_MONEY.held;
      readonly amounts: readonly PrivateAmount[];
      readonly unrecognised: number;
    }
  | { readonly of: typeof PRIVATE_MONEY.nothingYet }
  | { readonly of: typeof PRIVATE_MONEY.notBelieved }
  | { readonly of: typeof PRIVATE_MONEY.unreadable; readonly why: CouldNotRead };

const unreadable = (why: CouldNotRead): VaultPrivateMoney => ({ of: PRIVATE_MONEY.unreadable, why });

/** The refusals that mean the person's wallet was asked and did not answer: declined, closed, out of time or silent. */
const WALLET_DID_NOT_ANSWER: ReadonlySet<ActRefusal> = new Set([
  ACT_REFUSAL.declined,
  ACT_REFUSAL.expired,
  ACT_REFUSAL.ranOut,
  ACT_REFUSAL.unreadable,
  ACT_REFUSAL.noWindow,
  ACT_REFUSAL.windowGone,
  ACT_REFUSAL.gaveUp,
  ACT_REFUSAL.silent
]);

/** What a failure the read ran into means for the screen, told by its kind: a record no seat signed, a wallet that did not answer, or something else. */
function readFailed(e: unknown): VaultPrivateMoney {
  if (e instanceof FilingNotBelieved) return { of: PRIVATE_MONEY.notBelieved };
  const why = refusalOf(e);
  if (why === ACT_REFUSAL.notOpenedYet) return unreadable(COULD_NOT_READ.noKeys);
  return unreadable(WALLET_DID_NOT_ANSWER.has(why) ? COULD_NOT_READ.walletRefused : COULD_NOT_READ.other);
}

/** What a signer's seat on this device gives a read of a vault's private money: the company, its key, the seat, its
 * directory and records believed only when a seat it names filed them; nothing secret, and nothing here files. */
export interface SeatAndRecordsHere {
  /** The company's view every read here was made through, and every read that follows is. */
  readonly view: PageView;
  readonly sealed: SealedAccount;
  readonly company: CompanyLabel;
  readonly account: AccountAddress;
  /** The company's account as this device opened it, the signers it believes among them. */
  readonly opened: OpenedAccount;
  readonly builder: VaultBuilderClient;
  readonly companyKey: Hex;
  /** This signer's seat and the records key their copies are wrapped to. */
  readonly mine: DeviceSigner;
  /** The seat's leaf as the company's believed directory names it, which `mine` is made from: what a read of the company's spending policies derives its own seat from. */
  readonly leaf: string;
  /** Every epoch of the company's key this signer's seat holds, as the company's own judges open them; the sealed records are read with it. */
  readonly viewingKey: CompanyKeyHere;
  readonly directory: DirectoryRead;
  /** Who this device believes filed each of the company's records, asked afresh for each read. */
  readonly judge: FreshJudge;
  readonly readers: ReturnType<typeof readersIn>;
  readonly records: DeviceRecords;
  /** Each vault whose copy this call's gather could not read off the chain, with why; empty when nothing was gathered. */
  readonly unread: ReadonlyMap<string, unknown>;
}

/** What one gather of this seat's copies found: the copies to hand in, and each vault whose copy could not be read. */
interface Gathered {
  readonly copies: readonly CopyHandedIn[];
  readonly unread: ReadonlyMap<string, unknown>;
}

const NOTHING_GATHERED: Gathered = { copies: [], unread: new Map() };

/* Per company, the vaults this tab's last gather could not read: the next gather that may ask asks for them again. */
const notGathered = new Map<string, ReadonlyMap<string, unknown>>();

/** The seat, keys and records `personId` reads `view`'s company with here, or why not. With `release`, a missing key or
 * vault secrets are asked of the wallet once, with this seat's copies read off the chain; without it, nothing is asked. */
export async function seatAndRecordsHere(
  personId: string,
  view: PageView,
  release?: (copies: readonly CopyHandedIn[]) => Promise<unknown>
): Promise<SeatAndRecordsHere | ActRefusal> {
  const companyId = view.company;
  if (!(await keyringFor(personId))) return ACT_REFUSAL.notSignedIn;
  const sealed = await sealedIn(view);
  const shown = await seatShownHere(companyId);
  if (shown === null) return ACT_REFUSAL.noKeysHere;
  /* A read made as a page loads never opens the wallet's window: only a press hands in `release`. */
  const opened = await (release === undefined ? openedQuietly : openedHere)(view, sealed);
  if (opened === null) return ACT_REFUSAL.didNotFinish;
  const builder = await theVaultBuilder();
  const company = (sealed.companyLabel ?? null) as CompanyLabel | null;
  const account = readAccountAddress(sealed.contractAddress);
  if (company === null || account === null) return ACT_REFUSAL.didNotFinish;
  /* Believed only when a seat the directory names filed it, checked against a fresh read by this person's own wallet. */
  const viewingKey: CompanyKeyHere = await (release === undefined ? companyKeysQuietlyFor : companyKeysFor)(
    view,
    sealed,
    shown
  );
  const judge = filingJudgeFor(view, company, account, viewingKey, async () => opened);
  const directory = directoryHereFor(view, company, account, viewingKey, async () => opened);
  /* This signer's seat: the one the directory names for their public key, the only seat a vault's records are wrapped to them under. */
  let here: Awaited<ReturnType<DirectoryRead>>;
  try {
    here = await directory();
  } catch (e) {
    const why = refusalOf(e);
    return WALLET_DID_NOT_ANSWER.has(why) ? why : ACT_REFUSAL.unreachable;
  }
  const own = here.dir.seats.find((x) => x.signingKey.toLowerCase() === shown.signingPublicKey);
  if (own === undefined) return ACT_REFUSAL.noSeat;
  /* The company key and opened copies this tab's wallet already released, or asked for now when the caller may ask:
     every vault again while one is not yet gathered, since a release opens only the copies it was handed. */
  const held = companyKeyReleasedFor(companyId) !== null;
  const { copies, unread } =
    release === undefined ||
    (held && ownCopyReleasedFor(companyId) !== undefined && (notGathered.get(companyId)?.size ?? 0) === 0)
      ? NOTHING_GATHERED
      : await ownCopiesOnTheChain(view, builder, own.seat);
  if (release !== undefined) notGathered.set(companyId, unread);
  if (release !== undefined && (!held || copies.length > 0)) await release(copies);
  const companyKey = companyKeyReleasedFor(companyId);
  if (companyKey === null) return ACT_REFUSAL.noKeysHere;
  const mine = deviceSignerFrom(own.seat, companyKey, ownCopyReleasedFor(companyId));
  const readers = readersIn(directory);
  const records = recordsReadHere(judge, storeReachIn(view));
  return {
    view,
    sealed,
    company,
    account,
    opened,
    builder,
    companyKey,
    mine,
    leaf: own.seat,
    viewingKey,
    directory,
    judge,
    readers,
    records,
    unread
  };
}

/** This seat's sealed copy of each adopted vault's secret, read off the chain at the person's own wallet's indexer; a
 * vault that cannot be read is named with why, and the others are still read. */
async function ownCopiesOnTheChain(view: PageView, builder: VaultBuilderClient, leaf: string): Promise<Gathered> {
  const indexer = await walletIndexerIn(view);
  if (indexer === null || builder.ownChainCopy === undefined) return NOTHING_GATHERED;
  const reader = leaf.toLowerCase();
  const vaults = (await view.holders()).adoptedVaults.slice(0, MOST_COPIES);
  const read = await Promise.allSettled(
    vaults.map(async (vault) => {
      const onChain = await vaultOnChainIn(view, vault, indexer);
      if (!onChain.onChain) return null;
      const copy = await builder.ownChainCopy?.({ vault, state: onChain.state, reader, of: LEDGER.copyUnder });
      return copy?.parts ?? null;
    })
  );
  const copies: CopyHandedIn[] = [];
  const unread = new Map<string, unknown>();
  read.forEach((r, at) => {
    const vault = vaults[at]!.toLowerCase();
    if (r.status === 'rejected') unread.set(vault, r.reason);
    else if (r.value !== null) copies.push({ vault, reader, parts: r.value.map((p) => p.toLowerCase()) });
  });
  return { copies, unread };
}

/*
 * Where a vault's private money is read from: the vault store, its pool and the journals a rebuild of its notes reads,
 * and the name of the view's layer that holds the seat and records every vault's read shares.
 */
const MONEY_READ = {
  store: 'vault',
  records: ['pool', 'deposit-journal', 'payment-journal'],
  layer: 'vault-private-money:'
} as const;

/** The seat and records a vault's private money is read with, made once for every vault read through one view, or why
 * this seat cannot read any; `records` are the vault records as this view reads them. */
type MoneyReadInTheView =
  | { readonly refused: ActRefusal; readonly here?: never }
  | { readonly refused?: never; readonly here: SeatAndRecordsHere; readonly records: DeviceRecords };

/** Every adopted vault's records, declared to the view and read together at the first ask; if that read fails, each is
 * asked alone in turn, so one vault's fault fails only its tile. */
function vaultRecordsJoinedIn(view: PageView, adopted: readonly string[]): ReadsThroughTheView {
  const reach = storeReachIn(view);
  const asked: VaultRecordAsked[] = adopted.flatMap((v) =>
    MONEY_READ.records.map((record) => ({ vault: v.toLowerCase(), record }))
  );
  view.declare({ records: asked.map((a) => ({ store: MONEY_READ.store, kind: a.record, id: a.vault })) });
  const vaults = new Set(asked.map((a) => a.vault));
  const declared = (a: VaultRecordAsked): boolean =>
    vaults.has(a.vault) && (MONEY_READ.records as readonly string[]).includes(a.record);
  let joined: Promise<void> | null = null;
  let joinedFailed = false;
  let alone: Promise<void> = Promise.resolve();
  const vaultRecord = async (a: VaultRecordAsked): Promise<unknown> => {
    if (a.every === true || !declared(a)) return reach.vaultRecord(a);
    /* A joined read that failed is kept as failed, never as an answer: each record is asked alone after it. */
    joined ??= view.vaultRecords(asked).then(
      () => undefined,
      () => {
        joinedFailed = true;
      }
    );
    await joined;
    if (!joinedFailed) return reach.vaultRecord(a);
    /* One after another, so no two join in one ask again. */
    const own = alone.then(() => reach.vaultRecord(a));
    alone = own.then(
      () => undefined,
      () => {
        /* This record's failure is its own read's answer; the next is still asked. */
      }
    );
    return own;
  };
  return { ...reach, vaultRecord };
}

/** The seat and vault records every read of private money uses, made once in the view's layer for `personId`, so the
 * tiles of one opening share them and they go when the view ends. */
const moneyReadIn = (personId: string, view: PageView): Promise<MoneyReadInTheView> =>
  view.layer(MONEY_READ.layer + personId, async () => {
    const here = await seatAndRecordsHere(personId, view);
    if (typeof here === 'string') return { refused: here };
    const joined = vaultRecordsJoinedIn(view, (await view.holders()).adoptedVaults);
    return { here, records: recordsReadHere(here.judge, joined) };
  });

/** The vault's state on the chain as a rebuild reads it, through the view's one read of every adopted vault in `round`;
 * the rebuild reads no circuits, so nothing more is declared. */
const chainReadIn = (view: PageView, round: number): VaultsReadOnce => ({
  declare: () => undefined,
  read: (v, indexer) => vaultOnChainIn(view, v, indexer, round)
});

/** What `vault` holds privately for `personId`: the amounts, nothing yet, a record not believed, or unreadable with why,
 * never shown as nothing held; `round` is 0 or one the view handed out to read again. */
export async function readVaultPrivateMoney(
  personId: string,
  view: PageView,
  vault: string,
  { registry = assets, round = 0 }: { readonly registry?: AssetRegistry; readonly round?: number } = {}
): Promise<VaultPrivateMoney> {
  try {
    const read = await moneyReadIn(personId, view);
    if (read.refused !== undefined) {
      const here = read.refused;
      return unreadable(
        here === ACT_REFUSAL.noKeysHere
          ? COULD_NOT_READ.noKeys
          : WALLET_DID_NOT_ANSWER.has(here)
            ? COULD_NOT_READ.walletRefused
            : here === ACT_REFUSAL.unreachable
              ? COULD_NOT_READ.chain
              : COULD_NOT_READ.other
      );
    }
    const {
      here: { builder, account: address, mine, readers },
      records
    } = read;
    /* A vault the account has not adopted is in no joined read: its pool is named now, so the others' read proves it too. */
    view.declare({ records: [{ store: MONEY_READ.store, kind: LEDGER.pool, id: vault.toLowerCase() }] });
    const poolStore = records(LEDGER.pool);
    const pool = new SealedNotePool(
      poolStore,
      { signerId: mine.signerId, wrappingSecret: mine.wrappingSecret },
      readers.signers
    );
    const holdings = deviceVaultHoldings({
      /* The vault's notes as the chain holds them, read in this device's vault worker at the indexer this person's own wallet names, through the view with every vault the account adopted. */
      chain: async (v) => {
        const indexer = await walletIndexerIn(view);
        /* A wallet that names no indexer has the vault read nowhere: the reader answers that the chain was not read. */
        return indexer === null ? { onChain: false } : vaultOnChainIn(view, v, indexer, round);
      },
      /* The pool opened with this signer's key, or null when the company's records hold none for the vault: a pool that is filed and cannot be opened or is not believed throws, and is never null. */
      pool: async (v) => ((await poolStore.get(v)) === null ? null : (await pool.load(v)).notes),
      heldCommitmentOf: async (v, note) => (await builder.commitments({ vault: v, coin: wireOf(note) })).held,
      /* The vault's notes rebuilt here before they are summed, filed again where this seat may file and counted either
       * way, read at the indexer and through the holders this person's own wallet names. */
      fileAgain: async (v) => {
        const rebuilt = await vaultNotesHere(
          {
            account: address,
            builder,
            me: mine,
            records,
            signers: readers.signers,
            /* No seat is given: the read files nothing, and what it finds owed is filed by a seat action in the wallet. */
            indexer: () => walletIndexerIn(view),
            vaultsHere: chainReadIn(view, round),
            onChain: async () => ({ holders: await view.holders() }),
            /* A note nobody's records name is looked for once in the same records: the device's own store of the company keeps it. */
            ...unnamedKeptIn(view),
            /* The coins this device keeps, in this browser's own storage; a browser with none keeps nothing and the rest still reads. */
            ...((globalThis as { indexedDB?: IDBFactory }).indexedDB === undefined
              ? {}
              : {
                  kept: coinsKeptOnThisDevice(browserInFlightRecords(), {
                    signerId: mine.signerId,
                    wrappingSecret: mine.wrappingSecret
                  })
                })
          },
          v
        );
        return {
          answer: LEDGER.theNewest,
          said: rebuilt.leaver ?? [],
          ...(rebuilt.of === 'not-read' ? {} : { notes: rebuilt.notes })
        };
      },
      /* Only what the vault holds is read here; whether payments fit is asked where a payment is made. */
      paymentsFit: () => {
        throw new Fault(FAULT.vaultPaymentsNotAsked);
      }
    });
    const assetsOf = registry.all().filter((asset) => typeof asset.ledger.shielded === 'string');
    const tokens = assetsOf.map((asset) => asset.ledger.shielded).filter((t): t is string => typeof t === 'string');
    if (new Set(tokens.map((t) => t.toLowerCase())).size !== tokens.length) return unreadable(COULD_NOT_READ.other);
    const found = await holdings.privateNotes(vault, tokens);
    switch (found.of) {
      case 'nothing-yet':
        return { of: PRIVATE_MONEY.nothingYet };
      case 'unfiled':
        return unreadable(COULD_NOT_READ.record);
      case 'contradicted':
        return { of: PRIVATE_MONEY.notBelieved };
      case 'unreadable': {
        if (found.because === 'layout') return unreadable(COULD_NOT_READ.layout);
        if (found.because === 'record') return unreadable(COULD_NOT_READ.record);
        const failed = found.cause === undefined ? null : readFailed(found.cause);
        return failed !== null && failed.of !== PRIVATE_MONEY.unreadable
          ? failed
          : failed !== null && failed.why !== COULD_NOT_READ.other
            ? failed
            : unreadable(COULD_NOT_READ.chain);
      }
      default: {
        const amounts: PrivateAmount[] = [];
        assetsOf.forEach((asset, at) => {
          const amount = found.amounts[at]!;
          if (amount > 0n) amounts.push(privateAmount(amount, asset.decimals, asset.symbol));
        });
        return { of: PRIVATE_MONEY.held, amounts, unrecognised: found.unrecognised };
      }
    }
  } catch (e) {
    return readFailed(e);
  }
}
