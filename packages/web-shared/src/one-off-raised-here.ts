/** A one-off payment from a vault, raised on a signer's device as a run of one payee and offered to pay once approved;
 * the service is sent only sealed records, the signed proposal and the call, never what is paid or to whom. */
import {
  type AssetId,
  assetIdBytes,
  assetIdHex,
  type AssetRegistry,
  assets as theAssets
} from 'vaults-core/core/assets.js';
import type { KeysHeld } from 'vaults-core/core/company-key.js';
import { sealingWith } from 'vaults-core/core/company-key.js';
import { canonical, fromHex, type Hex, signingPublicKeyOf, toHex } from 'vaults-core/core/crypto.js';
import type { PaymentsAmong } from 'vaults-core/core/ledger.js';
import type { Privacy } from 'vaults-core/core/movement.js';
import {
  batchDigestOf,
  raiseByOf,
  sealTransferProposal,
  signProposalFiling
} from 'vaults-core/core/proposal-filing.js';
import { refuseARunNoVaultCanPay } from 'vaults-core/core/run-raising.js';
import { refuseWhatTheVaultCannotPay } from 'vaults-core/core/vault-holdings.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import {
  newOneOffId,
  newOneOffSeed,
  ONE_OFF_KIND,
  ONE_OFF_VERSION,
  type OneOffGiven,
  type OneOffOpened,
  type OneOffPayee,
  OneOffRefused,
  oneOffTidied,
  openOneOff,
  sealOneOff
} from 'vaults-core/midnight/one-off-record.js';
import { rootOfPayments } from 'vaults-core/midnight/payout-tree.js';
import {
  assemblePrivatePayments,
  type PrivatePaymentOrderOnTheWire
} from 'vaults-core/midnight/private-payment-wire.js';
import { companyRecordEntry, proposalEntry } from 'vaults-core/midnight/record-manifest.js';
import { oneOffSaltOf } from 'vaults-core/midnight/run-keys.js';
import { type SealedCompanyRecord, verifiedCompanyFiler } from 'vaults-core/midnight/sealed-record-wire.js';
import { VaultPoolVersionAlreadyFiled } from 'vaults-core/midnight/vault-pool.js';

import type { OpenedRound, RaiseRunOrder } from './governed-call-builder.js';
import {
  builtAndHandedOver,
  builtOnTheChainNow,
  type RoundOnThePage,
  shownOnTheChain
} from './governed-call-on-device.js';
import { handedOver, RECORDED_ALREADY, saysNothingWasSent } from './hand-over.js';
import { keysByPurpose } from './keys-by-purpose.js';
import { LegNotRaisedHere, type RunIdentityFunctions } from './leg-raise-doors.js';
import { seatThatMayFileHere } from './may-file-here.js';
import {
  type OneOffBelieved,
  oneOffBuiltHere,
  oneOffRaisedByHere,
  type OneOffReadDoors,
  type OneOffRecords,
  type OneOffsHere,
  refuseAOneOffToAnotherVendorHere
} from './one-off-here.js';
import {
  keptAsRaised,
  mayHaveLeft,
  type OneOffFound,
  type OneOffsRaised,
  type OneOffUnderWay,
  oneOffUnderWay,
  slotOfAPayment
} from './one-off-under-way.js';
import type { RaiseDoors } from './payroll-run-on-device.js';
import { refuseWhatThePolicyWouldNotCharge } from './raise-checks-here.js';
import { enteredAndAnchored } from './raise-written-here.js';
import { filedWithItsEntries, type RecordsEntered } from './record-entered-here.js';
import { approvalsItsBandNeeds } from './run-raised-here.js';
import { assetBlindingHere, type CompanyRecordsHere } from './run-rebuilt-here.js';
import { FilingNotBelieved } from './sealed-store-refusals.js';

/** What filing a one-off needs beyond reading one: the seat's signing secret, the store's filings, and where filings are entered. */
export interface OneOffFilingDoors extends Omit<OneOffReadDoors, 'open'> {
  readonly signingSecret: Hex;
  readonly records: OneOffRecords;
  readonly entered: RecordsEntered;
  /** The company key's epoch a filing names when `keys` is one bare key; a device's keys seal under the key in force. */
  readonly keyEpoch: number;
}

