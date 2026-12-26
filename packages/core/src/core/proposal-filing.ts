/**
 * A proposal as a signer's device writes it down: sealed there under the company's key in force, beside only what the
 * chain shows, and signed by the seat that raised it. Pure: the page and the service both import it.
 */
import type { Vouched } from '../midnight/record-tree.js';
import type { ProposalOpened } from './add-signer-filing.js';
import { keyOf, type KeysHeld } from './company-key.js';
import {
  canonical,
  commit,
  type Hex,
  HEX64,
  parseCanonical,
  seal,
  type Sealed,
  sign,
  signingPublicKeyOf,
  unseal,
  verify
} from './crypto.js';
import { type PaymentChecked, paymentsCheckedDigest } from './device-raise.js';
import type { Inviter, SignedSeatInvitation } from './invitation.js';
import { openRecord, sealRecord } from './sealed-records.js';
import type { ProposalKind, Role, SealedProposal, ShieldedEntry } from './types.js';

export {
  addressesInvitedIn,
  type AddressInvited,
  type AddSignerByAddress,
  addSignerByAddressIn,
  addSignerInvitationRefusalIn,
  invitationsByAddressIn,
  seatInvitationIn,
  seatInviterIn,
  seatStillProposedFor
} from './add-signer-filing.js';

const DOMAIN = 'confidential-accounts/proposal-filing/v1';

/** A proposal's own name in this product: `prp_` and twelve characters. */
export const PROPOSAL_ID = /^prp_[A-Za-z0-9_-]{12}$/u;
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-';

/** A new proposal's name, made where the proposal is written down. */
export const newProposalId = (
  random: (n: number) => Uint8Array = (n) => crypto.getRandomValues(new Uint8Array(n))
): string => `prp_${Array.from(random(12), (b) => ALPHABET[b & 63]).join('')}`;

/** What a device files for a proposal: the plain facts the chain shows, and the envelope. */
export interface ProposalFiling {
  readonly id: string;
  readonly digest: Hex;
  readonly chainId: Hex;
  readonly keyEpoch: number;
  readonly createdAt: string;
  readonly sealed: Sealed;
  /**
   * What a payroll proposal pays, committed to by `paysCommitmentOf`; present on a payroll proposal and only there,
   * so every signer's device holds it to the run it builds again while the service never sees what it commits to.
   */
  readonly pays?: Hex;
}

/** How long, in seconds, a run's raise may take to reach the chain from when it was written down. */
export const RAISE_WINDOW_SECONDS = 86_400;

/** How long, in seconds, the account keeps a governance proposal open; the contract's `governanceLife()`. */
export const GOVERNANCE_LIFE_SECONDS = 604_800;

/** How far past its raise, in seconds, the account lets a run's payment window close; the contract's `runWindowCap()`. */
export const RUN_WINDOW_CAP_SECONDS = 2_419_200;

/** The longest window a one-off payment is raised with, from when it is written down: a week. */
export const ONE_OFF_WINDOW_CAP_SECONDS = 604_800;

/**
 * How far, in seconds, a filer's clock may run ahead of the newest block an indexer shows and its record still hold what
 * it names: the chain's time trails the filer's clock by a block and the indexer's lag.
 */
export const CLOCK_AHEAD_SECONDS = 600;

/** How the account opens a proposal: as a run or as governance, the contract's own two kinds. */
export type RaiseKind = 'run' | 'governance';

const RAISE_KIND_OF: Readonly<Record<ProposalKind, RaiseKind>> = {
  transfer: 'run',
  payroll: 'run',
  'vault-secret': 'run',
  'add-signer': 'governance',
  'remove-signer': 'governance',
  'set-threshold': 'governance',
  'set-vault-threshold': 'governance',
  'set-spending-policy': 'governance',
  'set-policy-bar': 'governance',
  'adopt-vault': 'governance',
  'pay-key': 'governance',
  'retire-vault': 'governance'
};

const isProposalKind = (kind: string): kind is ProposalKind => Object.hasOwn(RAISE_KIND_OF, kind);

/** How a proposal of this product's `kind` (a `ProposalKind`, as a sealed envelope names it) is opened on the account. */
export const raiseKindOf = (kind: string): RaiseKind => (isProposalKind(kind) ? RAISE_KIND_OF[kind] : 'governance');

