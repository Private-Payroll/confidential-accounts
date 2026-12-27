/** The wallet's own one-off payment and threshold change, each run step by step on the real ledger until it lands. */
import { randomBytes } from 'node:crypto';

import * as runtime from '@midnight-ntwrk/compact-runtime';
import * as L from '@midnightntwrk/ledger-v9';
import { type ActIntent, intentShapeOf, routeOf } from 'midnight-identity/profile/request';
import { openAccount } from 'vaults-core/core/account.js';
import { StaticAssetRegistry } from 'vaults-core/core/assets.js';
import { toBase64 } from 'vaults-core/core/base64-bytes.js';
import { fromHex, type Hex, newWrappingKeypair, signingPublicKeyOf, toHex } from 'vaults-core/core/crypto.js';
import { countedRightsOf } from 'vaults-core/core/seat-rights.js';
import { roundsOnChainIn } from 'vaults-core/midnight/account-rounds-read.js';
import type { ContractHistoryEntry } from 'vaults-core/midnight/contract-history.js';
import { accountAddressFrom } from 'vaults-core/testing/branded-ids.js';
import { payeeAddressFromKeys } from 'vaults-core/testing/payees.js';
import {
  aChainServing,
  aCompanyReachServing,
  type CompanyJudges,
  HELD,
  judgesServing
} from 'vaults-wallet/actions/a-company-reach.test-support';
import { changeThresholdAction } from 'vaults-wallet/actions/change-threshold';
import { type StepContext, StepRefused } from 'vaults-wallet/actions/definition';
import { oneOffPaymentAction } from 'vaults-wallet/actions/one-off-payment';
import { stepOverItsCall } from 'vaults-wallet/actions/step-views.test-support';
import { rolesInAccountState } from 'vaults-wallet/chain/company-label-on-chain';
import type { CompanyKeyHere } from 'vaults-web-shared/company-key-here.js';
import { companyViewFor, viewHeldOver } from 'vaults-web-shared/company-view.js';
import {
  inFlightInMemory as inFlightRecordsInMemory,
  sealedOnThisDevice
} from 'vaults-web-shared/in-flight-on-this-device.js';
import type { OneOffRaisedHere } from 'vaults-web-shared/one-off-under-way.js';
import { serviceSource } from 'vaults-web-shared/records-source.js';
import { type ChargeInFlight } from 'vaults-web-shared/run-charged-here.js';
import { setSpendingPolicyOnDevice } from 'vaults-web-shared/spending-policy-here.js';
import { leavesOfTheContract, noRetirementOnChain } from 'vaults-web-shared/testing/directory-seats.js';
import { anchoredOver, onChainOf } from 'vaults-web-shared/testing/record-tree-double.js';
import { theWalletSends } from 'vaults-web-shared/testing/the-persons-wallet-sends.js';
import { viewOver } from 'vaults-web-shared/testing/writes-over-a-send.js';
import { treeKeptInMemory } from 'vaults-web-shared/tree-kept-here.js';
import { attestedIn, deviceSignerFrom, directoryJudge, readersIn } from 'vaults-web-shared/vault-page-doors.js';
import { vaultsReadInTheView } from 'vaults-web-shared/vaults-read-in-the-view.js';
import { describe, expect, it } from 'vitest';

import { theMembersScope } from '../../src/testing/scopes-through-their-checks.js';
import * as accountModule from '../managed/contract/index.js';
import { aRunOnTheSignersDevices } from './a-run-on-the-signers-devices.test-support.js';
import { inviteeSeatCall } from './an-invitee-takes-the-seat.js';
import { provingKeysHere } from './keys-on-disk.js';
import { change, invitedAddressCommitmentOf, invitedAddressFor, leafOfDevice, privateStateFor } from './simulator.js';
import {
  ACCOUNT_ID,
  accountCircuits,
  accountLedgerOf,
  hex,
  LABEL,
  NET,
  paymentsInFlight,
  paymentsReadOn,
  pinnedOnly,
  STEP_DOORS_NOT_REACHED,
  TOKEN,
  vaultLedgerOf
} from './the-ledger-the-signers-devices-run-on.test-support.js';

const KEYS_ON_DISK = provingKeysHere();

