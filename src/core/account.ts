/** The company account: creating it, who may act on it, and opening what the service keeps of it. */
import type { CompanyLabel } from 'midnight-identity/profile/company-label';
import { readCompanyLabel } from 'midnight-identity/profile/company-label';

import type { PostgresStore } from '../db/postgres-store.js';
import type { SealedCompanyRecord } from '../midnight/sealed-record-wire.js';
import { answerOpenedWith } from './answer-opened.js';
import type { AssetId, LedgerForm } from './assets.js';
import { keyOf, type KeysHeld, openedWithAnyKey } from './company-key.js';
import { type Hex, newBlinding, newSigningKeypair, newSymmetricKey, newWrappingKeypair, wrapKey } from './crypto.js';
import { type SignedSeatInvitation } from './invitation.js';
import type { CommitmentScheme, Ledger, LedgerStatus } from './ledger.js';
import { openRoster, ROSTER_ID, type RosterSecrets } from './roster-record.js';
import { openRecord } from './sealed-records.js';
import { storedSignerLeaf } from './signer-leaf.js';
import type {
  Account,
  ApprovalOutcome,
  ApprovalUnknown,
  PendingSignerPayload,
  Policy,
  Proposal,
  SealedAccount,
  ShieldedState,
  Signer
} from './types.js';

/** The address a signer is invited at, as the inviter commits to it, and the rights the seat will carry. */
export interface SignerInvite {
  /** The hiding commitment to the invitee's coin public key (`inviteAddressOf`). */
  readonly address: Hex;
  /** The seat's rights as its leaf will carry them; every right on every vault when absent. */
  readonly scope?: Hex;
  /** The invitation a seat that may invite signed for this address, salt and rights; no device approves the proposal without it. */
  readonly invited?: SignedSeatInvitation;
}

export type { SignerSpec } from './founding-parts.js';
import type { SignerSpec } from './founding-parts.js';

/**
 * A company's label belongs to one company: a second company made with it would have every signer's
 * wallet derive the first company's keys.
 */
export class CompanyLabelTaken extends Error {
  constructor(afterTheDeploy = false) {
    super(
      "This company's label is already in use, so it was not created again. " +
        (afterTheDeploy
          ? 'An empty account was put on the chain for it; it holds nothing and will not be used. '
          : 'Nothing was put on the chain. ') +
        'If you pressed Create twice, your company was created the first time: open it from your companies. ' +
        'If not, start again, and your wallet will make up a new label.'
    );
    this.name = 'CompanyLabelTaken';
  }
}

/** A label that is not one, refused before anything is created. */
export class NotACompanyLabel extends Error {
  constructor() {
    super(
      "what was given as the company's label is not one: co_ and sixty-four lower-case characters, " +
        "made up by the founding signer's wallet. Nothing was created and nothing was deployed."
    );
    this.name = 'NotACompanyLabel';
  }
}

/** Returned once, at creation, and never persisted server side. */
export interface SignerSecrets {
  signerId: string;
  name: string;
  signingSecret: Hex;
  wrappingSecret: Hex;
  /** Without it the signer can neither reproduce their leaf nor prove membership on the contract. */
  blinding: Hex;
  /** The scope the seat's leaf was made with; the circuit reads it from the device's private state. */
  scope: Hex;
}

export interface CreatedAccount {
  account: Account;
  viewingKey: Hex;
  secrets: SignerSecrets[];
}

/** `blocked` is this service's own ceiling; `approval` is the chain's answer, passed in and never computed here. */
export interface PolicyVerdict {
  blocked: boolean;
  reason?: string;
  approval: ApprovalOutcome;
}

/** Why the chain's count of approvals for a round is not known where the ceiling is checked. */
export type ChainApprovals = { state: 'unknown'; why: ApprovalUnknown };

export {
  companyAtItsFounding,
  defaultPolicy,
  GENESIS_KEY_EPOCH,
  isAccountId,
  isSignerId,
  newAccountId,
  newSignerId,
  newStateBlinding,
  sealAccount,
  sealState,
  seatAtFounding
} from './founding-parts.js';
import {
  companyAtItsFounding,
  GENESIS_KEY_EPOCH,
  newAccountId,
  newSignerId,
  newStateBlinding,
  type PolicySecrets,
  sealAccount,
  sealState,
  seatAtFounding
} from './founding-parts.js';

