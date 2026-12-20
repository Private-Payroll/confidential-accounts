/**
 * One proposal, read on this device from the company's own records: the only source of what a raise, approval or
 * carrying-out is checked against and proved with, so nothing wired to them can hand a device a proposal it did not open.
 */
import { assetIdBytes, NO_ASSET } from '../../../src/core/assets.js';
import { keyOf, type KeysHeld } from '../../../src/core/company-key.js';
import { type Hex, HEX64, parseCanonical, type Sealed, unseal } from '../../../src/core/crypto.js';
import { paymentChecked } from '../../../src/core/device-raise.js';
import type { StateChange } from '../../../src/core/ledger.js';
import { paysCommitmentOf, raiseByOf, raiseKindOf, VAULT_START_KINDS } from '../../../src/core/proposal-filing.js';
import { openRecord } from '../../../src/core/sealed-records.js';
import type { SealedProposal } from '../../../src/core/types.js';
import { vouchedRefusal } from '../../../src/midnight/record-tree.js';
import { FILING_REFUSAL, notOnTheChainNow } from '../../../src/midnight/seat-directory.js';
import { governanceOpenedHere, type ProposalsServed } from './governance-opened-here.js';
import type { OpenedRound } from './governed-call-builder.js';
import { NotOpenedOnThisDevice } from './not-opened-on-this-device.js';
import { oneOffMadeHere, OneOffRefused } from './one-off-here.js';
import { proposalRefusalHere } from './proposal-believed-here.js';
import { refuseWhatNoRoundMay, RoundRefusedHere } from './raise-checks-here.js';
import { assetBlindingHere, type CompanyRecordsHere, runRebuiltHere } from './run-rebuilt-here.js';
import type { SeatingReads } from './seat-request-here.js';
import { judgeIn, kindAsked, listedHere, refusedForItsKey } from './vault-page-doors.js';
export { NotOpenedOnThisDevice } from './not-opened-on-this-device.js';

/** The company's records a proposal is read against: always its directory and proposal standings, the rest when a run is made again. */
export type RecordsForTheRound = Pick<CompanyRecordsHere, 'directory'> & Partial<CompanyRecordsHere>;

const wholeRecords = (records: RecordsForTheRound): records is CompanyRecordsHere => typeof records.runs === 'function';
const hasOneOffDoors = (
  records: RecordsForTheRound
): records is RecordsForTheRound & Pick<CompanyRecordsHere, 'oneOffs' | 'payments'> =>
  records.oneOffs !== undefined && records.payments !== undefined;

const hexOfBytes = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

/**
 * Who filed a proposal, as this device believes it: the filing key of its signed filing, anchored under that seat in the
 * company's records; null for one that carries no signed filing.
 * @throws {NotOpenedOnThisDevice} when the filing does not check.
 */
export async function believedFilerHere(
  records: RecordsForTheRound,
  accountId: string,
  rec: { readonly id: string; readonly keyEpoch: number; readonly filedBy?: { readonly publicKey: string } }
): Promise<string | null> {
  if (rec.filedBy === undefined) return null;
  const here = await records.directory({ records: [{ store: 'proposal', kind: 'proposal', id: rec.id }] });
  const why = proposalRefusalHere(judgeIn(here), accountId, rec);
  if (why !== null) {
    const filer = rec.filedBy.publicKey.toLowerCase();
    const seat = here.dir.seats.find((x) => x.signingKey === filer);
    const passedOver =
      why === FILING_REFUSAL['past-its-boundary'] &&
      seat !== undefined &&
      seat.retired !== null &&
      notOnTheChainNow(seat, here.holders) !== null;
    throw new NotOpenedOnThisDevice(
      `This device does not believe the company's record of this proposal (${why}). Do not ` + 'act on it.',
      passedOver ? { passedOver: true } : undefined
    );
  }
  return rec.filedBy.publicKey.toLowerCase();
}