describe.skipIf(!KEYS_ON_DISK)(
  "ONE RUN, RAISED, APPROVED, CHARGED AND PAID ON THE SIGNERS' DEVICES [needs contracts/managed-vault/keys and contracts/managed/keys; `npm run compact` then `npm run compact:vault -- --full` build them]",
  () => {
    const w = aRunOnTheSignersDevices();

    /* The wallet's own reach into the company as the founding signer's wallet holds it: the chain, the service's routes and the builder. */
    const theWalletsReach = async (here: Awaited<ReturnType<typeof w.recordsHere>>, leaf: string) => {
      const judge = directoryJudge({
        accountId: ACCOUNT_ID,
        label: LABEL,
        viewingKey: w.viewingKey,
        filings: () => viewOver(w.api, ACCOUNT_ID).current().filings(),
        holders: async () => ({ ...w.holdersRead(), account: accountAddressFrom(w.company) }),
        attested: async () =>
          attestedIn(openAccount((await w.keptNow.at(ACCOUNT_ID).read((reads) => reads.getAccount()))!, w.viewingKey)),
        anchored: anchoredOver(w.api, ACCOUNT_ID, () => onChainOf([], { approvals: 1, seats: [] }, w.deployRead())),
        leaves: leavesOfTheContract,
        retiredOnChain: noRetirementOnChain
      });
      /* The account's history as an indexer holds it: a step for each call this wallet sent, and one for what others changed since. */
      const history: ContractHistoryEntry[] = [];
      const stepAt = (entryPoint?: string): void => {
        const height = history.length + 1;
        history.push({
          kind: 'call',
          transaction: `t${height}`,
          state: w.chain.held(w.company).serialize(),
          block: { height, at: Date.now() },
          succeeded: true,
          ...(entryPoint === undefined ? {} : { entryPoint })
        });
      };
      const historyNow = (): readonly ContractHistoryEntry[] => {
        const last = history.at(-1);
        if (last === undefined || hex(last.state) !== hex(w.chain.held(w.company).serialize())) stepAt();
        return history;
      };
      const chainIdsOnChain = (chainIds: readonly string[], seat?: string) =>
        Object.fromEntries(
          roundsOnChainIn(
            {
              accountPure: accountCircuits,
              accountLedger: accountModule.ledger,
              runtimeState: runtime.ContractState
            },
            historyNow(),
            chainIds,
            seat === undefined ? undefined : { account: w.company, signingSecret: seat }
          )
        );
      const keys: CompanyKeyHere = {
        epoch: 0,
        key: w.viewingKey,
        newest: 0,
        keyAt: () => w.viewingKey,
        sealing: () => ({ key: w.viewingKey, epoch: 0 }),
        payKeys: new Map(),
        payKey: null,
        answered: new Map(),
        notSealing: null
      };
      /* The step's view of the company, over the same service routes, holding who holds it as the chain does. */
      const noRead = (what: string) => async (): Promise<never> => {
        throw new Error(`this wallet's view here reads no ${what}`);
      };
      const stepView = viewHeldOver((from) =>
        companyViewFor(
          serviceSource(w.api, ACCOUNT_ID),
          {
            holders: async () => ({ ...w.holdersRead(), account: accountAddressFrom(w.company) }),
            onChain: noRead('anchors'),
            builder: { anchorHeads: noRead('heads') },
            kept: () => treeKeptInMemory()
          },
          noRead('held records'),
          from
        )
      );
      const walletsBuilder = {
        ...w.builder(),
        accountPresence: async () => ({ held: true, blockHeight: 1, blockTime: Date.now(), ttl: null }),
        roundsOnChain: async ({ chainIds, seat }: { chainIds: readonly string[]; seat?: string }) =>
          chainIdsOnChain(chainIds, seat)
      };
      const reach = aCompanyReachServing({
        stepView,
        /* The company's records read through the step's view, as the wallet's reach reads them. */
        records: (asked: Parameters<ReturnType<typeof stepView.current>['records']>[0]) =>
          stepView.current().records(asked),
        accountId: ACCOUNT_ID,
        label: LABEL,
        account: accountAddressFrom(w.company),
        leaf,
        companyKey: toHex(w.me.companyKey),
        /* The seat's own openers, as the wallet's reach derives them from the identity it holds. */
        ownCopy: w.founderSeat.open,
        ownPayKey: w.founderSeat.payKeyAt(w.company),
        seat: {
          signerId: 'ada',
          signingSecret: w.signing.secret,
          wrappingSecret: w.wrapping.secret,
          blinding: hex(w.founder.blinding),
          scope: hex(w.founder.scope)
        },
        api: w.api,
        send: w.wire,
        stepTo: () => {
          /* the steps are not shown here */
        },
        holders: async () => ({ ...w.holdersRead(), account: accountAddressFrom(w.company) }),
        sealed: (await w.keptNow.at(ACCOUNT_ID).read((reads) => reads.getAccount())) ?? undefined,
        served: () => w.viewingKey,
        companyKeys: keys,
        roster: async () => ({
          ...openAccount((await w.keptNow.at(ACCOUNT_ID).read((reads) => reads.getAccount()))!, w.viewingKey),
          notBelieved: [],
          refused: []
        }),
        judges: judgesServing({
          directoryHereFor: () => here.directory,
          filingJudgeFor: () => judge,
          leavesFor: () => leavesOfTheContract,
          rosterReadsFor: () => ({
            filings: () => viewOver(w.api, ACCOUNT_ID).current().filings(),
            holders: async () => ({ ...w.holdersRead(), account: accountAddressFrom(w.company) }),
            anchored: anchoredOver(w.api, ACCOUNT_ID, () => onChainOf([], { approvals: 1, seats: [] }, w.deployRead())),
            leaves: leavesOfTheContract,
            retiredOnChain: noRetirementOnChain
          })
        }),
        builder: walletsBuilder,
        vaultsHere: vaultsReadInTheView(() => stepView.current(), walletsBuilder),
        handOver: theWalletSends(async (tx, call) => {
          await w.handOver.toChain(tx, call);
          stepAt(call.circuit);
        }),
        chain: aChainServing({
          indexer: {
            indexerUri: 'https://indexer.example/api/v3/graphql',
            indexerWsUri: 'wss://indexer.example/api/v3/graphql/ws'
          },
          holders: async () => ({ ...w.holdersRead(), account: accountAddressFrom(w.company) }),
          callState: async () => ({
            blockHash: '00'.repeat(32),
            accountState: toBase64(w.chain.held(w.company).serialize()),
            parameters: toBase64(L.LedgerParameters.initialParameters().serialize())
          }),
          payments: async () => paymentsReadOn(w.chain, w.company),
          roles: async (_a: string, _l: string, asked: readonly string[]) =>
            rolesInAccountState(accountLedgerOf(w.chain.held(w.company)), asked)
        })
      });
      return reach;
    };

    /* The wallet's own one-off payment, run step by step as the wallet runs it, over the same ledger and service routes. */
    const oneOffInTheWallet = async () => {
      const here = w.recordsHere([]);
      const leaf = hex(leafOfDevice(w.founder));
      const signer = deviceSignerFrom(leaf, toHex(w.me.companyKey) as Hex, w.founderSeat.open);
      const { vault } = await w.aFundedVault({ me: signer, signers: () => readersIn(here.directory).signers() });
      const now = BigInt(Math.floor(Date.now() / 1000));
      const set = await setSpendingPolicyOnDevice(w.governingOn(here), {
        viewingKey: w.viewingKey,
        vault,
        asset: TOKEN,
        terms: w.policyTermsAt(now)
      });
      if (set.state !== 'done')
        throw new Error("the vault's spending policy was not set, so the one-off is not charged");
      await w.companyRecords.under(await theMembersScope(w.served.sql, 'ada', ACCOUNT_ID)).put(w.firstStateKept!);
      const calls: string[] = [];
      const told: Record<string, unknown> = {};
      const reach = await theWalletsReach(here, leaf);
      const payeeKeys = L.ZswapSecretKeys.fromSeed(new Uint8Array(randomBytes(32)));
      const payee = payeeAddressFromKeys(
        { coinPublicKey: payeeKeys.coinPublicKey as Hex, encryptionPublicKey: payeeKeys.encryptionPublicKey as Hex },
        NET
      ).bech32;
      const action = oneOffPaymentAction({
        chain: () => reach.chain,
        builder: () => reach.builder,
        now: () => Date.now(),
        pause: async () => {
          /* nothing here waits */
        },
        secrets: () => ({
          held: async () => null,
          keep: async () => {
            /* no secret outlives the call here */
          },
          drop: async () => {
            /* nothing was kept */
          }
        }),
        reachFor: async () => reach,
        kept: () => ({
          payments: paymentsInFlight(),
          charges: sealedOnThisDevice<ChargeInFlight>(
            inFlightRecordsInMemory(),
            { signerId: 'ada', wrappingSecret: newWrappingKeypair().secret },
            'charge'
          ),
          oneOffs: sealedOnThisDevice<OneOffRaisedHere>(
            inFlightRecordsInMemory(),
            { signerId: 'ada', wrappingSecret: newWrappingKeypair().secret },
            'one-off'
          )
        }),
        assets: new StaticAssetRegistry([w.PAY_ROW]),
        network: NET,
        waitMs: 50,
        everyMs: 1
      });
      const intent: ActIntent = {
        name: 'one-off-payment',
        fields: {
          record: ACCOUNT_ID,
          company: LABEL,
          account: w.company,
          vault,
          token: TOKEN,
          amount: '250',
          payee,
          payeeName: 'Acme Printing',
          reason: 'Business cards'
        }
      };
      const ctx: StepContext = stepOverItsCall({
        ...STEP_DOORS_NOT_REACHED,
        intent,
        asker: { origin: 'https://payroll.example', name: 'Payroll', rdns: 'example.payroll' },
        person: 'ada',
        held: HELD,
        at: { step: 1, steps: 6 },
        signal: new AbortController().signal,
        call: async (method: string, path: string, body?: string) => {
          calls.push(`${method} ${path}`);
          if (body !== undefined) w.sent.push(body);
          const r = await fetch(w.base + path, {
            method,
            ...(body === undefined ? {} : { body }),
            headers: { 'content-type': 'application/json', 'x-test-person': 'ada' }
          });
          return { status: r.status, body: await r.json().catch(() => ({})) };
        },
        tell: (o: Record<string, unknown>) => {
          Object.assign(told, o);
        },
        keyring: pinnedOnly(w.company)
      });
      const before = w.chain.applied.length;
      const known = new Set((await w.keptNow.at(ACCOUNT_ID).read((reads) => reads.listProposals())).map((p) => p.id));
      /* A run closes at its last payment, taking its state with it, so its charge is read after each step. */
      const chargedNow = () =>
        [...accountLedgerOf(w.chain.held(w.company)).proposalState]
          .filter(([, st]) => st.charged)
          .map(([id]) => hex(id));
      const chargedAlready = new Set(chargedNow());
      const chargedSeen = new Set<string>();
      const refused = await (async () => {
        if ((await action.check(intent, HELD)) !== null) return 'checked';
        const steps = action.steps(intent);
        for (const i of [0, 2, 3, 4]) {
          await steps[i]!.run(ctx);
          for (const id of chargedNow()) if (!chargedAlready.has(id)) chargedSeen.add(id);
        }
        return null;
      })().catch((e: unknown) => (e instanceof StepRefused ? e.words : String(e)));
      const proposal = (await w.keptNow.at(ACCOUNT_ID).read((reads) => reads.listProposals())).find(
        (p) => !known.has(p.id)
      );
      const held = accountLedgerOf(w.chain.held(w.company));
      return {
        refused,
        told,
        calls,
        vault,
        payee,
        proposal,
        landed: w.chain.applied.slice(before).map((a) => [a.ok, a.error]),
        payments: vaultLedgerOf(w.chain.held(vault)).payments as bigint,
        charged: proposal === undefined ? null : chargedSeen.has(proposal.chainId.toLowerCase()),
        open: proposal === undefined ? null : held.proposals.member(fromHex(proposal.chainId))
      };
    };

    /* Needs contracts/managed/keys and contracts/managed-vault/keys, as this file's other cases do: `npm run compact`, then `npm run compact:vault -- --full`, build them. */
    it(
      "a one-off payment made in the wallet's own action at one approval is raised, charged to its period and paid on the chain",
      { timeout: 120_000 },
      async () => {
        w.sent = [];
        const t = await oneOffInTheWallet();
        /* RED WHEN: the wallet has no one-off payment action, or a step of it stops. */
        expect.soft(t.refused).toBeNull();
        expect.soft(t.told).toMatchObject({ state: 'paid', approvals: 1, needed: 1 });
        /* RED WHEN: the raise, the charge or the payment does not land on the ledger. */
        expect.soft(t.landed.length).toBeGreaterThanOrEqual(3);
        expect.soft(t.landed.every(([ok]) => ok)).toBe(true);
        /* RED WHEN: the vault pays nothing, or pays twice. */
        expect.soft(t.payments).toBe(1n);
        /* RED WHEN: a payment out of a vault under a spending policy is made without its charge to the period. */
        expect.soft(t.charged).toBe(true);
        /* RED WHEN: the run stays open after its one payment, its last. */
        expect.soft(t.open).toBe(false);
        /* RED WHEN: the action calls the service through a route its entry does not list, which the page would refuse. */
        const shape = intentShapeOf('one-off-payment')!;
        for (const c of t.calls) expect.soft(routeOf(shape, c.split(' ')[0]!, c.split(' ')[1]!), c).not.toBeNull();
        /* RED WHEN: the payee's address, name or the reason reaches the service in the clear. */
        for (const said of [t.payee, 'Acme Printing', 'Business cards'])
          expect
            .soft(
              w.sent.filter((b) => b.includes(said)),
              said
            )
            .toEqual([]);
      }
    );

    /* The wallet's own threshold change, step by step over the device's real builder: a second signer is seated first, so two can be set. */
    const thresholdChangedInTheWallet = async (newThreshold: number) => {
      /* The company has its vault and its first records before a second signer is seated, as a company does. */
      const here = w.recordsHere([]);
      const founderWallet = deviceSignerFrom(
        hex(leafOfDevice(w.founder)),
        toHex(w.me.companyKey) as Hex,
        w.founderSeat.open
      );
      await w.aFundedVault({ me: founderWallet, signers: () => readersIn(here.directory).signers() });
      await w.companyRecords.under(await theMembersScope(w.served.sql, 'ada', ACCOUNT_ID)).put(w.firstStateKept!);
      const guest = privateStateFor(2);
      const beaKeys = {
        signing: signingPublicKeyOf(hex(guest.secretKey) as Hex),
        wrapping: newWrappingKeypair().publicKey
      };
      const invite = invitedAddressFor(guest);
      const c = change(0n, 77);
      const governance = {
        kind: 'add-signer' as const,
        address: hex(invitedAddressCommitmentOf(invite)),
        scope: hex(guest.scope)
      };
      const payload = accountCircuits.signerInvitePayload(invitedAddressCommitmentOf(invite), guest.scope, 0n);
      const id = hex(accountCircuits.proposalIdOf(payload, accountCircuits.noVault(), c.salt));
      const callState = () => ({
        blockHash: '00'.repeat(32),
        accountState: toBase64(w.chain.held(w.company).serialize()),
        parameters: toBase64(L.LedgerParameters.initialParameters().serialize())
      });
      const send = (tx: string) => {
        const r = w.chain.apply(
          L.Transaction.deserialize('signature', 'pre-proof', 'pre-binding', Buffer.from(tx, 'base64'))
        );
        if (!r.ok) throw new Error(`the chain refused it: ${r.error}`);
      };
      const raised = await w.builder().governedCall({
        account: w.company,
        order: {
          circuit: 'propose',
          governance,
          proposal: id,
          half: {
            assetId: hex(c.asset),
            assetBlinding: hex(w.founder.assetBlinding),
            proposalSalt: hex(c.salt),
            changeAmount: '0',
            changeBatchDigest: hex(c.batch)
          }
        },
        material: {
          signingSecret: hex(w.founder.secretKey),
          blinding: hex(w.founder.blinding),
          scope: hex(w.founder.scope)
        },
        chain: callState(),
        opened: {
          chainId: id,
          digest: hex(payload),
          vault: hex(accountCircuits.noVault()),
          salt: hex(c.salt),
          summary: '',
          governance,
          half: { assetId: hex(c.asset), changeAmount: '0', changeBatchDigest: hex(c.batch) },
          raiseBy: String(Math.floor(Date.now() / 1000) + 86_400)
        }
      });
      send(raised.tx);
      send(
        await inviteeSeatCall({
          accountCompiled: w.accountCompiled,
          accountZk: w.accountZk,
          company: w.company,
          network: NET,
          accountState: w.chain.held(w.company).serialize(),
          who: guest,
          proposal: id,
          salt: hex(c.salt),
          invite
        })
      );
      const seatsOnChain = () => Number(accountLedgerOf(w.chain.held(w.company)).signerLeaves.size());
      const thresholdOnChain = () => Number(accountLedgerOf(w.chain.held(w.company)).threshold);
      const before = { seats: seatsOnChain(), threshold: thresholdOnChain() };

      const walletsOwn = await theWalletsReach(here, hex(leafOfDevice(w.founder)));
      /* The roster as this wallet believes it: the founding signer, and the invitee whose seat the account now holds, each active. */
      const reach = {
        ...walletsOwn,
        /* The indexer is the edge: no run is open on the chain, so none has been outrun by a removal. */
        builder: { ...walletsOwn.builder, runsOutrun: async () => ({}) },
        roster: async () => {
          const opened = openAccount(
            (await w.keptNow.at(ACCOUNT_ID).read((reads) => reads.getAccount()))!,
            w.viewingKey
          );
          return {
            ...opened,
            notBelieved: [],
            refused: [],
            signers: [
              ...opened.signers,
              {
                id: 'bea',
                userId: 'bea',
                name: 'Bea',
                status: 'active' as const,
                leafCommitment: hex(leafOfDevice(guest)),
                signingPublicKey: beaKeys.signing,
                wrappingPublicKey: beaKeys.wrapping
              }
            ]
          };
        } /* The directory as this wallet believes it: Bea's entry beside the founding seat's, with the rights her leaf's scope gives. */,
        judges: {
          ...walletsOwn.judges,
          directoryHereFor:
            (...a: Parameters<typeof walletsOwn.judges.directoryHereFor>) =>
            async (asked?: Parameters<ReturnType<CompanyJudges['directoryHereFor']>>[0]) => {
              const believed = await walletsOwn.judges.directoryHereFor(...a)(asked);
              const bea = {
                seat: hex(leafOfDevice(guest)),
                person: 'bea',
                signingKey: beaKeys.signing,
                wrappingKey: beaKeys.wrapping,
                role: null,
                retired: null,
                rights: countedRightsOf(hex(guest.scope), null)
              };
              return { ...believed, dir: { ...believed.dir, seats: [...believed.dir.seats, bea] } };
            }
        }
      };
      const action = changeThresholdAction({
        chain: () => reach.chain,
        builder: () => reach.builder,
        pause: async () => {
          /* nothing here waits */
        },
        reachFor: async () => reach,
        waitMs: 50,
        everyMs: 1
      });
      const intent: ActIntent = {
        name: 'change-threshold',
        fields: { record: ACCOUNT_ID, company: LABEL, account: w.company, threshold: String(newThreshold) }
      };
      const told: Record<string, unknown>[] = [];
      const ctx: StepContext = stepOverItsCall({
        ...STEP_DOORS_NOT_REACHED,
        intent,
        asker: { origin: 'https://payroll.example', name: 'Payroll', rdns: 'example.payroll' },
        person: 'ada',
        held: HELD,
        at: { step: 1, steps: 5 },
        signal: new AbortController().signal,
        call: async (method: string, path: string, body?: string) => {
          if (body !== undefined) w.sent.push(body);
          const r = await fetch(w.base + path, {
            method,
            ...(body === undefined ? {} : { body }),
            headers: { 'content-type': 'application/json', 'x-test-person': 'ada' }
          });
          return { status: r.status, body: await r.json().catch(() => ({})) };
        },
        tell: (o: Record<string, unknown>) => {
          told.push(o);
        },
        keyring: pinnedOnly(w.company),
        /* What carrying the change out moves is pinned in the wallet's own tests; this case reads the chain itself after. */
        movesWhoHolds: () => {
          /* what the change moves is read off the chain after */
        }
      });
      const refused = await (async () => {
        if ((await action.check(intent, HELD)) !== null) return 'checked';
        const steps = action.steps(intent);
        for (const i of [0, 2, 3]) await steps[i]!.run(ctx);
        return null;
      })().catch((e: unknown) => (e instanceof StepRefused ? e.words : String(e)));
      return { refused, told, before, after: { seats: seatsOnChain(), threshold: thresholdOnChain() } };
    };

    it(
      "a threshold change made in the wallet's own action is raised, carried out and lands on the chain as the company's new threshold",
      { timeout: 120_000 },
      async () => {
        const t = await thresholdChangedInTheWallet(2);
        /* RED WHEN: the wallet has no threshold change action, or a step of it stops. */
        expect.soft(t.refused).toBeNull();
        /* RED WHEN: the raise step carries the change out itself, because the shared device code no longer honours the wallet's request to stop before the carrying out, or the account's own threshold stays where it was. */
        expect.soft(t.before).toEqual({ seats: 2, threshold: 1 });
        expect.soft(t.after).toEqual({ seats: 2, threshold: 2 });
        /* RED WHEN: the page is not told the change was carried out. */
        expect.soft(t.told).toContainEqual(expect.objectContaining({ state: 'carried-out' }));
      }
    );
  }
);
