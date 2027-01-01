/** Every action the wallet runs, and what each is handed. */
import type { ActIntentName } from 'midnight-identity/profile/request';
import { walletIdOf, WalletKinds } from 'midnight-identity/store';
import { committeeChangeWith } from 'vaults-core/midnight/committee-change-proven.js';
import { openerFrom } from 'vaults-web-shared/in-flight-on-this-device.js';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';
import { treeKeptHere } from 'vaults-web-shared/tree-kept-in-the-browser.js';

import { openWalletId } from '../accounts/wallets-held.js';
import { liveConstruction } from '../chain/account-as-constructed.js';
import { type AccountBuilding, accountBuilding } from '../chain/account-builder-client.js';
import { liveCreationChain } from '../chain/creation-chain.js';
import { depositPayer, ownWalletHere } from '../chain/own-wallet-here.js';
import { theWalletsWorker } from '../chain/the-wallets-worker.js';
import { builtAccountKeys, builtVerifierKeys } from '../chain/this-builds-account-keys.js';
import { walletVaultBuilder } from '../chain/vault-builder-client.js';
import { fromIndexerAt, labelOnAccount, labelReader, liveCompanyChain } from '../chain/view-doors.js';
import { INDEXER_HTTP_URL, INDEXER_WS_URL, NETWORK } from '../config.js';
import { addSignerByCodeAction } from './add-signer-by-code.js';
import { admitPersonAction } from './admit-person.js';
import { admitSignerAction } from './admit-signer.js';
import { approveProposalAction } from './approve-proposal.js';
import { changePersonAction } from './change-person.js';
import { changeRoleAction, dropRoleChangeAction } from './change-role.js';
import { changeSuperAdminsAction } from './change-super-admins.js';
import { changeThresholdAction } from './change-threshold.js';
import { chooseCompanyProverAction } from './choose-company-prover.js';
import { chooseCompanyServiceAction } from './choose-company-service.js';
import { claimByAddressAction } from './claim-by-address.js';
import type { CompanyChain } from './company-reach.js';
import { convertAction } from './converter/convert.js';
import { createVaultAction } from './create-vault.js';
import type { ActionDefinition } from './definition.js';
import { finishCompanyAction } from './finish-company.js';
import { giveVaultKeysAction } from './give-vault-keys.js';
import { grantReadAction } from './grant-read.js';
import { inviteAction } from './invite.js';
import { joinByCodeAction } from './join-by-code.js';
import { oneOffPaymentAction } from './one-off-payment.js';
import { payRunAction } from './pay-run.js';
import { privateDepositAction } from './private-deposit.js';
import { publicDepositAction } from './public-deposit.js';
import { raiseRunAction } from './raise-run.js';
import { raiseWaitingSignerAction } from './raise-waiting-signer.js';
import { readerKeysAction } from './reader-keys.js';
import { recoveryAction, type RecoveryReach } from './recovery.js';
import { reissueInvitationAction } from './reissue-invitation.js';
import type { RemoveSignerReach } from './remove-signer.js';
import { removeSignerAction } from './remove-signer.js';
import { repairCompanyKeyAction } from './repair-company-key.js';
import { retireVaultAction } from './retire-vault.js';
import { rotateVaultSecretsAction } from './rotate-vault-secrets.js';
import { seatInvitedAction } from './seat-invited.js';
import { setPolicyAction } from './set-policy.js';
import { setRecoveryWindowAction } from './set-recovery-window.js';
import { takeReissueAction } from './take-reissue.js';
import { rotationDoorsIn } from './upkeep-rotation-doors.js';
import type { VaultDoorsReach } from './vault-doors-here.js';
import { toldOf, vaultSecretsChangedHere } from './vault-secrets-changed-here.js';
import { refuseAStrandedSecretHere } from './vaults-a-removal-reaches.js';
import { type DoorsGiven, withNamedDoors } from './with-named-doors.js';
import { withdrawProposalAction } from './withdraw-proposal.js';
import { withdrawWaitingSignerAction } from './withdraw-waiting-signer.js';

