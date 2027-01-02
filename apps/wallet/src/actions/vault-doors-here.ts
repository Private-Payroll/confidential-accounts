/**
 * What a vault's secret is set or changed through in the wallet. It is apart from the actions so that the upkeep can
 * use it without loading one.
 */
import { readVaultAddress } from 'midnight-identity/profile/company-label';
import { fromHex, type Hex } from 'vaults-core/core/crypto.js';
import { rosterVaultKeys } from 'vaults-core/core/vault-keys.js';
import { recordsKeypairFrom } from 'vaults-core/midnight/company-nonce-secret.js';
import { rosterRefusalOf } from 'vaults-core/midnight/secret-readers.js';
import type { SealedPool } from 'vaults-core/midnight/vault-pool.js';
import type { DeviceRecords } from 'vaults-web-shared/deposit-on-device.js';
import { governedCallServiceThrough } from 'vaults-web-shared/governed-call-through-the-view.js';
import type { CallKept, ChainCall, HandOver, ShownAlready } from 'vaults-web-shared/hand-over.js';
import { signerMaterialOf } from 'vaults-web-shared/private-state.js';
import type { RecordWrite } from 'vaults-web-shared/records-source.js';
import { readsJoinedIn } from 'vaults-web-shared/sealed-store-reach.js';
import type { CreateVaultDoors, SecretKeptHere } from 'vaults-web-shared/vault-doors.js';
import { vaultInfoRecordsFor } from 'vaults-web-shared/vault-info-records-filed.js';
import { unnamedKeptIn } from 'vaults-web-shared/vault-notes-here.js';
import { deviceSignerFrom, readersIn } from 'vaults-web-shared/vault-page-doors.js';
import { newestSecretIn } from 'vaults-web-shared/vault-pool-opened.js';
import { deviceRecordsFor } from 'vaults-web-shared/vault-records-filed-here.js';
import { vaultServiceThrough } from 'vaults-web-shared/vault-service-through-the-view.js';

import { fromIndexerAt, vaultOnChain } from '../chain/view-doors.js';
import { approversHere, runsOutrunHere } from './approvers-here.js';
import { chainTimeOf } from './chain-time.js';
import { enteredFor, proposalsInTheView } from './company-doors-of-the-step.js';
import { type CompanyReach, writesOfTheStep } from './company-reach.js';
import { type StepContext, StepRefused, type Words } from './definition.js';
import { adopted } from './holders-moved-here.js';
import { stopsFor } from './leaving-read-in-the-wallet.js';
import { vaultSecretsKeptFor } from './vault-secret-kept.js';

/** How a vault's doors pause between reads, and the indexer they read vaults at. */
export interface VaultDoorsReach {
  readonly pause: (ms: number, signal: AbortSignal) => Promise<void>;
  readonly indexerHttp: string;
}

const why = (key: string, values?: Readonly<Record<string, string | number>>): Words => ({
  key: `act.create-vault.why.${key}`,
  ...(values === undefined ? {} : { values })
});

/**
 * Refused unless each signer's vault keys are signed by their own wallet for a seat the chain holds. A signer who gave
 * none yet is passed over and gets the secret later.
 */
export const rosterChecksOut = async (r: CompanyReach): Promise<void> => {
  const roster = await r.roster();
  const here = await r.judges.directoryHereFor(r.accountId, r.label, r.account, r.companyKeys, async () => roster)();
  const holders = await r.holders();
  const keyed = rosterVaultKeys(roster);
  const refused = rosterRefusalOf({
    company: r.label,
    account: r.account,
    roster: keyed,
    seats: { seats: holders.seats },
    directory: { seats: here.dir.seats, leafOf: here.leafOf }
  });
  if (refused !== null) throw new StepRefused(why('readers-refused', { says: refused.says }));
};

/** The vault records this seat files. A new secret is saved on this device before the record holding it is sent. */
export const recordsKeepingTheSecret =
  (records: DeviceRecords, kept: SecretKeptHere, me: CreateVaultDoors['me']): DeviceRecords =>
  (record) => {
    const inner = records(record);
    if (record !== 'nonce-secret') return inner;
    return new Proxy(inner, {
      get(target, p) {
        if (p === 'put')
          return async (vault: string, rec: SealedPool) => {
            const secret = newestSecretIn({ me }, vault as Hex, rec);
            if (secret === null)
              throw new Error("this wallet cannot open the vault's secret it is filing, so it was not kept or filed.");
            await kept.keep(vault as Hex, secret, rec);
            return target.put(vault, rec);
          };
        const v = Reflect.get(target, p);
        return typeof v === 'function' ? v.bind(target) : v;
      }
    });
  };

