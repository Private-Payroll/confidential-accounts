/** A chain that takes a governed call only through a device's transaction, and each person's wallet on a company there. */
import { identityFromSecret } from 'midnight-identity';
import { committeeKeyFor } from 'midnight-identity/profile/committee-key';
import type { AccountAddress, CompanyLabel } from 'midnight-identity/profile/company-label';
import { signDirectoryEntry } from 'midnight-identity/profile/records-key';
import { NO_ASSET } from 'vaults-core/core/assets.js';
import { type Hex, newSigningKeypair, signingPublicKeyOf } from 'vaults-core/core/crypto.js';
import { SimulatedLedger } from 'vaults-core/core/ledger.js';
import { newSeatBlinding, type SeatOpening } from 'vaults-core/core/seat-opening.js';
import { storedSignerLeaf } from 'vaults-core/core/signer-leaf.js';
import { MidnightCommitments } from 'vaults-core/midnight/commitments.js';
import { bodyField, bodyString } from 'vaults-core/testing/answer-body.js';
import { theWalletSendsTo } from 'vaults-web-shared/testing/the-persons-wallet-sends.js';

type CommitteeKey = ReturnType<typeof committeeKeyFor>;

/* ── the chain: every governed call is refused unless a device's transaction carries it ── */

export const ledger = new SimulatedLedger(MidnightCommitments);
/** Each signer's leaf on the simulated chain, by company and roster id: what the door acts as. */
export const leaves = new Map<string, Hex>();
export const sent: { circuit: string; signer: string }[] = [];
/** The circuit of the call this file's chain took that closed each proposal, by its identity on chain. */
export const closedWith = new Map<string, string>();
/* `<proposal> <signer>` for each signer the chain holds an approval of: the raise is its raiser's, and an approval is its approver's. */
export const counted = new Set<string>();
/* `<proposal> <signer>` for each raise the chain took: the seat whose withdraw key the proposal's hold carries. */
export const raisedBy = new Set<string>();
/** Whether a governed call is going through the door now, and (set by a case) whether a raise sent through it reaches no chain. */
export const theDoor = { open: false, raisesLandNowhere: false };
export const refusedHere: string[] = [];
const onlyThroughTheDoor =
  <A extends unknown[], R>(name: string, real: (...args: A) => Promise<R>) =>
  async (...args: A): Promise<R> => {
    if (!theDoor.open) {
      refusedHere.push(name);
      throw new Error('not a signer on this account');
    }
    return real(...args);
  };
ledger.propose = onlyThroughTheDoor('propose', ledger.propose.bind(ledger));
ledger.approve = onlyThroughTheDoor('approve', ledger.approve.bind(ledger));
ledger.removeSigner = onlyThroughTheDoor('removeSigner', ledger.removeSigner.bind(ledger));
ledger.setThreshold = onlyThroughTheDoor('setThreshold', ledger.setThreshold.bind(ledger));
ledger.setVaultThreshold = onlyThroughTheDoor('setVaultThreshold', ledger.setVaultThreshold.bind(ledger));
ledger.cancel = onlyThroughTheDoor('cancel', ledger.cancel.bind(ledger));
/** The same ledger, taking a call a device proved. */
const takesProvenCalls = Object.assign(ledger, {
  submitProvenCall: async (accountId: string, bytes: Uint8Array, circuit: string) => {
    const built: unknown = JSON.parse(Buffer.from(bytes).toString('utf8'));
    const signer = bodyString(built, 'signer');
    const o = bodyField(built, 'order');
    const handed = bodyString(o, 'circuit');
    if (handed !== circuit) throw new Error(`the door was told ${circuit} and handed ${handed}`);
    sent.push({ circuit, signer });
    const by = { signerId: signer, leaf: leaves.get(`${accountId} ${signer}`)! };
    const proposal = String(bodyField(o, 'proposal')).toLowerCase();
    /* A call that closed a proposal, kept once the chain took it: what this file's chain names as the call that closed it. */
    const closing = async <T>(call: Promise<T>): Promise<T> => {
      const done = await call;
      closedWith.set(proposal, handed);
      return done;
    };
    theDoor.open = true;
    try {
      if (handed === 'approve') {
        const done = await ledger.approve(accountId, bodyString(o, 'proposal'), by);
        counted.add(`${proposal} ${signer}`);
        return done;
      }
      if (handed === 'cancel') return await closing(ledger.cancel(accountId, bodyString(o, 'proposal'), by));
      if (handed === 'removeSignerAndSetThreshold') {
        return await closing(
          ledger.removeSigner(
            accountId,
            bodyString(o, 'leaf'),
            bodyString(o, 'retirement'),
            bodyString(o, 'proposal'),
            by
          )
        );
      }
      if (handed === 'setThreshold')
        return await closing(
          ledger.setThreshold(accountId, Number(bodyField(o, 'threshold')), bodyString(o, 'proposal'), by)
        );
      if (handed === 'setVaultThreshold') {
        return await closing(
          ledger.setVaultThreshold(
            accountId,
            bodyString(o, 'vault'),
            Number(bodyField(o, 'threshold')),
            bodyString(o, 'proposal'),
            by
          )
        );
      }
      /* A raise the chain did not take: the transaction lands nowhere, though the door answered. */
      if (handed === 'propose' && theDoor.raisesLandNowhere)
        return { ref: `tx_nowhere_${sent.length}`, at: new Date().toISOString() };
      const g = bodyField(o, 'governance');
      if (handed === 'propose' && g !== undefined) {
        const kind = bodyField(g, 'kind');
        const payload =
          kind === 'add-signer'
            ? MidnightCommitments.signerInvitePayload(bodyString(g, 'address'), bodyString(g, 'scope'), 0)
            : kind === 'vault-threshold'
              ? MidnightCommitments.vaultThresholdPayload(bodyString(g, 'vault'), Number(bodyField(g, 'threshold')))
              : MidnightCommitments.signerThresholdPayload(Number(bodyField(g, 'threshold')));
        const half = bodyField(o, 'half');
        const raised = await ledger.propose(
          accountId,
          payload,
          {
            asset: NO_ASSET,
            amount: 0n,
            batchDigest: bodyString(half, 'changeBatchDigest'),
            salt: bodyString(half, 'proposalSalt')
          },
          by,
          MidnightCommitments.noVault()
        );
        counted.add(`${proposal} ${signer}`);
        raisedBy.add(`${proposal} ${signer}`);
        return raised;
      }
      throw new Error(`this door does not carry ${handed}`);
    } finally {
      theDoor.open = false;
    }
  }
});

