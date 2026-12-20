/* A device raising, approving and withdrawing over a service and a worker that write down what they were asked, in order. */

import { type LedgerForm, ledgerTokenOf, NIGHT } from '../../../src/core/assets.js';
import { type Hex } from '../../../src/core/crypto.js';
import { paysCommitmentOf } from '../../../src/core/proposal-filing.js';
import { emptyDirectory } from '../../../src/midnight/seat-directory.js';
import { recordsHereServing } from '../../../src/testing/a-device-reads-only-what-a-test-serves.js';
import { holdersAdopting } from '../../../src/testing/account-holders-adopting.js';
import { registryWithTestPrivateForms, TEST_TOKEN } from '../../../src/testing/assets.js';
import { accountAddressFrom } from '../../../src/testing/branded-ids.js';
import { heldEntering } from '../../../src/testing/record-tree-double.js';
import { opensAs } from '../../../src/testing/sealed-records.js';
import { type ChainNotesView, deviceVaultHoldings, type PoolNote } from './device-vault-holdings.js';
import type { RoundOnChain } from './governed-call-builder.js';
import { type GovernedCallService, type RoundOnThePage } from './governed-call-on-device.js';
import type { ChainCall } from './hand-over.js';
import type { LegRaiseDoors } from './leg-raise-doors.js';
import { type MadeHereDoors, seams } from './made-here-stood-in.test-support.js';
import {
  type LegPaymentsOnTheWire,
  type RaiseDoors,
  type RaiseOrderOnTheWire,
  type RetryOrderOnTheWire
} from './payroll-run-on-device.js';
import { paymentsFitNotes } from './vault-builder.js';
import type { DirectoryHere } from './vault-page-doors.js';

/**
 * The company's directory and records as a read that names no seat and no proposal of the company's records gives
 * them: nobody is under a removal, so who raised a run holds nothing up here.
 */
export const nobodyLeaving = async (): Promise<DirectoryHere> => ({
  dir: emptyDirectory('acc_1'),
  holders: { ...holdersAdopting([]), account: accountAddressFrom('ac'.repeat(32)) },
  another: new Set(),
  at: () => null,
  leafOf: () => null,
  retiredOnChain: () => null,
  records: await heldEntering('acc_1')
});

/* The page's side, over a service and a worker that write down what they were asked, in order. */
export const material = { signingSecret: '11'.repeat(32), blinding: '22'.repeat(32), scope: '33'.repeat(32) };
/* The vault's private money, as this device's pool records it and the chain holds it. */
/* A token with both forms, which the fixture registry holds beside the product's own: what each leg here pays. */
export const TOKEN = TEST_TOKEN as Hex;
const ASSETS = registryWithTestPrivateForms();
export const note = (n: number, value: bigint): PoolNote => ({
  nonce: n.toString(16).padStart(64, '0') as Hex,
  token: ledgerTokenOf(TEST_TOKEN, 'shielded', ASSETS),
  value,
  createdIn: 'ee'.repeat(32) as Hex
});
export const committed = (n: PoolNote) => `c${n.nonce.slice(1)}`;
export const LEG: LegPaymentsOnTheWire = {
  asset: TOKEN,
  payments: [0, 1, 2].map(() => ({
    kind: 'shielded',
    token: ledgerTokenOf(TEST_TOKEN, 'shielded', ASSETS),
    amount: '10000'
  }))
};
export const PLENTY = [note(1, 1_000_000n)];
export const VAULT = '99'.repeat(32);
export const SALT = '66'.repeat(32);
/* The deadline every proposal opened here carries, in seconds, and the chain's time, in milliseconds, at it. */
const RAISE_BY = '2000';
export const AT_THE_DEADLINE = 2_000_000;
const ASSET_BLINDING = '55'.repeat(32);
/* What a proposal written down for `payments` commits to paying, as its filing carries it, under ORDER's vault, salt and asset blinding. */
export const paysFor = (payments: LegPaymentsOnTheWire['payments'], asset: string = TOKEN): string =>
  paysCommitmentOf({ vault: VAULT, asset, payments }, SALT, ASSET_BLINDING);

