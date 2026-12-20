/** A one-off payment from a vault, raised on a signer's device as a run of one payee and offered to pay once approved;
 * the service is sent only sealed records, the signed proposal and the call, never what is paid or to whom. */
import {
  type AssetId,
  assetIdBytes,
  assetIdHex,
  type AssetRegistry,
  assets as theAssets
} from '../../../src/core/assets.js';
import type { KeysHeld } from '../../../src/core/company-key.js';
import { sealingWith } from '../../../src/core/company-key.js';
import { canonical, type Hex, signingPublicKeyOf } from '../../../src/core/crypto.js';
import { DEVICE_RAISE_VERSION } from '../../../src/core/device-raise.js';
import type { PaymentsAmong } from '../../../src/core/ledger.js';
import type { Privacy } from '../../../src/core/movement.js';
import {
  batchDigestOf,
  raiseByOf,
  sealTransferProposal,
  signProposalFiling
} from '../../../src/core/proposal-filing.js';
import { refuseARunNoVaultCanPay } from '../../../src/core/run-raising.js';
import { refuseWhatTheVaultCannotPay } from '../../../src/core/vault-holdings.js';
import { messageOf } from '../../../src/core/what-was-thrown.js';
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
} from '../../../src/midnight/one-off-record.js';
import { rootOfPayments } from '../../../src/midnight/payout-tree.js';
import {
  assemblePrivatePayments,
  type PrivatePaymentOrderOnTheWire
} from '../../../src/midnight/private-payment-wire.js';
import { companyRecordEntry, proposalEntry } from '../../../src/midnight/record-manifest.js';
import { oneOffSaltOf } from '../../../src/midnight/run-keys.js';
import { type SealedCompanyRecord, verifiedCompanyFiler } from '../../../src/midnight/sealed-record-wire.js';
import { VaultPoolVersionAlreadyFiled } from '../../../src/midnight/vault-pool.js';
import type { OpenedRound, RaiseRunOrder } from './governed-call-builder.js';
import { builtOnTheChainNow, type RoundOnThePage, theRoundAsked } from './governed-call-on-device.js';
import { FilingNotBelieved } from './http-sealed-pool-store.js';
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
import type { RaiseDoors } from './payroll-run-on-device.js';
import { refuseWhatThePolicyWouldNotCharge } from './raise-checks-here.js';
import { enteredAndAnchored } from './raise-written-here.js';
import type { RecordsEntered } from './record-entered-here.js';
import { approvalsItsBandNeeds } from './run-raised-here.js';
import { assetBlindingHere, type CompanyRecordsHere } from './run-rebuilt-here.js';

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

/** Files a one-off payment's record from this seat, sealed under the company's key in force, and enters it. Filed once:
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
  await doors.entered.enter([companyRecordEntry(rec)]);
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

const hex = (b: Uint8Array): Hex => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('') as Hex;
const bytes = (h: string): Uint8Array => Uint8Array.from(h.match(/../gu) ?? [], (x) => Number.parseInt(x, 16));

/** A summary every one-off's proposal carries alike: what it pays, to whom and why are in its record. */
const SUMMARY = 'One-off payment from a vault';

/** The checks a one-off passes before anything is filed or sent: its record, its vendor, its window, the policy and
 * what the vault can pay. @throws LegNotRaisedHere with the reason */
