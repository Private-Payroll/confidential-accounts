import { NETWORK } from 'midnight-identity/network';
import { type CompanyLabel, readAccountAddress } from 'midnight-identity/profile/company-label';
import { type AssetRegistry, assets } from 'vaults-core/core/assets.js';
import type { CompanyKeys } from 'vaults-core/core/company-key.js';
import { reviveBigints } from 'vaults-core/core/crypto.js';
import { type AddSignerByAddress, addSignerByAddressIn } from 'vaults-core/core/proposal-filing.js';
import { type RefusedEntry, ROSTER_ID } from 'vaults-core/core/roster-record.js';
import type { Account, SealedAccount, SealedProposal, SealedRun } from 'vaults-core/core/types.js';
import type { NetworkName } from 'vaults-core/midnight/network.js';
import { type TokenAmount } from 'vaults-ui';
import { canOpenCompanies, openKeysWithWallet } from 'vaults-web-shared/keyring.js';
import { type PeopleReader, readPeopleHere } from 'vaults-web-shared/people-read-here.js';
import {
  type Asked,
  ASKS_UNREAD,
  type AsksReads,
  NOT_READ,
  proposalAsksHere
} from 'vaults-web-shared/proposal-asks-here.js';
import {
  KIND_FIELD,
  NEVER_WITHDRAWN,
  RUN_FORM,
  RUN_LIST,
  WALLET_KIND
} from 'vaults-web-shared/proposal-in-the-wallet.js';
import type { DirectoryRead } from 'vaults-web-shared/vault-page-doors.js';
import { readVendorsHere } from 'vaults-web-shared/vendors-read-here.js';

import { FAULT, Fault } from '../faults.js';
import {
  chainReadIn,
  oneOffHereFor,
  oneOffsPaidFromTheChain,
  proposalsHere,
  runRowsOf,
  type RunsHere,
  runsHere,
  runsPaidFromTheChain,
  seatsTakenOnChain
} from './company-proposals.js';
import { chainOfTheCompany } from './company-vaults-read.js';
import {
  companyKeysQuietlyFor,
  directoryHereFor,
  newerKeysToOpen,
  openedQuietly,
  type PageView,
  sealedAccountOf,
  sealedIn
} from './filing-judge.js';
import { keyringFor, keysOnTheWayIn } from './keyring-person.js';
import { PROPOSAL_STANDING } from './proposal-standing-on-chain.js';
import { alone, OPENED, READ, type Read } from './reads.js';
import {
  amountOf,
  type InvitationRow,
  invitationRows,
  type InviteRow,
  markOf,
  paidTo,
  personRow,
  proposalRow,
  type VendorRow,
  vendorRow
} from './records-as-rows.js';
import { ACT_REFUSAL, ACTED, type ActRefusal, refusalOf } from './refusals.js';
import { ACCOUNT_ORIGIN } from './session.js';
import {
  approvalsForSigners,
  type SignerInvited,
  type SignersApprovals,
  signersInvitedIn,
  type SignerStanding,
  signerStandings
} from './signers.js';
import { theVaultBuilder } from './vault-builder.js';
import { LIST, PROVEN } from './view-asks.js';

export { OPENED, READ, type Read };
export {
  type InvitationRow,
  invitationRows,
  INVITED,
  legOfRetry,
  paidTo,
  personRow,
  proposalRow,
  retiredBy,
  runRow,
  type VendorRow,
  visibilityKnown
} from './records-as-rows.js';

/* A company's records, opened on this device with the person's saved keys: no key goes to the service, each read stands
 * on its own, and what this device does not believe is left out and counted, never shown as read. */

import {
  PAID,
  PAID_STATE,
  type PersonRow,
  type ProposalRow,
  type RunLeg,
  type RunRow,
  SERVICE,
  type SignerRow,
  STANDING,
  type VaultRow
} from './company-rows.js';