export const ORDER: RaiseOrderOnTheWire = {
  proposalId: 'prp_1',
  chainId: 'cc'.repeat(32),
  order: {
    circuit: 'propose',
    run: { root: '88'.repeat(32), payees: '3', opensAt: '1', closesAt: '2', vault: VAULT },
    half: {
      assetId: '44'.repeat(32),
      assetBlinding: ASSET_BLINDING,
      proposalSalt: SALT,
      changeAmount: '1',
      changeBatchDigest: '77'.repeat(32)
    },
    proposal: 'cc'.repeat(32)
  },
  pays: paysFor(LEG.payments)
};
/* The proposal written down for another set of payments than LEG's: its count of payees and its commitment follow them. */
export const orderPaying = (
  payments: LegPaymentsOnTheWire['payments'],
  asset: string = TOKEN
): RaiseOrderOnTheWire => ({
  ...ORDER,
  order: { ...ORDER.order, run: { ...ORDER.order.run, payees: String(payments.length) } },
  pays: paysFor(payments, asset)
});
/* A retry of the leg's second and third people, written down and not yet sent. */
export const RETRY_ORDER: RetryOrderOnTheWire = {
  ...ORDER,
  proposalId: 'prp_r',
  chainId: 'cd'.repeat(32),
  order: { ...ORDER.order, run: { ...ORDER.order.run, payees: '2' }, proposal: 'cd'.repeat(32) },
  indices: [1, 2],
  pays: paysFor(LEG.payments.slice(1))
};
export const round = (over: Partial<RoundOnThePage> = {}): RoundOnThePage => ({
  id: 'prp_1',
  chainId: 'cc'.repeat(32),
  status: 'open',
  ...over
});

/* The chain as this device's own sends leave it, never as the service answers: raised on a send, an approval counted per */
/* approval sent, closed by a withdrawal. A case whose chain holds what another device sent gives its own (`chainSays`). */
const aChainOfWhatWasSent = (closedBy: readonly string[] = ['cancel'], whileHeld: Partial<RoundOnChain> = {}) => {
  const held = new Map<string, { approvals: number; closed: boolean; mine: boolean }>();
  const of = (chainId: string) => held.get(String(chainId).toLowerCase());
  return {
    raised: (chainId: string) => {
      if (of(chainId) === undefined)
        held.set(String(chainId).toLowerCase(), { approvals: 0, closed: false, mine: false });
    },
    approved: (chainId: string, mine = false) => {
      const r = of(chainId);
      if (r !== undefined && !r.closed) {
        r.approvals += 1;
        r.mine ||= mine;
      }
    },
    withdrawn: (chainId: string) => {
      const r = of(chainId);
      if (r !== undefined) r.closed = true;
    },
    says: (served: RoundOnThePage): RoundOnChain => {
      const r = of(served.chainId);
      return r === undefined
        ? { held: 'never', approvals: 0, approvedHere: false }
        : r.closed
          ? { held: 'closed', approvals: 0, raisedAt: 1, closedBy: [...closedBy], approvedHere: r.mine }
          : { held: 'open', approvals: r.approvals, raisedAt: 1, approvedHere: r.mine, ...whileHeld };
    }
  };
};

/**
 * What this device makes a raise or a retry from, as fakes that log what they were asked in the shape the service's
 * routes once were. What is made from real records is the subject of `a-raise-is-made-from-the-companys-records.test.ts`.
 */
interface Leg {
  viewingKey: string;
  asset?: string;
  form?: LedgerForm;
}
interface MadeOver {
  legPayments?: (runId: string, body: Leg) => Promise<LegPaymentsOnTheWire>;
  raiseOrder?: (runId: string, body: Leg) => Promise<RaiseOrderOnTheWire>;
  retryPayments?: (runId: string, body: Leg & { indices: number[] }) => Promise<LegPaymentsOnTheWire>;
  retryOrder?: (runId: string, body: Leg & { proposalId: string }) => Promise<RetryOrderOnTheWire>;
}