/** Kinds a device here approves or raises. Any other is refused before anything is read out of it, unless it is opened to be withdrawn. */
const KINDS_A_DEVICE_ACTS_ON = new Set([
  'payroll',
  'transfer',
  'add-signer',
  'remove-signer',
  'set-threshold',
  'set-vault-threshold',
  'set-spending-policy',
  'set-policy-bar',
  'pay-key'
]);

const bytesOfHex = (h: string): Uint8Array => Uint8Array.from(h.match(/../gu)!.map((b) => parseInt(b, 16)));

/*
 * A proposal opened to be withdrawn: believed as its filer filed it, and its chain id made again here from its payload,
 * vault and salt, so the withdrawal can name no other proposal than the one opened.
 */
async function withdrawalOpenedHere(
  records: RecordsForTheRound | undefined,
  accountId: string,
  rec: {
    readonly id: string;
    readonly chainId: string;
    readonly digest: string;
    readonly keyEpoch: number;
    readonly createdAt: string;
    readonly filedBy?: { readonly publicKey: string };
  },
  envelope: { readonly kind: string; readonly summary: string; readonly vault: string },
  salt: string,
  leaf: unknown
): Promise<OpenedRound> {
  /* A removal names the leaf it takes off, so whether that signer's retirement is already filed can be read before it is withdrawn. */
  const removes =
    envelope.kind === 'remove-signer' && typeof leaf === 'string' && HEX64.test(leaf.toLowerCase())
      ? leaf.toLowerCase()
      : null;
  if (envelope.kind === 'remove-signer' && removes === null) {
    throw new NotOpenedOnThisDevice(
      'This proposal does not say which signer it removes, so this device cannot tell whether ' +
        'withdrawing it is safe. Do not act on it.',
      { kind: envelope.kind }
    );
  }
  const identity = records?.roundIdentity;
  if (identity === undefined || typeof identity.proposalIdOf !== 'function') {
    throw new NotOpenedOnThisDevice(
      "This page cannot work out a proposal's identity on the chain, so it cannot check which " +
        'proposal it would withdraw. Reload the page to get the current version.',
      { kind: envelope.kind }
    );
  }
  const digest = String(rec.digest).toLowerCase();
  const vault = String(envelope.vault).toLowerCase();
  const chainId = String(rec.chainId).toLowerCase();
  if (
    ![digest, vault, chainId].every((h) => HEX64.test(h)) ||
    hexOfBytes(identity.proposalIdOf(bytesOfHex(digest), bytesOfHex(vault), bytesOfHex(salt))) !== chainId
  ) {
    throw new NotOpenedOnThisDevice(
      "This proposal's identity on the chain is not the one its own record makes, so this device " +
        'does not know which proposal a withdrawal would close. Do not act on it.',
      { kind: envelope.kind }
    );
  }
  const filedBy =
    rec.filedBy === undefined
      ? null
      : await (async () => {
          if (records === undefined) {
            throw new NotOpenedOnThisDevice(
              "This page cannot read the company's directory, so it cannot check who wrote this " +
                'proposal down. Reload the page to get the current version.',
              { kind: envelope.kind }
            );
          }
          return believedFilerHere(records, accountId, rec);
        })();
  return {
    chainId: rec.chainId,
    digest: rec.digest,
    vault: envelope.vault,
    salt,
    summary: envelope.summary,
    kind: envelope.kind,
    ...(filedBy === null ? {} : { filedBy, raiseBy: raiseByOf(rec.createdAt, raiseKindOf(envelope.kind)) }),
    ...(removes === null ? {} : { removes })
  };
}

/* A vault's set-up proposal is approved only in the wallet, where who its secret is sealed to is checked. */
const VAULT_START_HERE_NOT =
  "This proposal sets up one of the company's vaults, and it is approved only in the wallet, by the " +
  "approval of a vault's set-up step or by setting the vault up, where who its secret is sealed to is checked. Nothing was " +
  "approved here. Approve it from the vault's set-up step instead; it is never withdrawn.";

/** A proposal's envelope as this device opened it. */
export type Envelope = { kind: string; summary: string; vault: string; sealedPayload: Sealed };