/* A governance deadline is also its expiry, so it stays inside the account's limit even from a clock running ahead. */
const raiseWindowOf = (kind: RaiseKind): number =>
  kind === 'run' ? RAISE_WINDOW_SECONDS : GOVERNANCE_LIFE_SECONDS - CLOCK_AHEAD_SECONDS;

/**
 * The last chain time, in whole seconds as digits, at which a proposal of `kind` written down at `createdAt` may be
 * raised: every send and every resend of one record carries this one deadline.
 * @throws when `createdAt` is not a time.
 */
export const raiseByOf = (createdAt: string, kind: RaiseKind): string => {
  const at = Date.parse(createdAt);
  if (typeof createdAt !== 'string' || Number.isNaN(at)) {
    throw new Error(
      "this proposal's record does not say when it was written down, so the time it may be sent to the chain by is not known"
    );
  }
  return String(Math.floor(at / 1000) + raiseWindowOf(kind));
};

/**
 * Whether a raise carrying the deadline `raiseBy` (whole seconds, as `raiseByOf` gives it) may still reach the chain at
 * `atMs`: a withdrawal waits on this, so the chain never holds a proposal its records say is gone.
 */
export const raiseMayStillLandAt = (raiseBy: string, atMs: number): boolean => atMs < Number(raiseBy) * 1000;

/**
 * Whether a written-down proposal of `kind` not on the chain still holds what it names at chain time `atMs`: while its
 * raise may land, and only when its deadline is within its kind's window and `CLOCK_AHEAD_SECONDS`, so nothing is held for ever.
 */
export const raiseHoldsWhatItNamesAt = (raiseBy: string, atMs: number, kind: RaiseKind): boolean =>
  raiseMayStillLandAt(raiseBy, atMs) &&
  Number(raiseBy) * 1000 <= atMs + (raiseWindowOf(kind) + CLOCK_AHEAD_SECONDS) * 1000;

/** The raising seat's signature over the filing, and the key it is checked against. */
export interface ProposalFiledBy {
  readonly publicKey: Hex;
  readonly signature: Hex;
}

export type SignedProposalFiling = ProposalFiling & { readonly filedBy: ProposalFiledBy };

/** The exact text the raising seat signs: the company, then every field of the filing. */
export const proposalFilingMessage = (company: string, f: ProposalFiling): string =>
  canonical({
    domain: DOMAIN,
    company,
    id: f.id,
    digest: f.digest,
    chainId: f.chainId,
    keyEpoch: f.keyEpoch,
    createdAt: f.createdAt,
    sealed: { iv: f.sealed.iv, tag: f.sealed.tag, body: f.sealed.body },
    ...(f.pays === undefined ? {} : { pays: f.pays })
  });

/** The filing, signed by the seat raising it. The signing secret stays on the device. */
export const signProposalFiling = (company: string, f: ProposalFiling, signingSecret: Hex): SignedProposalFiling => ({
  id: f.id,
  digest: f.digest,
  chainId: f.chainId,
  keyEpoch: f.keyEpoch,
  createdAt: f.createdAt,
  sealed: f.sealed,
  ...(f.pays === undefined ? {} : { pays: f.pays }),
  filedBy: {
    publicKey: signingPublicKeyOf(signingSecret),
    signature: sign(proposalFilingMessage(company, f), signingSecret)
  }
});

/**
 * Why this is not a proposal filing for `company` whose signature covers exactly it, or null when it is one. Who the
 * signing key belongs to is the directory's question, asked by the caller.
 */