/** A person this device read and would not show as payable: their row and why. */
interface PersonNotPayable {
  person: PersonRow;
  why: string;
}

/** What this device's belief check left out of `people`, and why. `rows` are everyone it believes, so one record it does
 * not believe never takes the rest off the page. */
export interface PeopleBelief {
  rows: readonly PersonRow[];
  notBelieved: readonly string[];
  notPayable: readonly PersonNotPayable[];
  refused: readonly { id: string; why: string }[];
}

/** The company's vendors as this device reads them, with those left out and why. `rows` are every vendor it believes,
 * the active ones it will not pay among them, marked. */
export interface VendorsRead {
  vendors: readonly VendorRow[];
  notBelieved: readonly string[];
  notPayable: readonly { vendor: VendorRow; why: string }[];
  rows: readonly VendorRow[];
}

/* Which presses a proposal or a leg is offered, from what the records and the chain show of it. The wallet decides again,
 * with its words, before it signs anything. */
/** The wallet's name for a row's kind, read off the wallet's one list of kinds; none for a kind the wallet does not act on. */
export const walletKindOf = (row: ProposalRow): string | undefined => WALLET_KIND[row.kind];

/** A waiting proposal of a kind the wallet knows, carrying the fields its kind takes; and a one-off payment held approved
 * while the chain shows it not paid, since paying does not close it. Never one shown paid, or not read. */
export const canApprove = (row: ProposalRow): boolean =>
  (row.status === 'open' ||
    (row.status === PROPOSAL_STANDING.approved && row.kind === 'transfer' && row.paidOnChain === false)) &&
  walletKindOf(row) !== undefined &&
  (row.kind === 'pay-key' || Object.keys(row.asks ?? {}).some((k) => k !== KIND_FIELD));

/** Whether Withdraw is offered: a company change or a one-off payment only to the seat whose signed filing raised it, a
 * payroll run to any seated signer, as the account lets any signer withdraw one before its payment window opens. */
export function canWithdraw(row: ProposalRow): boolean {
  if (NEVER_WITHDRAWN.has(row.kind) || WALLET_KIND[row.kind] === undefined) return false;
  if (row.kind === 'payroll') return row.status === 'open' || row.status === 'approved';
  if (row.status !== 'open') return false;
  return row.raisedByYou === true && (row.raiserNotBelieved ?? null) === null;
}

/** Whether Retry is offered on a leg: the chain shows people not paid, the page can name them, and the leg can no longer
 * pay them, its window closed by this device's clock or its proposal stopped. Never on a leg not read. */
export function canRetry(
  leg: Pick<RunLeg, 'proposal' | 'form' | 'paidOnChain' | 'unpaid' | 'amounts' | 'leaves' | 'closesAt'>,
  proposals: Read<readonly ProposalRow[]>,
  nowMs: number
): boolean {
  if (leg.proposal === null || leg.form === null || leg.paidOnChain === undefined || leg.paidOnChain === PAID_STATE.all)
    return false;
  if (
    leg.unpaid === undefined ||
    leg.unpaid.length === 0 ||
    leg.amounts === undefined ||
    leg.amounts.length !== leg.leaves?.length ||
    leg.closesAt === undefined
  )
    return false;
  const row = proposals.of === READ.read ? proposals.value.find((p) => p.id === leg.proposal) : undefined;
  return (
    row !== undefined &&
    (row.status === 'cancelled' ||
      row.status === 'blocked' ||
      row.status === 'expired' ||
      row.status === 'closed' ||
      BigInt(nowMs) >= leg.closesAt * 1000n)
  );
}

/** A vendor a one-off payment can be made to from the vendor list: active, with an address in their entry, and nothing this device holds against paying them. */
export interface PayableVendor {
  id: string;
  name: string;
  address: string;
}

/** The vendors the payee select offers: those a signer could pay now, so choosing one never ends in a refusal the list
 * already knew the reason of. */