/** A proposal's sealed body as this device opened it: what each kind of proposal carries. */
export type ProposalBody = {
  signerId?: unknown;
  newThreshold?: unknown;
  vault?: unknown;
  assetKey?: unknown;
  commitment?: unknown;
  newPolicyBar?: unknown;
  leaf?: unknown;
  retirement?: unknown;
  oneOff?: unknown;
  invite?: unknown;
  invited?: unknown;
  __change?: StateChange;
};

/** A payroll run or a one-off payment as this device makes it again from the company's records; other kinds make none. */
async function madeOpenedHere(
  records: RecordsForTheRound | undefined,
  accountId: string,
  viewingKey: KeysHeld,
  rec: SealedProposal,
  envelope: Envelope,
  change: StateChange,
  body: ProposalBody,
  filedBy: string | null,
  forARaise: boolean
): Promise<OpenedRound['made']> {
  let made: OpenedRound['made'];
  if (envelope.kind === 'payroll') {
    if (records === undefined || !wholeRecords(records)) {
      throw new NotOpenedOnThisDevice(
        "This page cannot read the company's records a payroll run is checked against, so it " +
          `cannot ${forARaise ? 'raise' : 'approve'} one. Reload the page to get the current version.`
      );
    }
    const rebuilt = await runRebuiltHere(records, accountId, rec.id, viewingKey);
    made = rebuilt.made;
    /* What the filing said it pays must be what this device would pay: the signed commitment, against the run built again here. */
    if (rec.filedBy !== undefined) {
      const paying =
        rebuilt.made.retry === undefined ? rebuilt.made.facts : rebuilt.made.retry.map((i) => rebuilt.made.facts[i]!);
      const assetBlinding = await assetBlindingHere(records, accountId, viewingKey);
      const pays = paysCommitmentOf(
        { vault: envelope.vault, asset: String(change.asset), payments: paying.map(paymentChecked) },
        change.salt,
        assetBlinding
      );
      if (String(rec.pays ?? '').toLowerCase() !== pays) {
        throw new NotOpenedOnThisDevice(
          "What the company's record of this proposal says it pays is not what this device " +
            'builds the run to pay, from the vault it names. Do not act on it.'
        );
      }
    }
    /*
     * Every check the raising device ran is run again here, on what this device reads now and by its own clock, for the seat
     * that filed it; a withdrawal never reaches here.
     */
    try {
      await refuseWhatNoRoundMay(records, accountId, viewingKey, {
        run: rebuilt.run,
        leg: rebuilt.leg,
        made: rebuilt.made,
        filedBy: rec.filedBy?.publicKey ?? '',
        proposal: rec.id,
        vault: envelope.vault
      });
    } catch (e) {
      if (!(e instanceof RoundRefusedHere)) throw e;
      throw new NotOpenedOnThisDevice(
        `${e.message}. Do not ${forARaise ? 'send' : 'approve'} it, and tell the person who ` + 'raised it.',
        { cause: e }
      );
    }
  } else if (envelope.kind === 'transfer') {
    /* A one-off payment: made again from the record it names, which must name this proposal, its vault, its currency and its filer. */
    if (records === undefined || filedBy === null || !hasOneOffDoors(records)) {
      throw new NotOpenedOnThisDevice(
        "This page cannot check who raised this one-off payment against the company's records, so it " +
          `cannot ${forARaise ? 'raise' : 'approve'} it. Reload the page to get the current version.`
      );
    }
    try {
      made = await oneOffMadeHere(
        records,
        accountId,
        { id: rec.id, chainId: rec.chainId, filedBy },
        { vault: envelope.vault, named: body.oneOff, asset: String(change.asset) }
      );
    } catch (e) {
      if (!(e instanceof OneOffRefused)) throw e;
      throw new NotOpenedOnThisDevice(
        `${e.message} Do not ${forARaise ? 'send' : 'approve'} it, and tell the person who raised it.`,
        { cause: e }
      );
    }
  }
  return made;
}