/** Waits `ms`, or rejects at once when `signal` aborts first. */
export const pause = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error('stopped'));
      return;
    }
    const settled = new AbortController();
    const timer = setTimeout(() => {
      settled.abort();
      resolve();
    }, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(new Error('stopped'));
      },
      { once: true, signal: settled.signal }
    );
  });

/**
 * What runs around carrying a removal out: before, a removal leaving a vault's money openable by no staying signer is
 * refused (`refuseAStrandedSecretHere`); after, every vault's secret is changed from this wallet (`vaultSecretsChangedHere`).
 */
export const afterARemoval = (reach: VaultDoorsReach): Pick<RemoveSignerReach, 'afterCarried' | 'beforeCarried'> =>
  Object.freeze({
    afterCarried: async (ctx, r, removed) =>
      toldOf(await vaultSecretsChangedHere(ctx, r, reach, await rotationDoorsIn(r), 'raise', { leaf: removed.leaf })),
    beforeCarried: async (ctx, r, leaving) => refuseAStrandedSecretHere(ctx, r, reach, leaving.leaf)
  });

/* The account builder a person's entry in the private registry is built with: started only when one is written. */
let entryBuilder: AccountBuilding | null = null;
const entryBuilding = (): AccountBuilding => (entryBuilder ??= accountBuilding());

/** The indexer this wallet reads the chain through. */
const WALLET_INDEXER = Object.freeze({ indexerUri: INDEXER_HTTP_URL, indexerWsUri: INDEXER_WS_URL });

/**
 * The chain every action reads, with the person's own wallet for a call the act sends straight to it, and what the
 * person's entry in the private registry is written with.
 */
const companyChain = (): CompanyChain =>
  Object.freeze({
    ...liveCompanyChain(WALLET_INDEXER),
    ownWallet: ownWalletHere,
    registryEntry: { network: NETWORK, build: entryBuilding }
  });

/** What the vault actions read the chain with and build in: this wallet's own. */
const VAULTS = Object.freeze({
  chain: companyChain,
  builder: (() => {
    let b: ReturnType<typeof walletVaultBuilder> | null = null;
    return () => (b ??= walletVaultBuilder());
  })(),
  now: () => Date.now(),
  pause,
  indexerHttp: INDEXER_HTTP_URL,
  /* Loaded only when a server is asked: it brings Midnight.js's client of one. */
  proverAnswers: async (at: string, signal: AbortSignal) =>
    (await import('../chain/proof-server.js')).proofServerAnswers(at, signal)
});

/**
 * A recovery's reach: the chain and the builder every action reads, the heads this device kept, and the person's own
 * wallet to pay each call's fee - never the company's service.
 */
const RECOVERY: RecoveryReach = Object.freeze<RecoveryReach>({
  chain: VAULTS.chain,
  builder: VAULTS.builder,
  now: VAULTS.now,
  pause,
  kept: (act) =>
    treeKeptHere(walletStore().of(act === undefined ? openWalletId() : walletIdOf(act.secret)), () =>
      act === undefined ? null : openerFrom(act.companyKey)
    ),
  ownWallet: ownWalletHere
});

/** What inviting reaches: the chain, the builder, the clock and the account's compiled commitments; changing a role reaches it too. */
const INVITING = Object.freeze({
  chain: VAULTS.chain,
  builder: VAULTS.builder,
  now: VAULTS.now,
  pause,
  network: NETWORK,
  commitments: async () => (await import('vaults-core/midnight/commitments.js')).MidnightCommitments
});

/**
 * The chain a reader's action reads: the one every action reads, with no way to the person's own wallet, since reading
 * a company's keys sends nothing and pays nothing.
 */
const readingChain = (): CompanyChain => liveCompanyChain(WALLET_INDEXER);

/** What a conversion reaches: the worker that pays for it, for that alone, and the wallet's records of conversions. */
const CONVERTING: DoorsGiven<'conversion'> = {
  worker: theWalletsWorker,
  asks: 'conversion',
  records: (walletId) => walletStore().of(walletId),
  keeps: WalletKinds.conversions
};