export const proposalFilingRefusal = (company: string, f: unknown): string | null => {
  if (typeof f !== 'object' || f === null) return 'it is not a proposal';
  const r = f as Partial<SignedProposalFiling>;
  if (typeof r.id !== 'string' || !PROPOSAL_ID.test(r.id)) return "it does not carry a proposal's name";
  if (typeof r.digest !== 'string' || !HEX64.test(r.digest)) return 'it does not carry what the proposal commits to';
  if (typeof r.chainId !== 'string' || !HEX64.test(r.chainId))
    return "it does not carry the proposal's identity on the chain";
  if (typeof r.keyEpoch !== 'number' || !Number.isInteger(r.keyEpoch) || r.keyEpoch < 0)
    return 'it does not say which key it is sealed under';
  if (typeof r.createdAt !== 'string' || Number.isNaN(Date.parse(r.createdAt)))
    return 'it does not say when it was written';
  const s = r.sealed as Partial<Sealed> | undefined;
  if (
    typeof s !== 'object' ||
    s === null ||
    typeof s.iv !== 'string' ||
    typeof s.tag !== 'string' ||
    typeof s.body !== 'string'
  ) {
    return 'it carries no sealed proposal';
  }
  if (r.pays !== undefined && (typeof r.pays !== 'string' || !HEX64.test(r.pays)))
    return 'what it says it pays is not a commitment';
  const by = r.filedBy as Partial<ProposalFiledBy> | undefined;
  if (typeof by?.publicKey !== 'string' || typeof by.signature !== 'string') return 'it is not signed';
  const filing: ProposalFiling = {
    id: r.id,
    digest: r.digest,
    chainId: r.chainId,
    keyEpoch: r.keyEpoch,
    createdAt: r.createdAt,
    sealed: { iv: s.iv, tag: s.tag, body: s.body },
    ...(r.pays === undefined ? {} : { pays: r.pays })
  };
  const uncovered = 'its signature does not cover exactly this proposal for this company';
  try {
    return verify(proposalFilingMessage(company, filing), by.signature, by.publicKey) ? null : uncovered;
  } catch {
    return uncovered;
  }
};

/** Whether `f` is a proposal filing for `company` whose signature covers exactly it, as `proposalFilingRefusal` reads it. */
export const isProposalFilingFor = (company: string, f: unknown): f is SignedProposalFiling =>
  proposalFilingRefusal(company, f) === null;

/** What a payroll proposal pays: the vault, the asset, and each payment's kind, token and amount. */
export interface ProposalPays {
  readonly vault: string;
  readonly asset: string;
  readonly payments: Iterable<PaymentChecked>;
}

/**
 * The commitment a payroll proposal's filing carries to what it pays, keyed with its salt and the company's asset blinding,
 * which only the signers hold, so the service, handed the salt, cannot open it by trying amounts.
 */
export const paysCommitmentOf = (pays: ProposalPays, salt: string, assetBlinding: string): Hex => {
  if (!HEX64.test(salt.toLowerCase()) || !HEX64.test(assetBlinding.toLowerCase())) {
    throw new Error(
      "what a proposal pays is committed to with its salt and the company's asset blinding, and one of them is missing."
    );
  }
  const key = commit(
    canonical({ domain: `${DOMAIN}/pays-key`, salt: salt.toLowerCase() }),
    assetBlinding.toLowerCase() as Hex
  );
  return commit(
    canonical({
      domain: `${DOMAIN}/pays`,
      vault: pays.vault.toLowerCase(),
      asset: pays.asset.toLowerCase(),
      payments: paymentsCheckedDigest(pays.payments)
    }),
    key
  );
};

/** What a governance proposal changes, as its sealed payload holds it. */
export type GovernancePayloadBody =
  /**
   * A seat by invitation: the person, their address's commitment and rights, the signed invitation and the inviter record;
   * one made by address names no request, and carries the address's coin key so a device tells a seated wallet from a new one.
   */
  | {
      readonly signerId?: string;
      readonly invite: { readonly address: string; readonly scope: string };
      readonly invited?: SignedSeatInvitation;
      readonly inviter?: Inviter;
      readonly coinPublicKey?: Hex;
    }
  | { readonly newThreshold: number }
  | { readonly vault: Hex; readonly newThreshold: number }
  /** A vault's spending policy for one currency: the currency's blinded key, never the currency, and the policy's commitment. */
  | { readonly vault: Hex; readonly assetKey: Hex; readonly commitment: Hex }
  | { readonly newPolicyBar: number }
  /**
   * A signer removed: the leaf the chain takes off, the threshold left (none or 0 keeps the one in force), and the
   * retirement of its seat every approving device signs; none for a leaf the company's directory holds no entry for.
   */
  | { readonly leaf: Hex; readonly newThreshold?: number; readonly retirement?: RetirementTerms }
  /**
   * A vault taken into the company's account, or retired from it, by its address. A retired vault adopted again also
   * names the proposal that retired it, which its adoption is made from.
   */
  | { readonly vault: Hex; readonly again?: Hex }
  /** The company's account committed to its pay-record key: the key's commitment, never the key. */
  | { readonly commitment: Hex };

/**
 * What a removal's retirement says: the leaving seat's records-key statement where one exists, and the approvals it is
 * signed at; every approving device refuses terms it would not have made.
 */
export interface RetirementTerms {
  readonly statement?: { readonly recordsKey: string; readonly seat: string; readonly signature: string };
  readonly threshold: number;
}

