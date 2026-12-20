/**
 * The doors a vault's secret is started or changed on in the wallet, kept apart from the actions that use them so the
 * upkeep can change a secret on the same doors without loading any action.
 */
import { readVaultAddress } from 'midnight-identity/profile/company-label';

import type { DeviceRecords } from '../../../../packages/web-shared/src/deposit-on-device.js';
import { governedCallServiceThrough } from '../../../../packages/web-shared/src/governed-call-through-the-view.js';
import { readsJoinedIn } from '../../../../packages/web-shared/src/http-sealed-pool-store.js';
import { signerMaterialOf } from '../../../../packages/web-shared/src/private-state.js';
import type { RecordWrite, VaultStartStep } from '../../../../packages/web-shared/src/records-source.js';
import type { CreateVaultDoors, SecretKeptHere } from '../../../../packages/web-shared/src/vault-doors.js';
import { vaultInfoRecordsFor } from '../../../../packages/web-shared/src/vault-info-here.js';
import { unnamedKeptIn } from '../../../../packages/web-shared/src/vault-notes-here.js';
import { deviceRecordsFor, deviceSignerFrom, readersIn } from '../../../../packages/web-shared/src/vault-page-doors.js';
import type { VaultService } from '../../../../packages/web-shared/src/vault-service.js';
import { vaultServiceThrough } from '../../../../packages/web-shared/src/vault-service-through-the-view.js';
import { fromHex, type Hex } from '../../../../src/core/crypto.js';
import { rosterVaultKeys } from '../../../../src/core/vault-keys.js';
import { recordsKeypairFrom } from '../../../../src/midnight/company-nonce-secret.js';
import { rosterRefusalOf } from '../../../../src/midnight/secret-readers.js';
import type { SealedPool } from '../../../../src/midnight/vault-pool.js';
import { fromIndexerAt, vaultOnChain } from '../chain/view-doors.js';
import { approversHere, runsOutrunHere } from './approvers-here.js';
import { chainTimeOf } from './chain-time.js';
import { type CompanyReach, enteredFor, proposalsInTheView, writesOfTheStep } from './company-reach.js';
import { type StepContext, StepRefused, type Words } from './definition.js';
import { adopted, CARRIED_BY } from './holders-moved-here.js';
import { stopsFor } from './leaving-read-in-the-wallet.js';
import type { MovingSend } from './step-views.js';

/** Where a vault's secret is kept in this wallet, how the doors pause between reads, and the indexer they read vaults at. */
export interface VaultDoorsReach {
  readonly secrets: (person: string) => SecretKeptHere;
  readonly pause: (ms: number, signal: AbortSignal) => Promise<void>;
  readonly indexerHttp: string;
}

const why = (key: string, values?: Readonly<Record<string, string | number>>): Words => ({
  key: `act.create-vault.why.${key}`,
  ...(values === undefined ? {} : { values })
});

/** Refused unless each signer's given keys are signed by their own wallet for a seat held now; one who has given none
 * yet is passed over and is given the secret later. */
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

/** The records this seat files for the vault, the secret kept here before its filing leaves. */
export const recordsKeepingTheSecret =
  (records: DeviceRecords, kept: SecretKeptHere): DeviceRecords =>
  (record) => {
    const inner = records(record);
    if (record !== 'nonce-secret') return inner;
    return new Proxy(inner, {
      get(target, p) {
        if (p === 'put')
          return async (vault: string, rec: SealedPool) => {
            await kept.keep(vault as Hex, rec);
            return target.put(vault, rec);
          };
        const v = Reflect.get(target, p);
        return typeof v === 'function' ? v.bind(target) : v;
      }
    });
  };

/**
 * The sends a vault's adoption may go by, declared as one move: the account's call of the vault's start written through
 * the view, or, when the service took nothing of it, the account's own adopt sent straight to the chain.
 */
export const adoptionSends = (account: string, vault: string): readonly MovingSend[] => [
  { start: vault },
  { circuit: CARRIED_BY['adopt-vault'].circuit, contract: account.toLowerCase() }
];

/* What the service answered for one write through the step's view, refused as the service refused it. */
const writtenThrough = (r: CompanyReach, w: RecordWrite): Promise<unknown> => writesOfTheStep(r)(r.accountId, w);

type Started = Awaited<ReturnType<NonNullable<VaultService['startSecret']>>>;

const isStarted = (v: unknown): v is Started =>
  typeof v === 'object' && v !== null && 'txRef' in v && typeof v.txRef === 'string';

/** The doors `createCompanyVault` runs on in the wallet: every read the wallet's own or judged, every write signed here. */
export function vaultDoorsFor(ctx: StepContext, r: CompanyReach, reach: VaultDoorsReach): CreateVaultDoors {
  const person =
    ctx.person ??
    (() => {
      throw new StepRefused(why('no-person'));
    })();
  const kept = reach.secrets(person);
  const directory = r.judges.directoryHereFor(r.accountId, r.label, r.account, r.companyKeys, r.roster);
  const judge = r.judges.filingJudgeFor(r.accountId, r.label, r.account, r.companyKeys, r.roster);
  const entered = enteredFor(r);
  const started = async (vault: string, step: VaultStartStep, body: unknown): Promise<Started> => {
    const answer = await writtenThrough(r, { to: 'vault-start', vault, step, body });
    if (!isStarted(answer))
      throw new TypeError('the service answered a vault start step with no transaction reference');
    return answer;
  };
  const base = vaultServiceThrough(r.stepView);
  const service: VaultService = {
    ...base,
    startAccountCall: (vault, body) => {
      if (body.call === 'adopt') ctx.movesWhoHolds(adoptionSends(r.account, vault), adopted(vault));
      return started(vault, 'account', body);
    },
    startSecret: (vault, tx) => started(vault, 'secret', { tx }),
    startCopy: (vault, tx, place) => started(vault, 'copy', { tx, place })
  };
  const proposals = governedCallServiceThrough(r.stepView);
  const builder = {
    ...r.builder,
    bornHeldVault: async (input: Parameters<NonNullable<typeof r.builder.bornHeldVault>>[0]) => {
      const built = await r.builder.bornHeldVault!(input);
      ctx.tell({ vault: built.vault.toLowerCase() });
      return built;
    }
  } as typeof r.builder;
  return {
    sleep: (ms) => reach.pause(ms, ctx.signal),
    account: r.account,
    service,
    builder,
    ...(r.handOver === undefined ? {} : { handOver: r.handOver }),
    material: signerMaterialOf(r.seat),
    me: deviceSignerFrom(r.leaf, r.companyKey, r.ownCopy),
    myRecordsKey: recordsKeypairFrom(fromHex(r.companyKey)).publicKey as Hex,
    signers: readersIn(directory).signers,
    records: recordsKeepingTheSecret(
      deviceRecordsFor(r.seat.signingSecret, judge, readsJoinedIn(r.stepView, stopsFor(r))),
      kept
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
        send: proposals.send,
        file: proposals.file!,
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
    vaultName: (vault) => vault
  };
}