export function payableVendors(vendors: readonly VendorRow[]): readonly PayableVendor[] {
  return vendors.flatMap((v) =>
    v.standing === STANDING.active && v.notPayable === null && v.address !== null
      ? [{ id: v.id, name: v.name, address: v.address }]
      : []
  );
}

/** A single payment as the public-facts block reads a leg. Null when the address is not one the page can place as private
 * or public, so no screen says what such a payment makes public. */
export function oneOffLegOf(
  one: { vault: string; token: string; units: bigint; address: string; name: string },
  registry: AssetRegistry = assets
): RunLeg | null {
  const paid = paidTo(one.address);
  if (paid === PAID.notKnown) return null;
  return {
    code: one.token,
    asset: one.token,
    symbol: registry.find(one.token)?.symbol ?? null,
    paid,
    vault: one.vault,
    payees: 1,
    proposal: null,
    form: paid === PAID.privately ? RUN_FORM.shielded : RUN_FORM.unshielded,
    list: RUN_LIST.vendors,
    people: 1,
    total: one.units,
    pays: [{ name: one.name, address: one.address, amount: amountOf(one.units, one.token, paid, registry) }]
  };
}

/** A one-off payment waiting on a signer as a vault's page lists it: what it pays, to whom and why, with the approvals it has and needs, and the proposal row to approve or pay. */
export interface OneOffRow {
  id: string;
  amount: TokenAmount | null;
  /** The name it is shown under: the name it was raised with, else the address. */
  payee: string;
  /** The payment as the public-facts block reads it, `null` when the address is not one the page can place as private or public. */
  leg: RunLeg | null;
  reason: string;
  approvals: number;
  needed: number | null;
  proposal: ProposalRow;
}

/** The one-off payments of one vault waiting on a signer and carrying what they pay. A payee shows by the name it was
 * raised with, else by its address; the amount is null for a currency this app does not know. */
export function openOneOffsOf(
  proposals: readonly ProposalRow[],
  vault: string,
  registry: AssetRegistry = assets
): readonly OneOffRow[] {
  return proposals.flatMap((p) => {
    if (p.kind !== 'transfer' || !canApprove(p) || p.asks === undefined) return [];
    const { vault: from, token, amount, payee, payeeName, reason } = p.asks;
    if (typeof from !== 'string' || from.toLowerCase() !== vault.toLowerCase() || typeof payee !== 'string') return [];
    const units =
      typeof amount === 'bigint'
        ? amount
        : typeof amount === 'string' && /^[0-9]+$/u.test(amount)
          ? BigInt(amount)
          : null;
    return [
      {
        id: p.id,
        amount:
          units === null || typeof token !== 'string' ? null : amountOf(units, token, markOf(paidTo(payee)), registry),
        leg:
          units === null || typeof token !== 'string'
            ? null
            : oneOffLegOf(
                { vault: from, token, units, address: payee, name: typeof payeeName === 'string' ? payeeName : '' },
                registry
              ),
        payee: typeof payeeName === 'string' && payeeName !== '' ? payeeName : payee,
        reason: typeof reason === 'string' ? reason : '',
        approvals: p.approvals,
        needed: p.needed,
        proposal: p
      }
    ];
  });
}

/** Whether Pay is offered on a leg, or a retry made into one: only when the chain shows its proposal approved and the leg
 * not paid in full, both of them read. The wallet decides again, on the window and the chain, before it pays. */
export function canPay(
  leg: Pick<RunLeg, 'proposal' | 'form' | 'paidOnChain'>,
  proposals: Read<readonly ProposalRow[]>
): boolean {
  if (leg.proposal === null || leg.form === null || leg.paidOnChain === undefined || leg.paidOnChain === PAID_STATE.all)
    return false;
  return proposals.of === READ.read && proposals.value.some((p) => p.id === leg.proposal && p.status === 'approved');
}