/**
 * The governance kinds a device seals; the last four are not yet among the kinds the company's proposal list says in
 * words, which reads each as a change to the company.
 */
type GovernanceKind =
  | Extract<ProposalKind, 'add-signer' | 'remove-signer' | 'set-threshold' | 'set-vault-threshold'>
  | 'set-spending-policy'
  | 'set-policy-bar'
  | typeof ADOPT_VAULT
  | typeof PAY_KEY
  | typeof RETIRE_VAULT;

/**
 * The company's account committed to its pay-record key: raised by the founding seat's device when it finishes the
 * company, and approved from the wallet's one approval. It is never withdrawn.
 */
export const PAY_KEY = 'pay-key';

/** What the pay-record key's proposal says it does: sealed in its record and built into each of its calls. */
export const PAY_KEY_SUMMARY = 'Commit the company to its pay-record key';

/** A new vault's adoption into the company's account: a governance proposal, raised by the device setting the vault up. */
export const ADOPT_VAULT = 'adopt-vault';

/**
 * A vault retired from the company's account: approved at the company's threshold, then carried by the vault, which
 * refuses while it holds money. Its salt stays sealed, since whoever holds it may ask the account to retire the vault.
 */
export const RETIRE_VAULT = 'retire-vault';

/**
 * A new vault's first secret run: it moves no money and is approved only from setting the vault up, never from the
 * proposals list.
 */
export const VAULT_SECRET = 'vault-secret';

/** The proposal kind a one-off payment from a vault is raised as. */
export const TRANSFER = 'transfer' satisfies ProposalKind;

/** The two proposals setting up a new vault raises, which a device acts on only from setting that vault up. */
export const VAULT_START_KINDS: readonly string[] = Object.freeze([ADOPT_VAULT, VAULT_SECRET]);

/**
 * A governance proposal's envelope, sealed on the device raising it in the shape every signer's device opens: what it is,
 * what the person is shown, no vault, and the payload with its change, zero in the reserved "no asset".
 */
export const sealGovernanceProposal = (input: {
  readonly accountId: string;
  readonly viewingKey: Hex;
  readonly kind: GovernanceKind;
  readonly summary: string;
  readonly noVault: Hex;
  readonly body: GovernancePayloadBody;
  readonly change: { readonly asset: string; readonly amount: bigint; readonly batchDigest: Hex; readonly salt: Hex };
  /** The seat raising it, and its role, as the company's directory holds them. */
  readonly proposedBy: string;
  readonly proposerRole?: Role;
}): Sealed =>
  sealRecord(
    'proposals',
    input.accountId,
    {
      vault: input.noVault,
      kind: input.kind,
      summary: input.summary,
      sealedPayload: seal(canonical({ ...input.body, entries: [], __change: input.change }), input.viewingKey),
      proposedBy: input.proposedBy,
      ...(input.proposerRole === undefined ? {} : { proposerRole: input.proposerRole }),
      approvals: []
    },
    input.viewingKey
  );

/** **THE PAY-RECORD KEY'S PROPOSAL, AS ITS RECORD HOLDS IT** (`payKeyProposalIn`). */
export interface PayKeyProposal {
  readonly chainId: Hex;
  readonly digest: Hex;
  readonly commitment: Hex;
  readonly salt: Hex;
  readonly vault: Hex;
}

/**
 * Opens the record of the pay-record key's proposal: a filing signed as this company's, under a key this device holds,
 * of kind `pay-key`, with a commitment and a salt; null for anything else. Who filed it is the caller's to check.
 */
export const payKeyProposalIn = (
  rec: ProposalOpened & Partial<Pick<SealedProposal, 'chainId' | 'digest'>>,
  accountId: string,
  viewingKey: KeysHeld
): PayKeyProposal | null => {
  if (
    proposalFilingRefusal(accountId, rec) !== null ||
    typeof rec.chainId !== 'string' ||
    typeof rec.digest !== 'string'
  )
    return null;
  try {
    const key = keyOf(viewingKey, rec.keyEpoch);
    const envelope = openRecord<{ kind: string; vault?: unknown; sealedPayload: Sealed }>(
      'proposals',
      accountId,
      rec.sealed,
      key
    );
    if (envelope.kind !== PAY_KEY) return null;
    const body = parseCanonical<{ commitment?: unknown; __change?: { salt?: unknown } | null }>(
      unseal(envelope.sealedPayload, key)
    );
    const commitment = typeof body.commitment === 'string' ? body.commitment.toLowerCase() : '';
    const salt = typeof body.__change?.salt === 'string' ? body.__change.salt.toLowerCase() : '';
    const vault = typeof envelope.vault === 'string' ? envelope.vault.toLowerCase() : '';
    if (![commitment, salt, vault].every((h) => HEX64.test(h))) return null;
    return {
      chainId: rec.chainId.toLowerCase() as Hex,
      digest: rec.digest.toLowerCase() as Hex,
      commitment: commitment as Hex,
      salt: salt as Hex,
      vault: vault as Hex
    };
  } catch {
    return null;
  }
};