/** Who filed a proposal, as this device believes it; null for one the service wrote down, which names no filer. */
async function filerHere(
  records: RecordsForTheRound | undefined,
  accountId: string,
  rec: SealedProposal
): Promise<string | null> {
  let filedBy: string | null = null;
  if (rec.filedBy !== undefined) {
    if (records === undefined) {
      throw new NotOpenedOnThisDevice(
        "This page cannot read the company's directory, so it cannot check who wrote this " +
          'proposal down. Reload the page to get the current version.'
      );
    }
    filedBy = await believedFilerHere(records, accountId, rec);
  }
  return filedBy;
}

/** The proposal by that name among the company's records, as listed here: one the service withholds or does not hold is refused. */
async function proposalHere(
  service: ProposalsServed,
  accountId: string,
  proposalId: string,
  records: RecordsForTheRound | undefined
): Promise<SealedProposal> {
  if (!service.sealedProposals) {
    throw new NotOpenedOnThisDevice(
      "This page cannot read the company's records, so it cannot check this proposal. Reload " +
        'the page to get the current version.'
    );
  }
  /* A proposal the company's records name and the service leaves out of its list is withheld, not withdrawn (`listedHere`). */
  const served = await service.sealedProposals(accountId);
  const here =
    records === undefined
      ? undefined
      : listedHere(await records.directory(kindAsked('proposal')), 'proposal', served, 'proposal');
  const listed = here ?? served;
  const rec = listed.find((r) => r.id === proposalId);
  if (rec === undefined && here !== undefined) refusedForItsKey(here, proposalId, 'proposal');
  if (!rec || rec.accountId !== accountId) {
    throw new NotOpenedOnThisDevice(
      "This company's records hold no proposal by that name. It may have been withdrawn. " +
        'Reload the page to see where it stands.'
    );
  }
  return rec;
}

/** A proposal's envelope and sealed body, opened with the company's key of its epoch, refused unless it is a kind asked for here. */
function openedRecord(
  rec: SealedProposal,
  viewingKey: KeysHeld,
  onlyKind: string | undefined,
  forAWithdrawal: boolean
): { readonly envelope: Envelope; readonly body: ProposalBody } {
  let envelope: Envelope;
  let body: ProposalBody;
  let key: Hex;
  try {
    key = keyOf(viewingKey, rec.keyEpoch);
    envelope = openRecord('proposals', rec.accountId, rec.sealed, key);
    if (onlyKind !== undefined && envelope.kind !== onlyKind) {
      throw new NotOpenedOnThisDevice(
        `This proposal is not the kind asked for (${onlyKind}), so it was not checked further here.`,
        { kind: envelope.kind }
      );
    }
    if (!forAWithdrawal && VAULT_START_KINDS.includes(envelope.kind)) {
      throw new NotOpenedOnThisDevice(VAULT_START_HERE_NOT, { kind: envelope.kind });
    }
    if (!forAWithdrawal && !KINDS_A_DEVICE_ACTS_ON.has(envelope.kind)) {
      throw new NotOpenedOnThisDevice(
        'This page acts on payroll runs, one-off payments from a vault, access for new signers, removing ' +
          "a signer, changes to the approvals required by the company or by one of its vaults, vaults' spending policies and changes of the pay key, and this " +
          'proposal is none of those, so it cannot be approved from this device yet. Leave it unapproved.',
        { kind: envelope.kind }
      );
    }
    body = parseCanonical(unseal(envelope.sealedPayload, key));
  } catch (e) {
    if (e instanceof NotOpenedOnThisDevice) throw e;
    throw new NotOpenedOnThisDevice(
      "This device cannot read the company's record of this proposal, so it cannot check it. " +
        'Reload the page and try again. If it happens again, do not act on this proposal.',
      { cause: e }
    );
  }
  return { envelope, body };
}

/**
 * Opens one proposal on this device from the company's own records, with the company's key of its epoch.
 * @throws {NotOpenedOnThisDevice} when anything in it cannot be read or checked here; nothing is built from it.
 */