/** A one-off payment's record that was not filed, and why. Nothing was filed. */
export class OneOffNotFiled extends Error {
  constructor(why: string, options?: { cause?: unknown }) {
    super(`This one-off payment was not filed: ${why}.`, options);
    this.name = 'OneOffNotFiled';
  }
}

/** What a one-off says, written one way, so two records of it compare as text. */
const factsOf = (o: OneOffOpened): string =>
  canonical({
    vault: o.vault,
    asset: o.asset,
    amount: o.amount.toString(),
    payee: o.payee,
    reason: o.reason,
    proposal: o.proposal,
    run: {
      opensAt: o.run.opensAt.toString(),
      closesAt: o.run.closesAt.toString(),
      required: o.run.required.toString()
    },
    seed: o.seed
  });

/** This seat in the directory this device believes, if it may file a one-off (`seatThatMayFileHere`); otherwise why not. */
async function thisSeatHere(
  doors: Pick<OneOffFilingDoors, 'signingSecret' | 'directory'>
): Promise<{ readonly seat: string } | string> {
  const mine = seatThatMayFileHere(
    await doors.directory(),
    signingPublicKeyOf(doors.signingSecret),
    ONE_OFF_KIND,
    "your seat's role on this company may not propose payments from a vault"
  );
  return typeof mine === 'string' ? mine : { seat: mine.seat };
}

/** Whether `rec` is this seat's own filing of exactly this one-off. */
const mineAndTheSame = (doors: OneOffFilingDoors, rec: SealedCompanyRecord, given: OneOffOpened): boolean => {
  if (verifiedCompanyFiler(rec)?.toLowerCase() !== signingPublicKeyOf(doors.signingSecret).toLowerCase()) return false;
  try {
    return factsOf(openOneOff(rec, keysByPurpose(doors.keys).at(rec.keyEpoch), doors.registry)) === factsOf(given);
  } catch {
    return false;
  }
};

/** Files a one-off payment's record from this seat with its entry, sealed under the company's key in force. Filed once:
 * the same seat filing the same one-off again enters it again, and an id another record holds is refused. */
export async function fileOneOffHere(
  doors: OneOffFilingDoors,
  input: { readonly id: string; readonly given: OneOffGiven }
): Promise<{ readonly state: 'filed' | 'entered-again'; readonly id: string; readonly version: number }> {
  const seat = await thisSeatHere(doors);
  if (typeof seat === 'string') throw new OneOffNotFiled(seat);
  let rec: SealedCompanyRecord;
  let given: OneOffOpened;
  try {
    const sealing = sealingWith(doors.keys, doors.keyEpoch);
    rec = sealOneOff({
      company: doors.accountId,
      id: input.id,
      keyEpoch: sealing.epoch,
      key: sealing.key,
      given: input.given,
      ...(doors.registry === undefined ? {} : { registry: doors.registry })
    });
    given = openOneOff(rec, keysByPurpose(doors.keys).at(rec.keyEpoch), doors.registry);
  } catch (e) {
    if (e instanceof OneOffRefused) throw new OneOffNotFiled(messageOf(e), { cause: e });
    throw e;
  }
  let held: SealedCompanyRecord | null;
  try {
    held = await doors.records.at(ONE_OFF_KIND, input.id, ONE_OFF_VERSION);
  } catch (e) {
    if (!(e instanceof FilingNotBelieved))
      throw new OneOffNotFiled(
        `this wallet could not check whether its record is already filed (${messageOf(e)}). Press Pay again in a minute`,
        { cause: e }
      );
    held = await doors.records.served(ONE_OFF_KIND, input.id).catch(() => null);
    if (held === null)
      throw new OneOffNotFiled(
        `a record is already filed under its number and this wallet cannot trust it (${messageOf(e)}). Press Pay again in a minute`,
        { cause: e }
      );
  }
  if (held !== null) {
    if (!mineAndTheSame(doors, held, given))
      throw new OneOffNotFiled('another record is already filed under this id; raise it under a new one');
    await doors.entered.enter([companyRecordEntry(held)]);
    return { state: 'entered-again', id: input.id, version: held.version };
  }
  try {
    await doors.records.put(rec);
  } catch (e) {
    if (e instanceof VaultPoolVersionAlreadyFiled) {
      throw new OneOffNotFiled(
        'another record was filed under this id while this one was made; raise it under a new one',
        { cause: e }
      );
    }
    throw e;
  }
  return { state: 'filed', id: input.id, version: rec.version };
}

