/** A company's proposals kept in memory for a test of a vault's start: filed as the service checks a filing, raised by the
 * person's own wallet, and entered. Every call is logged in order. */
import type { Hex } from 'vaults-core/core/crypto.js';
import { signingPublicKeyOf } from 'vaults-core/core/crypto.js';
import { NothingWasSent } from 'vaults-core/core/nothing-was-sent.js';
import { proposalFilingRefusal } from 'vaults-core/core/proposal-filing.js';
import type { Role, SealedProposal } from 'vaults-core/core/types.js';
import { kindKeyOf } from 'vaults-core/midnight/records-held.js';
import { bodyString } from 'vaults-core/testing/answer-body.js';

import type { RoundOnThePage } from './governed-call-on-device.js';
import { type Filed, FiledNotEntered } from './record-entered-here.js';
import { enteringInto } from './testing/records-entered.js';
import type { VaultStartProposals } from './vault-doors.js';
import { standIn } from './vault-operation.test-support.js';
import type { DirectoryHere } from './vault-page-doors.js';

export interface ProposalsKeptInATest {
  readonly doors: VaultStartProposals;
  /** The company's proposals as the service keeps them, in filing order. */
  readonly kept: SealedProposal[];
  /** Each call, in order: `file`, `raise <id>`, `entered <id>`, `not entered <id>`, `carried <id>`, `not carried <id>`, `withdrawn <id>`, `not withdrawn <id>`, `told <id>`. */
  readonly log: string[];
  /** What each raise that reached the chain carried, by proposal. */
  readonly raised: Map<string, string>;
  /** The person's own wallet sending a raise, which reaches the chain for the newest proposal kept and not raised yet. */
  readonly takesRaise: (tx: string) => Promise<void>;
  /** The body of each filing, as the service was handed it. */
  readonly bodies: Record<string, unknown>[];
}

/** One seat's view, filing under `signingSecret` with `role`: `failSend` refuses a raise before the chain is handed it,
 * `failEnter` that many entries, `onRaise` hears each raise, and `notBelieved` makes the seat one this device refuses. */