/** A company's signers: from its roster record once it has one, from the account record's envelope until then. */
const rosterOf = (rec: SealedAccount, roster: SealedCompanyRecord | null, viewingKey: KeysHeld): RosterSecrets => {
  if (roster !== null) {
    if (roster.company !== rec.id || roster.kind !== 'roster' || roster.id !== ROSTER_ID) {
      throw new Error("the roster served with this company is another company's, so its signers cannot be read.");
    }
    return openRoster(roster, keyOf(viewingKey, roster.keyEpoch));
  }
  if (rec.sealedRoster === undefined)
    throw new Error("this company's signers could not be found, so they cannot be read.");
  return openedWithAnyKey(viewingKey, (key) => openRecord<RosterSecrets>('roster', rec.id, rec.sealedRoster!, key));
};

/**
 * Opens a stored account with the company's keys, each envelope under the key of its epoch.
 * A pending signer's request this device does not believe is left out.
 */
export function openAccount(
  rec: SealedAccount & { readonly roster?: SealedCompanyRecord | null },
  viewingKey: KeysHeld,
  /** The company's roster record, newest version; the one served with the account when not given. */
  roster: SealedCompanyRecord | null = rec.roster ?? null
): Account {
  const { name, signers } = rosterOf(rec, roster, viewingKey);
  const { policy: stored, recovery } = openedWithAnyKey(viewingKey, (key) =>
    openRecord<PolicySecrets>('policy', rec.id, rec.sealedPolicy, key)
  );
  /* Rebuilt field by field rather than passed through, so a field an old envelope still carries is dropped on the next write. */
  const policy: Policy = {
    limitsByRole: stored.limitsByRole ?? {}
  };
  /* A request sealed to an inbox this company does not hold is left out; the rest of the company still reads. */
  const pending: Signer[] = rec.pendingSigners.flatMap((p) => {
    let q: PendingSignerPayload;
    try {
      q = answerOpenedWith<PendingSignerPayload>(viewingKey, p.sealed, rec.id).value;
    } catch {
      return [];
    }
    return [
      {
        id: p.id,
        userId: p.userId,
        name: q.name,
        role: q.role,
        status: 'pending',
        signingPublicKey: q.signingPublicKey,
        wrappingPublicKey: q.wrappingPublicKey,
        leafCommitment: q.leafCommitment
      } as Signer
    ];
  });
  return {
    id: rec.id,
    createdAt: rec.createdAt,
    name,
    signers: [...signers, ...pending],
    policy,
    recovery,
    wrappedKeys: rec.wrappedKeys,
    /* Public, never sealed, and carried so `sealAccount` can write it back. */
    contractAddress: rec.contractAddress ?? null,
    addressSource: rec.addressSource ?? null,
    companyLabel: rec.companyLabel ?? null,
    /* Public, never sealed, and carried so `sealAccount` can write it back. */
    wiring: rec.wiring ?? null
  };
}

export class AccountService {
  constructor(
    private store: Pick<PostgresStore, 'accountsCarrying' | 'createAccount' | 'getAccount'>,
    private ledger: Ledger,
    /** The ledger's own scheme: a leaf made under another scheme means nothing to the contract. */
    private commitments: CommitmentScheme
  ) {}