/** What raising a one-off payment needs of this device. */
export interface OneOffRaiseDoors extends RaiseDoors {
  readonly records: CompanyRecordsHere & { readonly oneOffs: OneOffsHere };
  /** Where the one-off's record is filed, and the newest version as served, unjudged, to resume a filing from. */
  readonly oneOffFiling: Pick<OneOffRecords, 'put' | 'served'>;
  readonly filing: { readonly seat: string; readonly keyEpoch: number; readonly newId: () => string };
  readonly runs: RunIdentityFunctions;
  readonly recorded: { readonly entered: RecordsEntered; readonly anchor: () => Promise<unknown> };
  readonly now?: () => Date;
  /** The chain's time, in milliseconds, which says whether one written down before may still stand. */
  readonly chainTime: () => Promise<number>;
  /** Where this browser keeps which proposal it raised each payment as. */
  readonly raised: OneOffsRaised;
}

/** A one-off payment as it is asked for. */
export interface OneOffAsked {
  readonly vault: string;
  readonly asset: AssetId;
  readonly amount: bigint;
  readonly form: Privacy;
  readonly payee: OneOffPayee;
  readonly reason: string;
  /** Its window, in seconds since the Unix epoch. */
  readonly opensAt: bigint;
  readonly closesAt: bigint;
}

/** A summary every one-off's proposal carries alike: what it pays, to whom and why are in its record. */
const SUMMARY = 'One-off payment from a vault';

/** The one-off as its record keeps it, or refused with why. */
const tidiedOrRefused = (given: OneOffGiven, registry: AssetRegistry): OneOffOpened => {
  try {
    return oneOffTidied(given, registry);
  } catch (e) {
    throw e instanceof OneOffRefused ? new LegNotRaisedHere(e.message) : e;
  }
};

/** The checks a one-off passes before anything is filed or sent: its record, its vendor, its window, the policy and
 * what the vault can pay. @throws LegNotRaisedHere with the reason */
async function checkedBeforeAnythingIsFiled(
  doors: OneOffRaiseDoors,
  input: OneOffAsked & { readonly viewingKey: KeysHeld },
  registry: AssetRegistry,
  vault: Hex,
  draft: (chainId: Hex, required: bigint) => OneOffGiven
) {
  const { records } = doors;
  const key = input.viewingKey;
  const tidied = tidiedOrRefused(draft('00'.repeat(32) as Hex, 0n), registry);
  try {
    await refuseAOneOffToAnotherVendorHere(records, tidied);
  } catch (e) {
    if (e instanceof OneOffRefused) throw new LegNotRaisedHere(e.message);
    throw e;
  }
  const { secrets, tree } = oneOffBuiltHere(tidied, records.oneOffs);
  const root = tree.tree.root;
  const window = { opensAt: input.opensAt, closesAt: input.closesAt };
  const now = (doors.now ?? (() => new Date()))();
  try {
    refuseARunNoVaultCanPay(
      { root, vault, ...window },
      toHex(doors.runs.noVault()),
      BigInt(Math.floor(now.getTime() / 1000))
    );
  } catch (e) {
    throw new LegNotRaisedHere(messageOf(e));
  }
  const { required, policy } = await approvalsItsBandNeeds(doors, key, {
    vault,
    asset: tidied.asset,
    total: tidied.amount,
    window
  });
  try {
    refuseWhatThePolicyWouldNotCharge(policy, tidied.amount, required, 'one-off');
  } catch (e) {
    throw new LegNotRaisedHere(messageOf(e));
  }
  doors.progress?.('checking-the-vault');
  await refuseWhatTheVaultCannotPay(
    doors.holdings,
    {
      vault,
      asset: registry.require(tidied.asset),
      total: tidied.amount,
      payees: 1n,
      payments: [{ payee: { kind: tidied.paidTo.kind }, token: tidied.token, amount: tidied.amount }]
    },
    ['shielded', 'unshielded']
  );
  return { tidied, secrets, root, window, now, required };
}