/* ── who holds each company's account, as the chain answers the server and each wallet ── */

export const holding = new Map<string, { committee: CommitteeKey[]; seats: Set<string> }>();
export const holds = (company: string, wallet: Wallet) => {
  const h = holding.get(company) ?? { committee: [], seats: new Set<string>() };
  h.committee.push(wallet.committeeKey);
  h.seats.add(wallet.seat);
  holding.set(company, h);
};

/** One person's wallet on one company: its committee key, the records key it attests, its seat and its entry. */
export interface Wallet {
  readonly identity: ReturnType<typeof identityFromSecret>;
  readonly companyKey: Uint8Array;
  readonly committeeKey: CommitteeKey;
  readonly seat: string;
  readonly signing: { secret: Hex; publicKey: Hex };
  /** The blinding the person's device makes their leaf with - the hash of their wallet key under `salt`: their seat is that leaf, as the chain holds it. */
  readonly blinding: Hex;
  readonly salt: Hex;
  /** What their seat's leaf is made from, which their directory entry carries. */
  readonly opening: SeatOpening;
}
export const walletOf = (
  n: number,
  label: CompanyLabel,
  signingSecret?: Hex,
  made?: { seat: string; opening: SeatOpening },
  scope: string = MidnightCommitments.allVaults().toLowerCase()
): Wallet => {
  const identity = identityFromSecret(new Uint8Array(32).fill(n));
  const secret = signingSecret ?? newSigningKeypair().secret;
  const committeeKey = committeeKeyFor(identity, label);
  const { salt, blinding } =
    made === undefined
      ? newSeatBlinding(committeeKey)
      : { salt: made.opening.salt as Hex, blinding: made.opening.blinding as Hex };
  const opening = made?.opening ?? {
    publicKey: MidnightCommitments.signerPublicKey(secret).toLowerCase(),
    scope,
    blinding,
    walletKey: { tag: 'schnorr', value: committeeKey.value },
    salt
  };
  return {
    identity,
    companyKey: new Uint8Array(32).fill(100 + n),
    committeeKey,
    seat: (
      made?.seat ?? storedSignerLeaf({ signingSecret: secret, blinding, scope: scope as Hex }, MidnightCommitments)
    ).toLowerCase(),
    signing: { secret, publicKey: signingPublicKeyOf(secret) },
    blinding,
    salt,
    opening
  };
};
export const entryOf = (w: Wallet, label: CompanyLabel, account: AccountAddress) =>
  signDirectoryEntry(w.identity, label, account, w.companyKey, w.signing.publicKey, w.seat);

/** The person's own wallet over this file's chain: each call it is handed goes to `company`'s account there. */
export const sentByTheWalletOf = (company: string) => theWalletSendsTo(company, takesProvenCalls.submitProvenCall);