/** A company's records, opened. */
export interface CompanyRecords {
  of: typeof OPENED.open;
  id: string;
  name: string;
  /** The epochs of the company's key this seat holds a copy of that the wallet has not released on this visit, so what is sealed under them shows as not opened yet; absent or empty when none. */
  notOpened?: readonly number[];
  signers: readonly SignerRow[];
  /** How many signers must approve, as the person's own wallet reads it off the chain; not readable when the wallet cannot say. */
  approvalsNeeded: Read<number>;
  proposals: Read<readonly ProposalRow[]>;
  runs: Read<readonly RunRow[]>;
  people: Read<readonly PersonRow[]>;
  vaults: Read<readonly VaultRow[]>;
  invitations: Read<readonly InvitationRow[]>;
  /** What the belief check left out of `people`; each id once, in `refused` or in `notBelieved` (set by `readCompany`). */
  peopleBelief?: Read<PeopleBelief>;
  /** The vendors; unreadable while any vendor is not believed or not payable, as `people` is (set by `readCompany`). */
  vendors?: Read<VendorsRead>;
  /** The vendors with those left out of `vendors` named, each with why (set by `readCompany`). */
  vendorsBelief?: Read<VendorsRead>;
  /** Each signer as accepted or seated, which is you, and whether the directory holds their entry (set by `readCompany`). */
  signerStandings?: Read<readonly SignerStanding[]>;
  /** The approvals a change of signers needs, and what sets them (set by `readCompany`). */
  approvalsForSigners?: Read<SignersApprovals>;

  /** The believed proposals that invite a signer by address and still wait, each as the chain holds it; one whose seat the
   * roster holds active is left out. Unreadable when the proposals are, or when none could be opened. */
  signersInvited?: Read<readonly SignerInvited[]>;
}

export type Company =
  | CompanyRecords
  | { of: typeof OPENED.locked | typeof OPENED.noKeysHere }
  | { of: typeof OPENED.refused; why: ActRefusal };

const isListOf = <T extends object>(v: unknown): v is T[] =>
  Array.isArray(v) && v.every((row) => typeof row === 'object' && row !== null);

/** A list the service served, its rows still to be opened and judged one by one. @throws when it is no list of rows */
export const rowsOf = <T extends object>(served: unknown): T[] => {
  if (!isListOf<T>(served)) throw new Fault(FAULT.serviceAnsweredNoList);
  return served;
};

/** One of the company's lists as its view read it, with its whole numbers read back as whole numbers (`reviveBigints`). */
const listed = async (view: PageView, kind: Parameters<PageView['list']>[0]): Promise<unknown> =>
  reviveBigints(await view.list(kind));

const pagesOpen: string[] = [];

/** A company's pages say they are on screen, and the closer handed back says they have gone: "Open with your account"
 * names the company whose pages are open, and none once they are all left. */
export function companyPagesOpen(companyId: string): () => void {
  pagesOpen.push(companyId);
  return () => {
    const at = pagesOpen.lastIndexOf(companyId);
    if (at >= 0) pagesOpen.splice(at, 1);
  };
}

/** What reading a company proves of its records, named before the first read so one read of what its anchor holds proves
 * all of it: the read grants, the roster, and every person, vendor and proposal. */
const READ_BY_EVERY_PAGE = {
  records: [{ store: PROVEN.company, kind: PROVEN.roster, id: ROSTER_ID }],
  kinds: [
    { store: PROVEN.company, kind: PROVEN.grants },
    { store: PROVEN.company, kind: PROVEN.person },
    { store: PROVEN.company, kind: PROVEN.vendor },
    { store: SERVICE.runKind, kind: SERVICE.runKind },
    { store: SERVICE.proposalKind, kind: SERVICE.proposalKind }
  ]
} as const;

/** The part only an opening of the company carries. */
const OWN_SEAT = 'ownSeat';