async function checkedBeforeAnythingIsFiled(
  doors: OneOffRaiseDoors,
  input: OneOffAsked & { readonly viewingKey: KeysHeld },
  registry: AssetRegistry,
  vault: Hex,
  draft: (chainId: Hex, required: bigint) => Parameters<typeof oneOffTidied>[0]
) {
  const { records } = doors;
  const key = input.viewingKey;
  let tidied: ReturnType<typeof oneOffTidied>;
  try {
    tidied = oneOffTidied(draft('00'.repeat(32) as Hex, 0n), registry);
  } catch (e) {
    if (e instanceof OneOffRefused) throw new LegNotRaisedHere(e.message);
    throw e;
  }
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
      hex(doors.runs.noVault()),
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

/** A one-off's proposal made here and signed by this seat, with what its `propose` call is built from. */
async function oneOffProposalMade(
  doors: OneOffRaiseDoors,
  made: {
    readonly key: KeysHeld;
    readonly vault: Hex;
    readonly proposalId: string;
    readonly seed: ReturnType<typeof newOneOffSeed>;
    readonly checked: Awaited<ReturnType<typeof checkedBeforeAnythingIsFiled>>;
  }
) {
  const { records, accountId } = doors;
  const { key, vault, proposalId, seed } = made;
  const { tidied, secrets, root, window, now, required } = made.checked;
  const salt = oneOffSaltOf(secrets, doors.runs.retrySaltOf);
  const digest = hex(doors.runs.runPayload(bytes(root), 1n, window.opensAt, window.closesAt, BigInt(required)));
  const chainId = hex(doors.runs.proposalIdOf(bytes(digest), bytes(vault), bytes(salt)));
  const sealing = sealingWith(key, doors.filing.keyEpoch);
  const oneOffId = newOneOffId();
  const change = { asset: tidied.asset, amount: tidied.amount, batchDigest: batchDigestOf([]), salt };
  const proposal = signProposalFiling(
    accountId,
    {
      id: proposalId,
      digest,
      chainId,
      keyEpoch: sealing.epoch,
      createdAt: now.toISOString(),
      sealed: sealTransferProposal({
        accountId,
        viewingKey: sealing.key,
        vault,
        summary: SUMMARY,
        oneOff: { id: oneOffId, version: 1 },
        change,
        proposedBy: doors.filing.seat
      })
    },
    doors.material.signingSecret as Hex
  );
  const assetBlinding = await assetBlindingHere(records, accountId, key);
  const named = { assetId: assetIdBytes(tidied.asset) };
  const assetId = hex(named.assetId);
  const opened: OpenedRound = {
    chainId,
    digest,
    vault,
    salt,
    summary: SUMMARY,
    raiseBy: raiseByOf(proposal.createdAt, 'run'),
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
  return { chainId, salt, oneOffId, proposal, opened, order };
}

/** Raises a one-off payment from this device and answers where it stands; refused before anything is filed or sent
 * when it fails `checkedBeforeAnythingIsFiled`. */
export async function raiseOneOffHere(
  doors: OneOffRaiseDoors,
  input: OneOffAsked & { readonly viewingKey: KeysHeld }
): Promise<RoundOnThePage> {
  const { records, accountId, service } = doors;
  if (!service.file)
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
  const checked = await checkedBeforeAnythingIsFiled(doors, input, registry, vault, draft);
  const { chainId, salt, oneOffId, proposal, opened, order } = await oneOffProposalMade(doors, {
    key,
    vault,
    proposalId,
    seed,
    checked
  });
  const { tx } = await builtOnTheChainNow(doors, opened, order);
  doors.progress?.('writing-down');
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
    { id: oneOffId, given: draft(chainId, BigInt(checked.required)) }
  );
  doors.progress?.('sending');
  const filed = [proposalEntry(accountId, proposal)];
  let round: RoundOnThePage;
  try {
    round = theRoundAsked(
      await service.file(accountId, { proposal, tx, version: DEVICE_RAISE_VERSION, salt, vault }),
      proposal.id,
      chainId
    );
  } catch (e) {
    /* Written down and not sent is still written down: its filer enters it, as a payroll raise does. */
    await doors.recorded.entered.enter(filed).catch(() => undefined);
    throw e;
  }
  return enteredAndAnchored(doors, round, filed);
}

/** What a vault is handed to pay an approved one-off, made again here from its record; offered only when the record
 * and its proposal name each other and the tree made here names exactly that proposal. */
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
      hex(
        deps.proposalIdOf(
          deps.runPayload(bytes(rootOfPayments(made, [facts], o.asset)), 1n, w.from, w.until, o.run.required),
          bytes(o.vault),
          bytes(salt)
        )
      ),
    built: tree,
    facts: [facts],
    paid: paid?.known === true ? new Set(paid.paid) : null
  });
  if ('refusal' in assembled) throw new LegNotRaisedHere(assembled.refusal.replace(/ Nothing was sent\.$/u, ''));
  return {
    order: o.run.required === 0n ? assembled.order : { ...assembled.order, required: o.run.required.toString() },
    proposalId: o.proposal.id
  };
}