/**
 * Opens the record of a vault's retire: a filing signed as this company's, under a key this device holds, naming a vault
 * and its salt; null for anything else. Whether its identity on the chain is the one they make is the caller's to check.
 */
export const retireProposalIn = (
  rec: ProposalOpened,
  accountId: string,
  viewingKey: KeysHeld
): { readonly vault: Hex; readonly salt: Hex } | null => {
  if (proposalFilingRefusal(accountId, rec) !== null) return null;
  try {
    const key = keyOf(viewingKey, rec.keyEpoch);
    const envelope = openRecord<{ kind: string; sealedPayload: Sealed }>('proposals', accountId, rec.sealed, key);
    if (envelope.kind !== RETIRE_VAULT) return null;
    const body = parseCanonical<{ vault?: unknown; __change?: { salt?: unknown } | null }>(
      unseal(envelope.sealedPayload, key)
    );
    const vault = typeof body.vault === 'string' ? body.vault.toLowerCase() : '';
    const salt = typeof body.__change?.salt === 'string' ? body.__change.salt.toLowerCase() : '';
    return HEX64.test(vault) && HEX64.test(salt) ? { vault: vault as Hex, salt: salt as Hex } : null;
  } catch {
    /* A record this device cannot open is no retire to it, as a record of another kind is not. */
    return null;
  }
};

/**
 * The vault a run's record names: a filing signed as this company's, of kind `payroll`, `transfer` or `vault-secret`;
 * `unopened` for a record this device cannot open or believe, null for a record of another kind.
 */
export const runVaultIn = (rec: ProposalOpened, accountId: string, viewingKey: KeysHeld): Hex | 'unopened' | null => {
  if (proposalFilingRefusal(accountId, rec) !== null) return 'unopened';
  let envelope: { kind: string; vault?: unknown };
  try {
    envelope = openRecord<{ kind: string; vault?: unknown }>(
      'proposals',
      accountId,
      rec.sealed,
      keyOf(viewingKey, rec.keyEpoch)
    );
  } catch {
    /* Not passed over: a record this device cannot open is said as unopened, never as a record of another vault. */
    return 'unopened';
  }
  if (envelope.kind !== 'payroll' && envelope.kind !== TRANSFER && envelope.kind !== VAULT_SECRET) return null;
  const vault = typeof envelope.vault === 'string' ? envelope.vault.toLowerCase() : '';
  return HEX64.test(vault) ? (vault as Hex) : 'unopened';
};

/** Whether a value names a proposal kind this file seals. */
export const isGovernanceKind = (kind: unknown): kind is GovernanceKind =>
  kind === 'add-signer' ||
  kind === 'remove-signer' ||
  kind === 'set-threshold' ||
  kind === 'set-vault-threshold' ||
  kind === 'set-spending-policy' ||
  kind === 'set-policy-bar' ||
  kind === ADOPT_VAULT ||
  kind === PAY_KEY ||
  kind === RETIRE_VAULT;

/** What a round's entries commit to, folded into the change its proposal seals. */
export const batchDigestOf = (entries: readonly ShieldedEntry[]): Hex => commit(canonical(entries), '');

/**
 * A payroll run's leg, sealed as a proposal of the company's as a governance proposal is: its vault, a summary, the payload
 * (the run, the leg's form and entries, its window, its change and the approvals its total needs) and the raising seat.
 */