/** Whether the read opened the company, rather than saying why it did not: only an opening carries this seat. */
const openedHere = (o: OpenedForTheRead | Company): o is OpenedForTheRead => OWN_SEAT in o;

/** What reading a company opens first, with the person's keys: its record, its roster as this device believes it, its keys and this seat. */
interface OpenedForTheRead {
  readonly sealed: SealedAccount;
  readonly account: Account & { readonly refused?: readonly RefusedEntry[]; readonly waited?: readonly string[] };
  readonly viewingKey: CompanyKeys & { readonly notOpened?: readonly number[] };
  readonly ownSeat: { readonly signerId: string; readonly signingPublicKey: string };
}

/** The records of the company `view` reads, opened with what the person's wallet read from their saved keys, each read on
 * its own. Reading signs, files and anchors nothing. */
export async function readCompany(personId: string, view: PageView): Promise<Company> {
  view.declare(READ_BY_EVERY_PAGE);
  const opened = await openedForTheRead(personId, view);
  return openedHere(opened) ? companyReadFrom(view, opened) : opened;
}

/** The company opened for the read through `view`, or why it did not open. */
async function openedForTheRead(personId: string, view: PageView): Promise<OpenedForTheRead | Company> {
  const companyId = view.company;
  try {
    if (!(await keyringFor(personId))) return { of: OPENED.refused, why: ACT_REFUSAL.notSignedIn };
    const sealed = sealedAccountOf(reviveBigints(await sealedIn(view)));
    /* Keys saved in another tab since are read first, so a person who opened them there is not asked again here. */
    const keys = await keysOnTheWayIn(companyId);
    if (keys === null) return { of: canOpenCompanies(companyId) ? OPENED.noKeysHere : OPENED.locked };
    const account = await openedQuietly(view, sealed);
    /* The seat is saved here and nobody has given it the company's key, or not yet: never a company not set up here. */
    if (account === null) return { of: OPENED.refused, why: ACT_REFUSAL.recordsNotReadYet };
    const viewingKey = await companyKeysQuietlyFor(view, sealed, { signingPublicKey: keys.signingPublicKey });
    return {
      sealed,
      account,
      viewingKey,
      ownSeat: { signerId: keys.signerId, signingPublicKey: keys.signingPublicKey }
    };
  } catch (e) {
    return { of: OPENED.refused, why: refusalOf(e) };
  }
}

/** How the people and vendors are read for the company opened; `found` is given the seats its directory holds an entry
 * for, as that read found them. Null for a company with no account on the chain. */
function peopleReaderOf(
  view: PageView,
  { sealed, account, viewingKey }: OpenedForTheRead,
  found: { entries: ReadonlySet<string> | null }
): PeopleReader | null {
  const companyId = view.company;
  const label = sealed.companyLabel ?? null;
  const address = readAccountAddress(sealed.contractAddress);
  if (label === null || address === null) return null;
  const directory = directoryHereFor(view, label as CompanyLabel, address, viewingKey, async () => account);
  return {
    company: { id: companyId, label: label as CompanyLabel, viewingKey },
    view,
    directory: async (asked) => {
      const here = await directory(asked);
      const seats = (here as { dir?: { seats?: unknown } } | null)?.dir?.seats;
      if (found.entries === null && Array.isArray(seats)) {
        found.entries = new Set(
          seats.flatMap((x) => {
            const { seat }: { readonly seat?: unknown } = typeof x === 'object' && x !== null ? x : {};
            return typeof seat === 'string' ? [seat.toLowerCase()] : [];
          })
        );
      }
      return here;
    },
    network: NETWORK as NetworkName,
    claimRefusal: async (claim, f) => {
      const { addressClaimRefusal } = await theVaultBuilder();
      /* A builder that cannot check a claim fails the read: nobody added by an unshielded address is read unchecked. */
      if (addressClaimRefusal === undefined) throw new Fault(FAULT.noClaimCheckInTheBuilder);
      return addressClaimRefusal(claim, f);
    }
  };
}