export async function openTheRoundHere(
  service: ProposalsServed,
  accountId: string,
  proposalId: string,
  viewingKey: KeysHeld,
  forARaise: boolean,
  records?: RecordsForTheRound,
  /** The leaf each opening makes, in this device's vault worker: a seat's leaf is approved here only as its opening makes it. */
  leaves?: SeatingReads['leaves'],
  /**
   * Opened to be withdrawn: a withdrawal pays nobody and changes nothing, so any kind is opened and only its chain id is
   * held; what it pays or changes is not checked.
   */
  forAWithdrawal = false,
  /**
   * Opened only to learn whether it is this kind: any other is refused with its kind once its record is open, so a run
   * failing its own checks never holds up an approval of something else.
   */
  onlyKind?: string
): Promise<OpenedRound> {
  const rec = await proposalHere(service, accountId, proposalId, records);
  const { envelope, body } = openedRecord(rec, viewingKey, onlyKind, forAWithdrawal);
  const change = body.__change;
  if (!change || typeof change.salt !== 'string' || !HEX64.test(change.salt)) {
    throw new NotOpenedOnThisDevice(
      "This proposal's record is incomplete, so this device cannot check it. Withdraw the " +
        'proposal and raise it again.'
    );
  }
  if (forAWithdrawal) return withdrawalOpenedHere(records, accountId, rec, envelope, change.salt, body.leaf);
  /* A run in no asset is a vault's set-up step, approved only in the wallet where its secret's keys are checked; refused here. */
  if (envelope.kind === 'payroll' && String(change.asset).toLowerCase() === NO_ASSET) {
    throw new NotOpenedOnThisDevice(
      `This proposal pays nothing: ${VAULT_START_HERE_NOT.replace(/^This proposal /u, 'it ')}`,
      { kind: envelope.kind }
    );
  }
  const { governance, retirement } = await governanceOpenedHere(
    service,
    accountId,
    viewingKey,
    rec,
    envelope,
    change,
    body,
    records,
    leaves
  );
  /*
   * A proposal a seat's device wrote down is believed only as that seat filed it; one the service wrote down names no filer,
   * and is refused wherever who raised it must be known.
   */
  const filedBy = await filerHere(records, accountId, rec);
  /* A run or one-off payment is approved only as this device reads it from the company's records, and made again from them. */
  const made = await madeOpenedHere(records, accountId, viewingKey, rec, envelope, change, body, filedBy, forARaise);
  /*
   * What a run's salt was made from, as its proposal seals it, and whether this device checked that head itself (its own
   * database, never the service); a proposal sealing none is refused at the approval.
   */
  let vouched: OpenedRound['vouched'];
  if (envelope.kind === 'payroll' && vouchedRefusal(change.vouched) === null) {
    const head = change.vouched!.head.toLowerCase();
    const kept = (await records?.checked?.()) ?? null;
    vouched = {
      head: head as Hex,
      r: change.vouched!.r.toLowerCase() as Hex,
      checkedHere: kept !== null && kept.heads.some((h) => h.toLowerCase() === head)
    };
  }
  let half: OpenedRound['half'];
  if (forARaise) {
    /* The account's own name for the asset, which is what the asset witness answers with. */
    const named = { assetId: assetIdBytes(change.asset) };
    half = {
      assetId: hexOfBytes(named.assetId),
      changeAmount: String(change.amount),
      changeBatchDigest: change.batchDigest
    };
  }
  return {
    chainId: rec.chainId,
    digest: rec.digest,
    vault: envelope.vault,
    salt: change.salt,
    summary: envelope.summary,
    ...(vouched === undefined ? {} : { vouched }),
    ...(governance === undefined ? {} : { governance }),
    ...(half === undefined ? {} : { half }),
    ...(retirement === undefined ? {} : { retirement }),
    ...(made === undefined ? {} : { made }),
    ...(filedBy === null ? {} : { filedBy }),
    ...(forARaise && filedBy !== null ? { raiseBy: raiseByOf(rec.createdAt, raiseKindOf(envelope.kind)) } : {})
  };
}