/** A one-off's `propose` call and the identity it raises, made here from its seed, its window and when it was written down. */
async function oneOffCallMade(
  doors: OneOffRaiseDoors,
  made: {
    readonly key: KeysHeld;
    readonly vault: Hex;
    readonly seed: Hex;
    readonly createdAt: string;
    readonly checked: Awaited<ReturnType<typeof checkedBeforeAnythingIsFiled>>;
  }
) {
  const { records, accountId } = doors;
  const { key, vault, seed } = made;
  const { tidied, secrets, root, window, required } = made.checked;
  const salt = oneOffSaltOf(secrets, doors.runs.retrySaltOf);
  const digest = toHex(doors.runs.runPayload(fromHex(root), 1n, window.opensAt, window.closesAt, BigInt(required)));
  const chainId = toHex(doors.runs.proposalIdOf(fromHex(digest), fromHex(vault), fromHex(salt)));
  const change = { asset: tidied.asset, amount: tidied.amount, batchDigest: batchDigestOf([]), salt };
  const assetBlinding = await assetBlindingHere(records, accountId, key);
  const named = { assetId: assetIdBytes(tidied.asset) };
  const assetId = toHex(named.assetId);
  const opened: OpenedRound = {
    chainId,
    digest,
    vault,
    salt,
    summary: SUMMARY,
    raiseBy: raiseByOf(made.createdAt, 'run'),
    half: { assetId, changeAmount: String(change.amount), changeBatchDigest: change.batchDigest },
    made: {
      kind: 'transfer',
      asset: tidied.asset,
      facts: { payee: tidied.paidTo, token: tidied.token, amount: tidied.amount },
      seed,
      opensAt: String(window.opensAt),
      closesAt: String(window.closesAt),
      required
    }
  };
  const order: RaiseRunOrder = {
    circuit: 'propose',
    run: { root, payees: '1', opensAt: String(window.opensAt), closesAt: String(window.closesAt), vault, required },
    half: {
      assetId,
      assetBlinding,
      proposalSalt: salt,
      changeAmount: opened.half!.changeAmount,
      changeBatchDigest: change.batchDigest
    },
    proposal: chainId
  };
  return { chainId, digest, salt, change, opened, order };
}

/** A one-off's proposal, sealed under the company's key in force and signed by this seat, naming its record. */
const oneOffProposalSigned = (
  doors: OneOffRaiseDoors,
  key: KeysHeld,
  of: { readonly id: string; readonly oneOffId: string; readonly vault: Hex; readonly createdAt: string },
  call: Pick<Awaited<ReturnType<typeof oneOffCallMade>>, 'chainId' | 'digest' | 'change'>
) => {
  const sealing = sealingWith(key, doors.filing.keyEpoch);
  return signProposalFiling(
    doors.accountId,
    {
      id: of.id,
      digest: call.digest,
      chainId: call.chainId,
      keyEpoch: sealing.epoch,
      createdAt: of.createdAt,
      sealed: sealTransferProposal({
        accountId: doors.accountId,
        viewingKey: sealing.key,
        vault: of.vault,
        summary: SUMMARY,
        oneOff: { id: of.oneOffId, version: 1 },
        change: call.change,
        proposedBy: doors.filing.seat
      })
    },
    doors.material.signingSecret as Hex
  );
};

/** Which proposal a payment was raised as, as this browser keeps it. */
const raisedAs = (
  p: { readonly id: string; readonly chainId: string; readonly createdAt: string },
  closesAt: bigint
) => ({
  id: p.id,
  chainId: p.chainId.toLowerCase(),
  createdAt: p.createdAt,
  closesAt: closesAt.toString()
});