/** What the proposals read is given beside the company opened: the runs opened, where the chain is read, the company's directory, the asks' reads and this seat's key. */
interface ProposalsReadWith {
  readonly opened: Promise<Read<RunsHere>>;
  readonly paidAt: ReturnType<typeof chainReadIn>;
  readonly directory: DirectoryRead | null;
  readonly reads: AsksReads;
  readonly ownKey: string;
}

/** The company's proposals as their rows, with each believed proposal's filing for the signers it invites. */
async function proposalsReadOf(
  view: PageView,
  { sealed, account, viewingKey }: OpenedForTheRead,
  { opened, paidAt, directory, reads, ownKey }: ProposalsReadWith
) {
  const read = await opened;
  const served = rowsOf<SealedProposal>(await listed(view, LIST.proposals));
  const here = await proposalsHere(paidAt, sealed, served, directory, viewingKey);
  const runsRead = read.of === READ.read ? read.value.opened : [];
  const oneOffLeaves = new Map<string, string>();
  const believedRows = await Promise.all(
    here.believed.map(async (p): Promise<ProposalRow> => {
      const row: ProposalRow = {
        ...proposalRow(p.opened, p.standing, account.signers, runsRead, assets, account.refused ?? []),
        raisedByYou: p.standing.filer !== null && p.standing.filer === ownKey
      };
      const approvedOneOff = p.standing.status === PROPOSAL_STANDING.approved && row.kind === 'transfer';
      if (p.standing.status !== PROPOSAL_STANDING.open && !approvedOneOff) return row;
      const got = await proposalAsksHere(p, viewingKey, runsRead, reads).catch((): Asked => NOT_READ);
      if (got === null) return row;
      if (got.unread !== null) return { ...row, asksUnread: got.unread };
      if (approvedOneOff && got.leaf !== undefined) oneOffLeaves.set(row.id, got.leaf);
      /* The chain has never held it, so there is nothing on the chain to approve yet. */
      return p.standing.raised ? { ...row, asks: got.asks } : { ...row, asksUnread: ASKS_UNREAD.notRaised };
    })
  );
  return {
    rows: [...(await oneOffsPaidFromTheChain(paidAt, sealed, believedRows, oneOffLeaves)), ...here.unreadable],
    served: here.believed
  };
}