export const proposalsKeptInATest = (over: {
  readonly signingSecret: Hex;
  readonly role?: Role | null;
  readonly accountId?: string;
  readonly viewingKey?: Hex;
  readonly failSend?: boolean;
  readonly failEnter?: boolean | number;
  readonly kept?: SealedProposal[];
  readonly onRaise?: (chainId: string) => void;
  /** The service refuses to write a carried-out proposal down. */
  readonly failCarried?: boolean;
  /** Why this device does not believe the seat: its wallet never attested its records key, or the chain does not hold it. */
  readonly notBelieved?: 'unattested' | 'not-on-the-chain';
}): ProposalsKeptInATest => {
  const accountId = over.accountId ?? 'acc_1';
  const kept: SealedProposal[] = over.kept ?? [];
  const log: string[] = [];
  const raised = new Map<string, string>();
  const bodies: Record<string, unknown>[] = [];
  let entryRefusals = typeof over.failEnter === 'number' ? over.failEnter : over.failEnter === true ? Infinity : 0;
  const round = (p: SealedProposal): RoundOnThePage => ({
    id: p.id,
    chainId: p.chainId,
    status: p.status,
    approvalCount: 0
  });
  /* The directory as this seat's device believes it: its own seat, and every proposal asked for with none anchored yet. */
  const here = standIn<DirectoryHere>({
    dir: {
      company: accountId,
      seats: [
        {
          seat: 'ada',
          signingKey: signingPublicKeyOf(over.signingSecret),
          role: over.role === undefined ? 'admin' : over.role,
          retired: null
        }
      ]
    },
    another: new Set(over.notBelieved === 'unattested' ? ['ada'] : []),
    holders: { seats: over.notBelieved === 'not-on-the-chain' ? [] : ['ada'] },
    records: {
      asked: { records: new Set<string>(), kinds: new Set([kindKeyOf({ store: 'proposal', kind: 'proposal' })]) },
      history: new Map(),
      notYetAnchored: [],
      stopped: null
    }
  });
  const doors: VaultStartProposals = {
    accountId,
    companyKeys: over.viewingKey ?? ('44'.repeat(32) as Hex),
    signingSecret: over.signingSecret,
    directory: async () => here,
    entered: enteringInto(async (filed: readonly Filed[]) => {
      for (const f of filed) {
        const id = bodyString(f, 'id');
        if (entryRefusals > 0) {
          entryRefusals -= 1;
          log.push(`not entered ${id}`);
          throw new FiledNotEntered('the service did not keep the entry');
        }
        log.push(`entered ${id}`);
      }
    }),
    service: {
      callState: async () => ({ account: 'ac'.repeat(32), blockHash: 'bh', accountState: 'as', parameters: 'pp' }),
      sealedProposals: async () => [...kept],
      /* The service's own read of the chain: a raise it is told of while the chain holds it is written down as raised. */
      standing: async (id) => {
        const i = kept.findIndex((p) => p.id === id);
        if (i < 0) throw new Error('no such proposal');
        if (raised.has(id) && kept[i]!.status === 'open') kept[i] = { ...kept[i]!, raisedAt: 'read' };
        log.push(`told ${id}`);
        return round(kept[i]!);
      },
      file: async (company, body) => {
        bodies.push({ ...body });
        const why = proposalFilingRefusal(company, body.proposal);
        if (why !== null)
          throw new NothingWasSent(
            `this is not a proposal this company can write down: ${why}. Nothing was written down or sent.`
          );
        const f = body.proposal;
        const rec: SealedProposal = {
          id: f.id,
          accountId: company,
          status: 'open',
          createdAt: f.createdAt,
          digest: f.digest,
          chainId: f.chainId,
          approvalCount: 0,
          keyEpoch: f.keyEpoch,
          sealed: f.sealed,
          filedBy: { publicKey: f.filedBy.publicKey, signature: f.filedBy.signature }
        };
        kept.push(rec);
        log.push('file');
        return round(rec);
      },
      cancel: async (id, body) => {
        const i = kept.findIndex((p) => p.id === id);
        if (
          i < 0 ||
          (kept[i]!.status !== 'open' && kept[i]!.status !== 'approved') ||
          body.filer !== signingPublicKeyOf(over.signingSecret).toLowerCase()
        ) {
          log.push(`not withdrawn ${id}`);
          throw new NothingWasSent('this proposal is not one open for this seat to withdraw. Nothing was withdrawn.');
        }
        kept[i] = { ...kept[i]!, status: 'cancelled' };
        log.push(`withdrawn ${id}`);
        return round(kept[i]!);
      }
    },
    carried: async (id, body) => {
      if (body.filer !== signingPublicKeyOf(over.signingSecret).toLowerCase() || !/^[0-9a-f]{64}$/u.test(body.vault)) {
        log.push(`not carried ${id}`);
        throw new Error("this request does not carry this seat's filing key and the vault");
      }
      const i = kept.findIndex((p) => p.id === id);
      if (i >= 0 && raised.has(id) && kept[i]!.raisedAt === undefined) {
        log.push(`not carried ${id}`);
        throw new Error('the service has no record of this adoption being raised, so it does not mark it done');
      }
      if (over.failCarried === true || i < 0) {
        log.push(`not carried ${id}`);
        throw new Error('the chain did not answer, so whether it carried this proposal out is not known');
      }
      kept[i] = { ...kept[i]!, status: 'executed' };
      log.push(`carried ${id}`);
    }
  };
  const takesRaise = async (tx: string): Promise<void> => {
    if (over.failSend === true) throw new NothingWasSent('the chain could not be asked. Nothing was sent.');
    const rec = [...kept].reverse().find((p) => p.status === 'open' && !raised.has(p.id));
    if (rec === undefined) throw new Error('the wallet sent a raise of a proposal nobody wrote down');
    log.push(`raise ${rec.id}`);
    raised.set(rec.id, tx);
    over.onRaise?.(rec.chainId);
  };
  return { doors, kept, log, raised, bodies, takesRaise };
};