  async create(
    name: string,
    signerSpecs: SignerSpec[],
    threshold: number,
    recoveryThreshold?: number,
    /** The label the founding signer's wallet drew; without one no wallet can open the record. */
    companyLabel?: CompanyLabel | null
  ): Promise<CreatedAccount> {
    if (threshold < 1 || threshold > signerSpecs.length) {
      throw new Error(`threshold ${threshold} is not valid for ${signerSpecs.length} signers`);
    }
    /* Refused before anything is sealed or deployed: a label that is not one, or one another company holds. */
    const label = companyLabel === undefined || companyLabel === null ? null : readCompanyLabel(companyLabel);
    if (companyLabel !== undefined && companyLabel !== null && label === null) throw new NotACompanyLabel();
    const taken = async (): Promise<boolean> => label !== null && (await this.store.accountsCarrying(label)).length > 0;
    if (await taken()) throw new CompanyLabelTaken();

    const viewingKey = newSymmetricKey();
    const signers: Signer[] = [];
    const secrets: SignerSecrets[] = [];
    /* `Signer.leafCommitment` may be null on older signers and the ledger takes no null; these are all fresh. */
    const leaves: Hex[] = [];

    /* Read once from the scheme: the chain compares against this sentinel, so it has no second spelling. */
    const scope = this.commitments.allVaults();

    for (const spec of signerSpecs) {
      const sk = newSigningKeypair();
      const wk = newWrappingKeypair();
      const blinding = newBlinding();
      const id = newSignerId();
      /* The tree holds a leaf over the scheme's public half of the secret, not the ed25519 key, which checks approvals. */
      const leaf = storedSignerLeaf({ signingSecret: sk.secret, blinding, scope }, this.commitments);
      leaves.push(leaf);
      signers.push(seatAtFounding(id, spec, { signingPublicKey: sk.publicKey, wrappingPublicKey: wk.publicKey, leaf }));
      secrets.push({
        signerId: id,
        name: spec.name,
        signingSecret: sk.secret,
        wrappingSecret: wk.secret,
        blinding,
        scope
      });
    }

    const wrappedKeys = signers.map((s) => ({
      signerId: s.id,
      ...wrapKey(viewingKey, s.wrappingPublicKey)
    }));

    const account = companyAtItsFounding({
      id: newAccountId(),
      name,
      signers,
      threshold,
      wrappedKeys,
      recoveryThreshold,
      createdAt: new Date().toISOString()
    });

    /* On Midnight opening the account is the deploy; an account holds nothing, so only the entry log is committed. */
    const initialState: ShieldedState = { entries: [] };
    const blinding = newStateBlinding();
    await this.ledger.open(account.id, {
      signerLeaves: leaves,
      threshold,
      companyLabel: label,
      assetBlinding: blinding.assetBlinding,
      sealedState: sealState(initialState, blinding, viewingKey, GENESIS_KEY_EPOCH)
    });

    /*
     * Read from the ledger that assigned it, never minted here, and kept at once: the simulated ledger forgets on restart.
     * Null means no contract for this account, and stays null.
     */
    const assigned = await this.ledger.address(account.id);
    /* The address and where it came from arrive in one value, so neither is kept without the other. */
    const onChain = {
      ...account,
      contractAddress: assigned?.value ?? null,
      addressSource: assigned?.source ?? null,
      companyLabel: label,
      /* From the ledger that did the work, not from whatever chose it. */
      wiring: this.ledger.wiring
    };

    /* Checked again after the awaited deploy: two creations with one label can both pass the first check. */
    if (await taken()) throw new CompanyLabelTaken(true);
    try {
      await this.store.createAccount(sealAccount(onChain, viewingKey, []));
    } catch (e) {
      /* The label's own unique key refuses the second of two creations; a write that committed and lost its answer stands. */
      const holders = label === null ? [] : await this.store.accountsCarrying(label);
      if (holders.some((id) => id !== onChain.id)) throw new CompanyLabelTaken(true);
      if ((await this.store.getAccount(onChain.id)) === null) throw e;
    }
    return { account: onChain, viewingKey, secrets };
  }

  /** Whether this user may act on this account, answered with no viewing key from opaque member ids. */
  async membership(accountId: string, userId: string): Promise<boolean> {
    const rec = await this.store.getAccount(accountId);
    return !!rec && rec.memberUserIds.includes(userId);
  }

  /** What the chain publicly says about this account's rounds, which the service's own records cannot answer. */
  async ledgerStatus(accountId: string): Promise<LedgerStatus | null> {
    return this.ledger.status(accountId);
  }

  /**
   * The account as stored: ciphertext and the fields public on chain or opaque by construction.
   * @throws Error when no account has this id.
   */
  async require(accountId: string): Promise<SealedAccount> {
    const a = await this.store.getAccount(accountId);
    if (!a) throw new Error('account not found');
    return a;
  }
}

/** One payroll round as the proposal records describe it. */
export interface PayrollRound {
  id: string;
  /** The run this proposal was raised for. */
  runId: string;
  /** The token of the leg it is for. */
  asset: AssetId;
  /** The form of the leg it is for. Absent on a round written down before it was kept, read as private. */
  form?: LedgerForm;
  status: Proposal['status'];
  /** Set once the chain has been seen to hold it. Absent is not confirmed, never not raised. */
  raisedAt?: string;
  chainId: Hex;
  /** Present on a retry: the leg positions it pays. Absent on a leg's own round. */
  retry?: number[];
}