/** The people and vendors as the screens show them, from what their reads found. */
function peopleAndVendorsShown(
  peopleHere: Read<Awaited<ReturnType<typeof readPeopleHere>>>,
  vendorsHere: Read<Awaited<ReturnType<typeof readVendorsHere>>>
) {
  const peopleLeftOut =
    peopleHere.of === READ.read &&
    (peopleHere.value.notBelieved.length > 0 ||
      (peopleHere.value.refused ?? []).length > 0 ||
      peopleHere.value.notPayable.some((n) => n.here.person.status === SERVICE.active));
  /* An active person the check will not pay is a row too, marked with why: a pending or former person it lists without that mark is shown as they are. */
  const whyNotPaid = new Map(
    peopleHere.of === READ.read
      ? peopleHere.value.notPayable
          .filter((n) => n.here.person.status === SERVICE.active)
          .map((n) => [n.here.person.id, n.why] as const)
      : []
  );
  const shownPeople: readonly PersonRow[] =
    peopleHere.of !== READ.read
      ? []
      : [
          ...peopleHere.value.people.map((here) => ({ ...here.person, handedOver: here.handedOver })),
          ...peopleHere.value.notPayable.map((n) => ({ ...n.here.person, handedOver: n.here.handedOver }))
        ]
          .sort((a, b) => a.name.localeCompare(b.name))
          .map((p) => ({ ...personRow(p), notPayable: whyNotPaid.get(p.id) ?? null }));
  const people: Read<readonly PersonRow[]> =
    peopleHere.of !== READ.read || peopleLeftOut ? { of: READ.unreadable } : { of: READ.read, value: shownPeople };
  const peopleBelief: Read<PeopleBelief> =
    peopleHere.of !== READ.read
      ? peopleHere
      : {
          of: READ.read,
          value: {
            rows: shownPeople,
            notBelieved: peopleHere.value.notBelieved.filter(
              (id) => !(peopleHere.value.refused ?? []).some((r) => r.id === id)
            ),
            notPayable: peopleHere.value.notPayable
              .filter((n) => n.here.person.status === SERVICE.active)
              .map((n) => ({ person: personRow({ ...n.here.person, handedOver: n.here.handedOver }), why: n.why })),
            refused: peopleHere.value.refused ?? []
          }
        };
  /* Only an active vendor the check will not pay is marked and named, as an active person is: a vendor not yet admitted, or who has left, is listed as they are, with the admit control (the wallet checks their address when they are admitted). */
  const activeNotPayable =
    vendorsHere.of === READ.read
      ? vendorsHere.value.notPayable.filter((n) => n.here.vendor.status === SERVICE.active)
      : [];
  const vendorsBelief: Read<VendorsRead> =
    vendorsHere.of !== READ.read
      ? vendorsHere
      : {
          of: READ.read,
          value: {
            vendors: vendorsHere.value.vendors.map((h) => vendorRow(h)),
            notBelieved: vendorsHere.value.notBelieved,
            notPayable: activeNotPayable.map((n) => ({ vendor: vendorRow(n.here, n.why), why: n.why })),
            rows: [
              ...vendorsHere.value.vendors.map((h) => vendorRow(h)),
              ...vendorsHere.value.notPayable.map((n) =>
                vendorRow(n.here, n.here.vendor.status === SERVICE.active ? n.why : null)
              )
            ].sort((a, b) => a.name.localeCompare(b.name))
          }
        };
  const vendors: Read<VendorsRead> =
    vendorsBelief.of === READ.read &&
    (vendorsBelief.value.notBelieved.length > 0 || vendorsBelief.value.notPayable.length > 0)
      ? { of: READ.unreadable }
      : vendorsBelief;
  return { people, peopleBelief, vendors, vendorsBelief };
}

