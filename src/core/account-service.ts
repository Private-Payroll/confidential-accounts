/** Creating a company account in the service's store, and reading back what the store keeps of it. */
import type { CompanyLabel } from 'midnight-identity/profile/company-label';
import { readCompanyLabel } from 'midnight-identity/profile/company-label';
import { fieldShaped } from 'midnight-identity/profile/field-key';
import type { SignerSecrets } from 'vaults-core/core/account.js';
import { companyKeyOfPayKey } from 'vaults-core/core/company-key.js';
import {
  fromHex,
  type Hex,
  newBlinding,
  newSigningKeypair,
  newWrappingKeypair,
  toHex,
  wrapKey
} from 'vaults-core/core/crypto.js';
import {
  companyAtItsFounding,
  GENESIS_KEY_EPOCH,
  newAccountId,
  newSignerId,
  newStateBlinding,
  sealAccount,
  sealState,
  seatAtFounding,
  type SignerSpec
} from 'vaults-core/core/founding-parts.js';
import type { CommitmentScheme, Ledger, LedgerStatus } from 'vaults-core/core/ledger.js';
import { storedSignerLeaf } from 'vaults-core/core/signer-leaf.js';
import type { Account, SealedAccount, ShieldedState, Signer } from 'vaults-core/core/types.js';

import { RowTaken } from '../db/company-store/row-taken.js';
import type { PostgresStore } from '../db/postgres-store.js';
import type { CompanyScopeOf, CompanyWriteScopeOf } from '../db/scopes.js';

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

export interface CreatedAccount {
  account: Account;
  viewingKey: Hex;
  secrets: SignerSecrets[];
  /** The scope the creation hands back; it stays on the service and is never sent. */
  scope: CompanyWriteScopeOf;
}

export class AccountService {
  constructor(
    private store: Pick<PostgresStore, 'companyOfLabel' | 'makeCompany' | 'at'>,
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
    if (label !== null && (await this.store.companyOfLabel(label)) !== null) throw new CompanyLabelTaken();

    const firstPayKey = toHex(fieldShaped(fromHex(newBlinding())));
    const viewingKey = companyKeyOfPayKey(firstPayKey);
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
    const blinding = newStateBlinding((key) => this.commitments.assetBlindingOf(key), firstPayKey);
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

    const sealed = sealAccount(onChain, viewingKey, []);
    const made = await this.store
      .makeCompany(onChain.id, (ops) => ops.createAccount(sealed))
      .catch((e: unknown) => {
        /* The label's own key refuses a label taken during the deploy; the id is minted here, so no other refusal is a clash. */
        throw e instanceof RowTaken && e.is('company_labels_pkey') ? new CompanyLabelTaken(true) : e;
      });
    return { account: onChain, viewingKey, secrets, scope: made.scope };
  }

  /** What the chain publicly says about this account's rounds, which the service's own records cannot answer. */
  async ledgerStatus(accountId: string): Promise<LedgerStatus | null> {
    return this.ledger.status(accountId);
  }

  /**
   * The account as stored: ciphertext and the fields public on chain or opaque by construction.
   * @throws Error when the scope's company keeps no account.
   */
  async require(scope: CompanyScopeOf): Promise<SealedAccount> {
    const a = await this.store.at(scope).read((r) => r.getAccount());
    if (!a) throw new Error('account not found');
    return a;
  }
}