/** What each action was given to reach, by its name, so what an action can reach is read and not remembered. */
const REACHES: Record<string, unknown> = {};
const given = <T>(name: ActIntentName, reach: T): T => {
  REACHES[name] = reach;
  return reach;
};

/** What the action of this name was given to reach; undefined for one given nothing. */
export const reachOf = (name: string): unknown => REACHES[name];

/**
 * The doors through which an action can spend from the person's own accounts: the fee wallet, the chain, the balance doors, the
 * wallet's worker, and the chain a company is created over (built once; the one finishing a company is given).
 */
export const SPENDING_DOORS = Object.freeze({
  ownWallet: ownWalletHere,
  chain: companyChain,
  balance: depositPayer,
  worker: theWalletsWorker,
  creation: liveCreationChain()
});

/**
 * Every action this wallet runs, keyed by the names the ask's parser accepts and typed so the wallet does not build while
 * one a page may name has no definition; an ask naming an action with none is refused before anything is shown.
 */
export const ACTIONS: Readonly<Record<ActIntentName, ActionDefinition>> = Object.freeze({
  'finish-company': finishCompanyAction(
    given('finish-company', {
      build: accountBuilding(),
      chain: SPENDING_DOORS.creation,
      ownWallet: ownWalletHere,
      ledger: async () => await import('@midnightntwrk/ledger-v9'),
      construction: liveConstruction,
      built: builtAccountKeys,
      verifiers: builtVerifierKeys,
      network: NETWORK,
      labelIn: labelReader,
      pause,
      now: () => Date.now(),
      timeToLive: async (tx) => {
        const [{ newestTimeToLive }, ledger, { base64 }] = await Promise.all([
          import('vaults-web-shared/vault-builder.js'),
          import('@midnightntwrk/ledger-v9'),
          import('@scure/base')
        ]);
        return newestTimeToLive({ ledger }, [base64.decode(tx)]);
      }
    })
  ),
  'give-vault-keys': giveVaultKeysAction(given('give-vault-keys', VAULTS)),
  'create-vault': createVaultAction(given('create-vault', VAULTS)),
  'private-deposit': privateDepositAction(given('private-deposit', { ...VAULTS, balance: depositPayer })),
  'public-deposit': publicDepositAction(given('public-deposit', { ...VAULTS, balance: depositPayer })),
  'one-off-payment': oneOffPaymentAction(given('one-off-payment', VAULTS)),
  'claim-by-address': claimByAddressAction(given('claim-by-address', { network: NETWORK })),
  'join-by-code': joinByCodeAction(given('join-by-code', { network: NETWORK })),
  'seat-invited': seatInvitedAction(
    given('seat-invited', {
      chain: VAULTS.chain,
      builder: VAULTS.builder,
      network: NETWORK,
      accountBuilder: entryBuilding,
      commitments: async () => (await import('vaults-core/midnight/commitments.js')).MidnightCommitments,
      retiredSeatKeyOf: async () => (await import('vaults-contracts/account')).pureCircuits.retiredSeatKeyOf
    })
  ),
  invite: inviteAction(given('invite', INVITING)),
  'approve-proposal': approveProposalAction(
    given('approve-proposal', {
      ...VAULTS,
      ...afterARemoval(VAULTS),
      commitments: async () => (await import('vaults-core/midnight/commitments.js')).MidnightCommitments,
      recovery: RECOVERY
    })
  ),
  'change-threshold': changeThresholdAction(
    given('change-threshold', { chain: VAULTS.chain, builder: VAULTS.builder, pause })
  ),
  'change-super-admins': changeSuperAdminsAction(
    given('change-super-admins', {
      chain: VAULTS.chain,
      superAdmins: () => VAULTS.builder().superAdmins,
      labelOn: async (account) => labelOnAccount(account, fromIndexerAt(INDEXER_HTTP_URL)),
      build: committeeChangeWith(NETWORK),
      now: VAULTS.now,
      pause
    })
  ),
  'retire-vault': retireVaultAction(given('retire-vault', VAULTS)),
  'set-spending-policy': setPolicyAction(
    given('set-spending-policy', { chain: VAULTS.chain, builder: VAULTS.builder, pause }),
    'set-spending-policy'
  ),
  'set-policy-bar': setPolicyAction(
    given('set-policy-bar', { chain: VAULTS.chain, builder: VAULTS.builder, pause }),
    'set-policy-bar'
  ),
  'remove-signer': removeSignerAction(
    given('remove-signer', { chain: VAULTS.chain, builder: VAULTS.builder, pause, ...afterARemoval(VAULTS) })
  ),
  'rotate-vault-secrets': rotateVaultSecretsAction(given('rotate-vault-secrets', VAULTS)),
  'raise-run': raiseRunAction(given('raise-run', VAULTS)),
  'pay-run': payRunAction(given('pay-run', VAULTS)),
  'withdraw-proposal': withdrawProposalAction(given('withdraw-proposal', VAULTS)),
  recovery: recoveryAction(given('recovery', RECOVERY)),
  'admit-signer': admitSignerAction(
    given('admit-signer', {
      chain: VAULTS.chain,
      builder: VAULTS.builder,
      pause,
      commitments: async () => (await import('vaults-core/midnight/commitments.js')).MidnightCommitments
    })
  ),
  'admit-person': admitPersonAction(
    given('admit-person', { chain: VAULTS.chain, builder: VAULTS.builder, network: NETWORK })
  ),
  'change-person': changePersonAction(
    given('change-person', {
      chain: VAULTS.chain,
      builder: VAULTS.builder,
      now: VAULTS.now,
      network: NETWORK,
      roundIdentity: async () => (await import('vaults-contracts/account')).pureCircuits
    })
  ),
  'choose-company-service': chooseCompanyServiceAction(
    given('choose-company-service', { chain: VAULTS.chain, builder: VAULTS.builder, pause })
  ),
  'choose-company-prover': chooseCompanyProverAction(
    given('choose-company-prover', {
      chain: VAULTS.chain,
      builder: VAULTS.builder,
      network: NETWORK,
      proverAnswers: VAULTS.proverAnswers
    })
  ),
  'grant-read': grantReadAction(given('grant-read', { chain: VAULTS.chain, builder: VAULTS.builder })),
  'set-recovery-window': setRecoveryWindowAction(
    given('set-recovery-window', { chain: VAULTS.chain, builder: VAULTS.builder, pause })
  ),
  'reader-keys': readerKeysAction(given('reader-keys', { chain: readingChain, builder: VAULTS.builder })),
  'change-role': changeRoleAction(given('change-role', { ...INVITING, ...afterARemoval(VAULTS) })),
  'drop-role-change': dropRoleChangeAction(),
  'repair-company-key': repairCompanyKeyAction(
    given('repair-company-key', { chain: VAULTS.chain, builder: VAULTS.builder })
  ),
  'withdraw-waiting-signer': withdrawWaitingSignerAction(
    given('withdraw-waiting-signer', { chain: VAULTS.chain, builder: VAULTS.builder })
  ),
  'reissue-invitation': reissueInvitationAction(
    given('reissue-invitation', { chain: VAULTS.chain, builder: VAULTS.builder })
  ),
  'take-reissue': takeReissueAction(given('take-reissue', { chain: VAULTS.chain, builder: VAULTS.builder })),
  'add-signer-by-code': addSignerByCodeAction(
    given('add-signer-by-code', { chain: VAULTS.chain, builder: VAULTS.builder, commitments: INVITING.commitments })
  ),
  'raise-waiting-signer': raiseWaitingSignerAction(
    given('raise-waiting-signer', {
      chain: VAULTS.chain,
      builder: VAULTS.builder,
      pause,
      commitments: INVITING.commitments
    })
  ),
  wrap: withNamedDoors(convertAction('wrap'), given('wrap', CONVERTING)),
  unwrap: withNamedDoors(convertAction('unwrap'), given('unwrap', CONVERTING))
});

/** The definition of the action with this name, or `null` when this wallet runs none by that name. */
export function actionFor(name: string): ActionDefinition | null {
  const all = ACTIONS as Readonly<Record<string, ActionDefinition>>;
  return Object.prototype.hasOwnProperty.call(all, name) ? (all[name] ?? null) : null;
}