/** The company read through `view` once it opened (`openedForTheRead`): its runs, proposals, people, vendors, vaults, invitations and signers. */
async function companyReadFrom(view: PageView, o: OpenedForTheRead): Promise<Company> {
  const companyId = view.company;
  const { sealed, account, viewingKey, ownSeat } = o;
  const signers: SignerRow[] = account.signers.map((s) => ({ id: s.id, name: s.name }));
  const paidAt = chainReadIn(view);
  /* The seats the company's directory holds an entry for, as the people read's own directory read found them: no read more. */
  const found: { entries: ReadonlySet<string> | null } = { entries: null };
  const reader = peopleReaderOf(view, o, found);
  const directory = reader?.directory ?? null;
  const opened = alone(async () =>
    runsHere(companyId, rowsOf<SealedRun>(await listed(view, LIST.runs)), directory, viewingKey)
  );
  /* Each run is made into its row inside the read, so a run that cannot be made fails the runs alone. */
  const runs = opened.then((read) =>
    read.of === READ.read ? alone(async () => runsPaidFromTheChain(paidAt, sealed, runRowsOf(read.value))) : read
  );
  const peopleRead: Promise<Read<Awaited<ReturnType<typeof readPeopleHere>>>> =
    reader === null ? Promise.resolve({ of: READ.unreadable }) : alone(async () => readPeopleHere(reader));
  /* Each invitation is opened once, whether for what its row asks the wallet to check or for the signers it invites. */
  const byAddressOpened = new Map<string, AddSignerByAddress | null>();
  const byAddress = (rec: SealedProposal): AddSignerByAddress | null => {
    if (!byAddressOpened.has(rec.id)) byAddressOpened.set(rec.id, addSignerByAddressIn(rec, companyId, viewingKey));
    return byAddressOpened.get(rec.id)!;
  };
  const reads: AsksReads = {
    byAddress,
    oneOff: (id) => oneOffHereFor(view, sealed, account, viewingKey, reader?.directory ?? null, id)
  };
  const ownKey = ownSeat.signingPublicKey.toLowerCase();
  const [rows, proposalsRead, peopleHere, chain, invitations, vendorsHere] = await Promise.all([
    runs,
    alone(() => proposalsReadOf(view, o, { opened, paidAt, directory, reads, ownKey })),
    peopleRead,
    chainOfTheCompany(view, sealed),
    alone(async () => invitationRows(rowsOf<InviteRow>(await listed(view, LIST.invites)), Date.now())),
    reader === null
      ? Promise.resolve({ of: READ.unreadable } as const)
      : alone(async () => readVendorsHere(reader, undefined, { handedOver: true }))
  ]);
  const proposals: Read<readonly ProposalRow[]> =
    proposalsRead.of === READ.read ? { of: READ.read, value: proposalsRead.value.rows } : proposalsRead;
  const { people, peopleBelief, vendors, vendorsBelief } = peopleAndVendorsShown(peopleHere, vendorsHere);
  const taken =
    proposalsRead.of === READ.read
      ? await seatsTakenOnChain(view, sealed, proposalsRead.value.served)
      : ({ of: READ.read, value: {} } as const);
  const standings: Read<readonly SignerStanding[]> =
    chain.holders.of !== READ.read
      ? chain.holders
      : taken.of !== READ.read
        ? taken
        : {
            of: READ.read,
            value: signerStandings(account.signers, chain.holders.value.seats, {
              own: ownSeat,
              entries: found.entries,
              waited: account.waited ?? [],
              shown: Object.values(taken.value).flatMap((x) => (x === null ? [] : [x]))
            })
          };
  const forSigners: Read<SignersApprovals> =
    chain.holders.of === READ.read ? approvalsForSigners(chain.holders.value) : chain.holders;
  const signersInvited: Read<readonly SignerInvited[]> =
    proposalsRead.of !== READ.read
      ? proposalsRead
      : taken.of !== READ.read
        ? taken
        : await alone(async () =>
            signersInvitedIn(proposalsRead.value.served, byAddress, {
              taken: taken.value,
              waiting: account.signers.filter((s) => s.status === 'pending'),
              seated: account.signers.filter((s) => s.status === 'active')
            })
          );
  return {
    of: OPENED.open,
    id: companyId,
    name: account.name,
    notOpened: viewingKey.notOpened ?? [],
    signers,
    approvalsNeeded: chain.approvals,
    proposals,
    runs: rows,
    people,
    vaults: chain.vaults,
    invitations,
    peopleBelief,
    vendors,
    vendorsBelief,
    signerStandings: standings,
    approvalsForSigners: forSigners,
    signersInvited
  };
}

/** Has the person's account read the keys saved for them, on their approval, and give this page what is not secret, with
 * the key that reads the vault balances of `companyId` once its own read of the chain confirms that company. */
export async function openWithYourAccount(
  personId: string,
  companyId: string | null = pagesOpen.at(-1) ?? null
): Promise<{ of: typeof ACTED.done } | { of: typeof ACTED.refused; why: ActRefusal }> {
  if (ACCOUNT_ORIGIN === '') return { of: ACTED.refused, why: ACT_REFUSAL.notSetUp };
  try {
    if (!(await keyringFor(personId))) return { of: ACTED.refused, why: ACT_REFUSAL.notSignedIn };
    await openKeysWithWallet(ACCOUNT_ORIGIN, undefined, undefined, undefined, companyId ?? undefined, newerKeysToOpen);
    return { of: ACTED.done };
  } catch (e) {
    return { of: ACTED.refused, why: refusalOf(e) };
  }
}