/**
 * Declares an adoption as it is sent, so the step's next send is not refused for the change it made itself, and tells
 * the page a new vault's address.
 */
const adoptionDeclared = (ctx: StepContext, over: HandOver): HandOver => {
  const { toChain } = over;
  if (toChain === undefined) return over;
  return Object.freeze({
    ...over,
    toChain: async (tx: string, call: ChainCall, kept?: CallKept, shown?: ShownAlready): Promise<void> => {
      const { adopts, circuit, contract } = call;
      if (adopts !== undefined) ctx.movesWhoHolds([{ circuit, contract }], adopted(adopts));
      await toChain(tx, call, kept, shown);
      if (call.kind === 'vault-deploy') ctx.tell({ vault: contract });
    }
  });
};

/* Sends one write through the step's view, with the service's own refusal if it refuses. */
const writtenThrough = (r: CompanyReach, w: RecordWrite): Promise<unknown> => writesOfTheStep(r)(r.accountId, w);

/**
 * What `createCompanyVault` runs with in the wallet. Every read is the wallet's own or checked here, and every write is
 * signed here.
 */
export function vaultDoorsFor(ctx: StepContext, r: CompanyReach, reach: VaultDoorsReach): CreateVaultDoors {
  const person =
    ctx.person ??
    (() => {
      throw new StepRefused(why('no-person'));
    })();
  const kept = vaultSecretsKeptFor(r.onDevice, person);
  const me = deviceSignerFrom(r.leaf, r.companyKey, r.ownCopy);
  const directory = r.judges.directoryHereFor(r.accountId, r.label, r.account, r.companyKeys, r.roster);
  const judge = r.judges.filingJudgeFor(r.accountId, r.label, r.account, r.companyKeys, r.roster);
  const entered = enteredFor(r);
  const proposals = governedCallServiceThrough(r.stepView);
  return {
    sleep: (ms) => reach.pause(ms, ctx.signal),
    account: r.account,
    service: vaultServiceThrough(r.stepView),
    builder: r.builder,
    handOver: adoptionDeclared(ctx, r.handOver),
    material: signerMaterialOf(r.seat),
    me,
    myRecordsKey: recordsKeypairFrom(fromHex(r.companyKey)).publicKey as Hex,
    signers: readersIn(directory).signers,
    records: recordsKeepingTheSecret(
      deviceRecordsFor(r.seat.signingSecret, judge, readsJoinedIn(r.stepView, stopsFor(r))),
      kept,
      me
    ),
    vaultInfo: vaultInfoRecordsFor(r.accountId, r.seat.signingSecret, judge, readsJoinedIn(r.stepView, stopsFor(r))),
    secretKeptHere: kept,
    ...unnamedKeptIn(r.stepView.current()),
    proposals: {
      accountId: r.accountId,
      directory,
      companyKeys: r.companyKeys,
      signingSecret: r.seat.signingSecret,
      entered,
      carried: (id, body) => writtenThrough(r, { to: 'carried', id, body }),
      service: {
        callState: proposals.callState,
        file: proposals.file!,
        standing: proposals.standing,
        sealedProposals: proposalsInTheView(r),
        ...(proposals.cancel === undefined ? {} : { cancel: proposals.cancel })
      }
    },
    /* The chain's time, read at the wallet's own indexer, as a withdrawal reads it. */
    chainTime: chainTimeOf(r),
    onChain: async () => ({ holders: await r.holders() }),
    indexer: async () => r.chain.indexer,
    vaultsHere: r.vaultsHere,
    secretReaders: {
      company: r.label,
      read: async (vault) => {
        const holders = await r.holders();
        const address = readVaultAddress(vault);
        const v = address === null ? null : await vaultOnChain(address, fromIndexerAt(reach.indexerHttp));
        return { seats: holders.seats, vault: v?.of === 'read' ? v.holders : null };
      },
      roster: async () => rosterVaultKeys(await r.roster())
    },
    approvers: () => approversHere(r, () => runsOutrunHere(r)),
    vaultName: (vault) => `the one whose address ends in ${vault.slice(-6)}`
  };
}