/**
 * What the raise returns when this seat already wrote the same payment down. If the chain holds it, nothing is sent; if
 * not, the same raise is sent again, and the account takes it only once.
 */
async function carriedOnWith(
  doors: OneOffRaiseDoors,
  key: KeysHeld,
  registry: AssetRegistry,
  under: OneOffUnderWay,
  { kept, over }: Pick<OneOffFound, 'kept' | 'over'>
): Promise<RoundOnThePage> {
  const { proposal, oneOff: o } = under;
  /* One raised elsewhere, or let go here, is kept again before its raise can go out again. */
  if (!kept) await keptAsRaised(doors, o, raisedAs(proposal, o.run.closesAt), over);
  if (under.on === 'not-yet') {
    const checked = await checkedBeforeAnythingIsFiled(
      doors,
      { ...o, ...o.run, viewingKey: key },
      registry,
      o.vault,
      (chainId, required) => ({ ...o, proposal: { ...o.proposal, chainId }, run: { ...o.run, required } })
    );
    const call = await oneOffCallMade(doors, {
      key,
      vault: o.vault,
      seed: o.seed,
      createdAt: proposal.createdAt,
      checked
    });
    if (call.chainId !== proposal.chainId.toLowerCase())
      throw new LegNotRaisedHere(
        `You wrote this payment down as ${proposal.id}, and the approvals it needs have changed since, so it is not sent. ` +
          'Withdraw that proposal, then press Pay again'
      );
    await builtAndHandedOver(doors, { opened: call.opened, order: call.order, before: RECORDED_ALREADY });
  }
  const round = { id: proposal.id, chainId: proposal.chainId, status: 'open', carriedOn: true as const };
  return enteredAndAnchored(doors, round, [proposalEntry(doors.accountId, proposal)]);
}

/** Raises a one-off payment from this device and answers where it stands, carrying on the same payment this seat already
 * wrote down; refused before anything is filed or sent when it fails `checkedBeforeAnythingIsFiled`. */
export async function raiseOneOffHere(
  doors: OneOffRaiseDoors,
  input: OneOffAsked & { readonly viewingKey: KeysHeld }
): Promise<RoundOnThePage> {
  const { records, accountId, service } = doors;
  const file = service.file?.bind(service);
  if (file === undefined)
    throw new LegNotRaisedHere('This page cannot write proposals down. Reload the page to get the current version');
  const registry = doors.assets ?? records.oneOffs.registry ?? records.registry ?? theAssets;
  const key = input.viewingKey;
  const vault = String(input.vault).toLowerCase() as Hex;
  const seed = newOneOffSeed();
  const proposalId = doors.filing.newId();
  const draft = (chainId: Hex, required: bigint) => ({
    vault,
    asset: input.asset,
    amount: input.amount,
    form: input.form,
    payee: input.payee,
    reason: input.reason,
    proposal: { id: proposalId, chainId },
    run: { opensAt: input.opensAt, closesAt: input.closesAt, required },
    seed
  });
  const asked = tidiedOrRefused(draft('00'.repeat(32) as Hex, 0n), registry);
  const found = await oneOffUnderWay(doors, key, asked);
  if (found.under !== null) return carriedOnWith(doors, key, registry, found.under, found);
  const checked = await checkedBeforeAnythingIsFiled(doors, input, registry, vault, draft);
  const createdAt = checked.now.toISOString();
  const oneOffId = newOneOffId();
  const call = await oneOffCallMade(doors, { key, vault, seed, createdAt, checked });
  const proposal = oneOffProposalSigned(doors, key, { id: proposalId, oneOffId, vault, createdAt }, call);
  const { account, tx } = await builtOnTheChainNow(doors, call.opened, call.order);
  /* Kept on this device before anything is filed: its record may be withheld from a later press, and its raise land first. */
  const mark = raisedAs(proposal, checked.window.closesAt);
  let claim = await keptAsRaised(doors, asked, { ...mark, notLeft: true }, found.over);
  const letGo = () => Promise.allSettled([doors.raised.forget(slotOfAPayment(asked), claim)]);
  doors.progress?.('writing-down');
  try {
    await fileOneOffHere(
      {
        accountId,
        directory: records.directory,
        records: { at: records.oneOffs.at, ...doors.oneOffFiling },
        keys: key,
        signingSecret: doors.material.signingSecret as Hex,
        entered: doors.recorded.entered,
        keyEpoch: doors.filing.keyEpoch,
        registry
      },
      { id: oneOffId, given: draft(call.chainId, BigInt(checked.required)) }
    );
  } catch (e) {
    /* Its raise was never handed over, so it can never stand. */
    await letGo();
    throw e;
  }
  doors.progress?.('sending');
  try {
    await handedOver(doors.handOver, {
      tx,
      call: { kind: 'account-call', contract: account, circuit: call.order.circuit },
      shown: shownOnTheChain(records, call.chainId, call.order.circuit),
      before: async () => {
        await filedWithItsEntries(doors.recorded.entered, [proposalEntry(accountId, proposal)], (entries) =>
          file(accountId, { proposal, salt: call.salt, vault, entries })
        );
        /* Before any payer is asked: a press that finds the mark after this never makes a second proposal. */
        claim = await mayHaveLeft(doors, asked, mark, claim);
      }
    });
  } catch (e) {
    if (saysNothingWasSent(e)) await letGo();
    throw e;
  }
  return enteredAndAnchored(doors, { id: proposal.id, chainId: call.chainId, status: 'open' }, []);
}