export const aDevice = (
  over: Partial<GovernedCallService> &
    MadeOver & {
      standings?: RoundOnThePage[];
      buildFails?: Error;
      /** What the chain shows of the proposal the service last answered for; by default what this device's own calls left (`aChainOfWhatWasSent`). */
      chainSays?: (served: RoundOnThePage) => RoundOnChain;
      /** Rounds the chain already holds when the case starts, raised from another device, by identity on chain, with their approvals. */
      heldBefore?: Readonly<Record<string, number>>;
      /** What the chain also says of a round while it holds it (who raised it, a run's window), and the calls of the block that closed it. */
      whileHeld?: Partial<RoundOnChain>;
      closedBy?: readonly string[];
      /** The seat whose filing the opener believes; by default another seat's. */
      filedBy?: string;
      /** The deadline, in seconds, the opener reads from the proposal's signed record; by default `RAISE_BY`. */
      raiseBy?: string;
      pool?: PoolNote[];
      chainNotes?: string[];
      fitFails?: Error;
      /** What the vault holds publicly as the chain shows it; by default plenty of every token a case pays publicly. */
      publicBalances?: { token: string; amount: string }[];
      /** The pool as each check finds it, first check first; the last one stands for every later check. */
      poolAtCheck?: PoolNote[][];
      /**
       * Each finished call sent straight to the chain from the person's own wallet rather than through the service;
       * `no-wallet` names that path on a device that reaches no wallet.
       */
      straight?: true | 'no-wallet';
    } = {}
) => {
  const log: string[] = [];
  const standings = [...(over.standings ?? [])];
  let checks = 0;
  const poolNow = (): PoolNote[] =>
    over.poolAtCheck
      ? (over.poolAtCheck[Math.min(checks, over.poolAtCheck.length) - 1] ?? over.poolAtCheck[0]!)
      : (over.pool ?? PLENTY);
  const asked: Required<MadeOver> = {
    legPayments: async (runId, body) => {
      checks += 1;
      log.push(`made leg-payments ${runId} ${JSON.stringify(body)}`);
      return LEG;
    },
    raiseOrder: async (runId) => {
      log.push(`made order ${runId}`);
      return ORDER;
    },
    retryPayments: async (runId, body) => {
      checks += 1;
      log.push(`made retry-payments ${runId} ${JSON.stringify(body)}`);
      return { asset: LEG.asset, payments: body.indices.map((i) => LEG.payments[i]!) };
    },
    retryOrder: async (runId, body) => {
      log.push(`made retry-order ${runId} ${body.proposalId}`);
      return RETRY_ORDER;
    },
    ...Object.fromEntries(
      (['legPayments', 'raiseOrder', 'retryPayments', 'retryOrder'] as const)
        .filter((k) => over[k] !== undefined)
        .map((k) => [k, over[k]])
    )
  };
  const made: MadeHereDoors = {
    legPayments: (runId, viewingKey, which) => asked.legPayments(runId, { viewingKey, ...which }),
    raiseOrder: (runId, viewingKey, which) => asked.raiseOrder(runId, { viewingKey, ...which }),
    retryPayments: (runId, viewingKey, indices, which) =>
      asked.retryPayments(runId, { viewingKey, ...which, indices: [...indices] }),
    retryOrder: (runId, viewingKey, proposalId, which) => asked.retryOrder(runId, { viewingKey, ...which, proposalId })
  };
  /* The filing key each relay carried, kept apart from the log, which says what was relayed. */
  const filers: string[] = [];
  const served: GovernedCallService = {
    /* The service names the proposal it was asked to send, as the company's records name it. */
    send: async (id, body) => {
      filers.push(`send ${body.filer}`);
      log.push(`send ${id} ${body.tx} ${body.version}`);
      return round({ id, chainId: id === RETRY_ORDER.proposalId ? RETRY_ORDER.chainId : ORDER.chainId, txRef: 't1' });
    },
    callState: async (id) => {
      log.push(`state ${id}`);
      return { account: 'ac'.repeat(32), blockHash: 'b', accountState: 'AS', parameters: 'PP' };
    },
    approve: async (id, body) => {
      filers.push(`approve ${body.filer}`);
      log.push(`approve ${id} ${body.tx}`);
      return round();
    },
    cancel: async (id, { filer, ...body }) => {
      filers.push(`cancel ${filer}`);
      log.push(`cancel ${id} ${JSON.stringify(body)}`);
      return round({ status: 'cancelled' });
    },
    standing: async (id) => {
      log.push(`standing ${id}`);
      return standings.shift() ?? round();
    },
    ...over
  };
  /* This file's chain, moved only by the calls this device sent through the service, as each lands, and by another device before. */
  const onChain = aChainOfWhatWasSent(over.closedBy, over.whileHeld);
  for (const [chainId, approvals] of Object.entries(over.heldBefore ?? {})) {
    onChain.raised(chainId);
    for (let i = 0; i < approvals; i += 1) onChain.approved(chainId);
  }
  /* The proposal each answer of the service named, by its identity on chain: what this file's chain is read for. */
  const lastServed = new Map<string, RoundOnThePage>();
  const kept = <A extends unknown[]>(f: ((...a: A) => Promise<RoundOnThePage>) | undefined) =>
    f === undefined
      ? undefined
      : async (...a: A) => {
          const r = await f(...a);
          lastServed.set(String(r.chainId).toLowerCase(), r);
          return r;
        };
  /* The proposal each kind of call was last built for: what the chain takes when that call lands. */
  const proven = new Map<string, string>();
  /*
   * A call this device sent: the chain takes the proposal its proven transaction was built for, whatever identity the
   * service answers with.
   */
  const landing = <A extends unknown[]>(
    f: ((...a: A) => Promise<RoundOnThePage>) | undefined,
    circuit: string,
    lands: (chainId: string) => void
  ) =>
    f === undefined
      ? undefined
      : async (...a: A) => {
          const r = await f(...a);
          const built = proven.get(circuit);
          const body = a[1];
          const sentATx = typeof body === 'object' && body !== null && 'tx' in body && body.tx !== undefined;
          if (sentATx && built !== undefined) lands(built);
          return r;
        };
  const service: GovernedCallService = {
    /* The company's proposals, as a read of who is leaving asks for them: none is a removal here. */
    sealedProposals: async () => [],
    ...served,
    send: kept(landing(served.send, 'propose', (id) => onChain.raised(id)))!,
    approve: kept(landing(served.approve, 'approve', (id) => onChain.approved(id, true)))!,
    cancel: kept(landing(served.cancel, 'cancel', (id) => onChain.withdrawn(id))),
    ...(served.file === undefined ? {} : { file: kept(landing(served.file, 'propose', (id) => onChain.raised(id)))! }),
    standing: kept(served.standing)!
  };
  const chainSays = over.chainSays ?? onChain.says;
  const holdings = deviceVaultHoldings({
    chain: async (vault) => {
      log.push(`vault read ${vault}`);
      const publicBalances =
        over.publicBalances ??
        [TEST_TOKEN, NIGHT].map((asset) => ({
          token: ledgerTokenOf(asset, 'unshielded', ASSETS),
          amount: '1000000000'
        }));
      const view: ChainNotesView & { readonly publicBalances: readonly { token: string; amount: string }[] } = {
        onChain: true,
        notesFromThisBuild: true,
        notes: over.chainNotes ?? poolNow().map(committed),
        publicBalances
      };
      return view;
    },
    pool: async () => poolNow(),
    heldCommitmentOf: async (_vault, n) => committed(n),
    paymentsFit: async (notes, payments) => {
      if (over.fitFails) throw over.fitFails;
      return paymentsFitNotes({
        notes: notes.map((n) => ({
          nonce: n.nonce,
          token: n.token,
          value: n.value.toString(),
          createdIn: n.createdIn!
        })),
        payments: payments.map((p) => ({ token: p.token, amount: p.amount.toString() }))
      });
    }
  });
  seams.made = made;
  seams.opens = opensAs({ prp_1: 'cc'.repeat(32), prp_r: 'cd'.repeat(32) });
  seams.filedBy = over.filedBy ?? 'a7'.repeat(32);
  seams.raiseBy = 'raiseBy' in over ? over.raiseBy : RAISE_BY;
  const doors: RaiseDoors & Pick<LegRaiseDoors, 'records'> = {
    service,
    holdings,
    assets: ASSETS,
    /* The person's own wallet's read of this file's chain: what it shows of each round the service named. */
    records: recordsHereServing({
      roundsOnChain: async (ids: readonly string[]) =>
        Object.fromEntries(
          ids.map((id): [string, RoundOnChain] => {
            const r = lastServed.get(id.toLowerCase());
            return [
              id.toLowerCase(),
              r === undefined ? { held: 'never', approvals: 0, approvedHere: false } : chainSays(r)
            ];
          })
        ),
      directory: nobodyLeaving,
      proposals: async () => []
    }),
    builder: {
      governedCall: async (input) => {
        log.push(`build ${input.order.circuit} for ${input.account} on ${input.chain.accountState}`);
        proven.set(input.order.circuit, String((input.order as { proposal?: unknown }).proposal));
        if (JSON.stringify(input.material) !== JSON.stringify(material)) throw new Error("not this signer's material");
        if (over.buildFails) throw over.buildFails;
        return { tx: `TX-${input.order.circuit}` };
      }
    },
    material,
    accountId: 'acc_1',
    progress: (s) => log.push(`stage ${s}`),
    sleep: async () => undefined,
    waitMs: 3,
    everyMs: 1,
    ...(over.straight === undefined
      ? {}
      : {
          handOver:
            over.straight === 'no-wallet'
              ? { path: 'chain' as const }
              : {
                  path: 'chain' as const,
                  /* The person's own wallet: the chain takes the proposal the proven call was built for, as it does a relayed one. */
                  toChain: async (tx: string, call: ChainCall) => {
                    log.push(`to the chain ${call.kind} ${call.circuit} ${tx} on ${call.contract}`);
                    const built = proven.get(call.circuit);
                    if (built === undefined) return;
                    if (call.circuit === 'propose') onChain.raised(built);
                    if (call.circuit === 'approve') onChain.approved(built, true);
                    if (call.circuit === 'cancel') onChain.withdrawn(built);
                  }
                }
        })
  };
  return { log, doors, filers };
};