export const sealPayrollProposal = (input: {
  readonly accountId: string;
  readonly viewingKey: Hex;
  readonly vault: Hex;
  readonly summary: string;
  readonly payload: {
    readonly runId: string;
    readonly form: string;
    readonly entries: readonly ShieldedEntry[];
    /**
     * The leg's root, its payee count and the run's window, as its identity on chain is made from them: where a device
     * reads when the run's window closes, checked against that identity.
     */
    readonly window: {
      readonly root: Hex;
      readonly payees: string;
      readonly opensAt: string;
      readonly closesAt: string;
    };
  };
  /**
   * The change, with what the salt is made from beside it - the head its raiser
   * checked and a random value: the one place they are kept.
   */
  readonly change: {
    readonly asset: string;
    readonly amount: bigint;
    readonly batchDigest: Hex;
    readonly salt: Hex;
    readonly vouched: Vouched;
  };
  readonly required?: bigint;
  readonly proposedBy: string;
  readonly proposerRole?: Role;
}): Sealed =>
  sealRecord(
    'proposals',
    input.accountId,
    {
      vault: input.vault,
      kind: 'payroll',
      summary: input.summary,
      sealedPayload: seal(
        canonical({
          ...input.payload,
          __change: input.change,
          ...(input.required ? { __required: input.required } : {})
        }),
        input.viewingKey
      ),
      proposedBy: input.proposedBy,
      ...(input.proposerRole === undefined ? {} : { proposerRole: input.proposerRole }),
      approvals: []
    },
    input.viewingKey
  );

/**
 * A vault's secret run, sealed as a proposal of the company's: its vault, root, payees, window and salt (which make its
 * identity on the chain again), `previous`, and each reader's copy of the new secret sealed to that reader alone.
 */
export const sealVaultSecretProposal = (input: {
  readonly accountId: string;
  readonly viewingKey: Hex;
  readonly summary: string;
  readonly run: {
    readonly vault: Hex;
    readonly root: Hex;
    readonly payees: string;
    readonly opensAt: string;
    readonly closesAt: string;
    readonly previous?: Hex;
    readonly copies?: readonly { readonly reader: Hex; readonly parts: readonly Hex[] }[];
  };
  readonly change: { readonly asset: string; readonly amount: bigint; readonly batchDigest: Hex; readonly salt: Hex };
  readonly proposedBy: string;
}): Sealed =>
  sealRecord(
    'proposals',
    input.accountId,
    {
      vault: input.run.vault,
      kind: VAULT_SECRET,
      summary: input.summary,
      sealedPayload: seal(
        canonical({
          vault: input.run.vault,
          root: input.run.root,
          payees: input.run.payees,
          opensAt: input.run.opensAt,
          closesAt: input.run.closesAt,
          ...(input.run.previous === undefined ? {} : { previous: input.run.previous }),
          ...(input.run.copies === undefined
            ? {}
            : { copies: input.run.copies.map((c) => ({ reader: c.reader, parts: [...c.parts] })) }),
          __change: input.change
        }),
        input.viewingKey
      ),
      proposedBy: input.proposedBy,
      approvals: []
    },
    input.viewingKey
  );

/** The one size every one-off proposal's payload is sealed at: its record's name, its change and room to spare. */
export const TRANSFER_PAYLOAD_BYTES = 1024;

const paddedTransferPayload = (text: string): string => {
  const bytes = new TextEncoder().encode(text).length;
  if (bytes > TRANSFER_PAYLOAD_BYTES)
    throw new Error("this one-off payment's proposal does not fit the size every one is sealed at");
  return text + ' '.repeat(TRANSFER_PAYLOAD_BYTES - bytes);
};

/**
 * A one-off payment, sealed as a proposal of the company's over its one-off record (by id and version) with its change,
 * padded to `TRANSFER_PAYLOAD_BYTES` so its length says nothing of the amount; whom it pays is in that record alone.
 */
export const sealTransferProposal = (input: {
  readonly accountId: string;
  readonly viewingKey: Hex;
  readonly vault: Hex;
  readonly summary: string;
  readonly oneOff: { readonly id: string; readonly version: number };
  readonly change: { readonly asset: string; readonly amount: bigint; readonly batchDigest: Hex; readonly salt: Hex };
  readonly proposedBy: string;
  readonly proposerRole?: Role;
}): Sealed =>
  sealRecord(
    'proposals',
    input.accountId,
    {
      vault: input.vault,
      kind: TRANSFER,
      summary: input.summary,
      sealedPayload: seal(
        paddedTransferPayload(
          canonical({ oneOff: { id: input.oneOff.id, version: input.oneOff.version }, __change: input.change })
        ),
        input.viewingKey
      ),
      proposedBy: input.proposedBy,
      ...(input.proposerRole === undefined ? {} : { proposerRole: input.proposerRole }),
      approvals: []
    },
    input.viewingKey
  );