/**
 * What a vault needs to pay an approved one-off, made again here from its record. Given only when the record and its
 * proposal name each other, and the tree made here gives exactly that proposal.
 */
export async function oneOffToPayHere(
  records: Pick<CompanyRecordsHere, 'directory' | 'oneOffs' | 'proposals' | 'vendors'>,
  accountId: string,
  viewingKey: KeysHeld,
  proposalId: string,
  deps: Pick<RunIdentityFunctions, 'runPayload' | 'proposalIdOf' | 'retrySaltOf'> & {
    readonly paidAmong: (leaves: readonly Hex[]) => Promise<PaymentsAmong | null>;
  }
): Promise<{ readonly order: PrivatePaymentOrderOnTheWire; readonly proposalId: string }> {
  let found: OneOffBelieved | null;
  try {
    found = await oneOffRaisedByHere(records, accountId, viewingKey, proposalId);
    if (found !== null) await refuseAOneOffToAnotherVendorHere(records, found.oneOff);
  } catch (e) {
    if (e instanceof OneOffRefused) throw new LegNotRaisedHere(e.message);
    throw e;
  }
  if (found === null)
    throw new LegNotRaisedHere(
      "The company's records hold no one-off payment raised by that proposal, so there is nothing to pay"
    );
  const { oneOff: o, secrets, tree } = found;
  const salt = oneOffSaltOf(secrets, deps.retrySaltOf);
  const facts = { payee: o.paidTo, token: o.token, amount: o.amount };
  const leaves = [...tree.tree.leaves];
  const paid = await deps.paidAmong(leaves);
  const assembled = assemblePrivatePayments({
    order: {
      asset: assetIdHex(o.asset).toLowerCase(),
      form: o.paidTo.kind,
      vault: o.vault,
      proposal: o.proposal.chainId,
      salt,
      root: tree.tree.root,
      payees: 1n,
      opensAt: o.run.opensAt,
      closesAt: o.run.closesAt
    },
    leaves,
    window: { from: o.run.opensAt, until: o.run.closesAt },
    idFrom: (made, w) =>
      toHex(
        deps.proposalIdOf(
          deps.runPayload(fromHex(rootOfPayments(made, [facts], o.asset)), 1n, w.from, w.until, o.run.required),
          fromHex(o.vault),
          fromHex(salt)
        )
      ),
    built: tree,
    facts: [facts],
    paid: paid?.known === true ? new Set(paid.paid) : null
  });
  if ('refusal' in assembled) throw new LegNotRaisedHere(assembled.refusal);
  return {
    order: o.run.required === 0n ? assembled.order : { ...assembled.order, required: o.run.required.toString() },
    proposalId: o.proposal.id
  };
}
