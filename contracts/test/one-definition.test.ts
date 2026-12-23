/** Every rule both the contract and the client compute is registered here against the compiled contract: a `mirrored`
 * entry pins the client's adapter (arguments, order, encoding) to the circuit, and an unregistered pure circuit fails. */
import { fromHex, toHex } from 'vaults-core/core/crypto.js';
import { SimulatedCommitments } from 'vaults-core/core/ledger.js';
import { MidnightCommitments } from 'vaults-core/midnight/commitments.js';
import { sealingKeyPairOf } from 'vaults-core/midnight/on-chain-seal.js';
import { payoutLeafOf, sumTreeOfLeaves } from 'vaults-core/midnight/payout-tree.js';
import { adoptionRoundOf, digestOfHex, secretRunOf, secretRunProposalOf } from 'vaults-core/midnight/vault-start.js';
import { TEST_TOKEN } from 'vaults-core/testing/assets.js';
import { describe, expect, it } from 'vitest';

import { pureCircuits } from '../managed/contract/index.js';
import { pureCircuits as vaultCircuits } from '../managed-vault/contract/index.js';

const bytes = (n: number): Uint8Array => Uint8Array.from({ length: 32 }, (_, i) => (i + n) & 0xff);
const hex = (b: Uint8Array) => toHex(b);

const PK = bytes(1);
/* A signer's own 32-byte secret, which is what `signerPublicKey` hashes. */
const SIGNING_SECRET = bytes(3);
const BLINDING = bytes(2);
const LEAF = bytes(4);
const VAULT = bytes(5);
const BATCH = bytes(6);
const SALT = bytes(7);
const PAYLOAD = bytes(8);
const ASSET_KEY = bytes(9);
/* A run's payout-tree root. */
const ROOT = bytes(10);
/* The digest of a retirement a removal carries. */
const RETIREMENT = bytes(11);
/* A token, as the 64 hex characters `core/assets.ts` names it by, and its 32 bytes. */
const TOKEN = TEST_TOKEN;
const TOKEN_BYTES = Uint8Array.from(Buffer.from(TOKEN, 'hex'));

/** Every exported pure circuit: `mirrored` where the client has a call site that must agree, `contractOnly` with the
 * reason where the client never recomputes it, a claim that no second copy exists. */
type Entry =
  | { circuit: string; mirrored: () => { fromContract: string; fromClient: string } }
  | { circuit: string; contractOnly: string };

const SCHEMES: Entry[] = [
  {
    circuit: 'signerLeaf',
    mirrored: () => ({
      /* The scope is passed on both sides, so two defaults that happen to match cannot make this agree. */
      fromContract: hex(pureCircuits.signerLeaf(PK, BLINDING, pureCircuits.allVaults())),
      fromClient: MidnightCommitments.signerLeaf(hex(PK), hex(BLINDING), MidnightCommitments.allVaults())
    })
  },
  {
    circuit: 'assetKeyOf',
    mirrored: () => ({
      fromContract: hex(pureCircuits.assetKeyOf(TOKEN_BYTES, BLINDING)),
      fromClient: MidnightCommitments.assetKey(TOKEN, hex(BLINDING))
    })
  },
  {
    /* Mirrored: `propose` is checked against what the chain recorded and `movements` holds this value, so the client
     * computes it. */
    circuit: 'changeCommitmentOf',
    mirrored: () => ({
      fromContract: hex(pureCircuits.changeCommitmentOf(ASSET_KEY, 20_000n, BATCH, SALT)),
      fromClient: MidnightCommitments.changeCommitment(hex(ASSET_KEY), 20_000n, hex(BATCH), hex(SALT))
    })
  },
  {
    /* The client must compute a proposal's id to approve it: a second derivation would spend an approval, and a fee,
     * on an id the contract does not hold. */
    circuit: 'proposalIdOf',
    mirrored: () => ({
      /* The vault is passed on both sides, so the `noVault()` defaults cannot make this agree by coincidence. */
      fromContract: hex(pureCircuits.proposalIdOf(PAYLOAD, pureCircuits.noVault(), SALT)),
      fromClient: MidnightCommitments.proposalId(hex(PAYLOAD), hex(SALT), MidnightCommitments.noVault())
    })
  },
  {
    circuit: 'slotOf',
    contractOnly:
      "the slot is DERIVED inside the circuit from the membership path's own left/right " +
      'flags, so a caller cannot supply one and the client never computes one. It is pinned ' +
      "against the runtime's own indexing in signer-governance.test.ts, which is a check " +
      'that the derivation is right — not a second implementation of it.'
  },
  {
    circuit: 'vacantSlot',
    contractOnly:
      'a fixed marker a removal writes into the slot it frees. The client does not RECOMPUTE ' +
      'it — witnesses.ts reads it straight off pureCircuits, because a copy of this constant ' +
      'in TypeScript is a shared value written twice.'
  },
  {
    /* One adapter, `packages/core/src/midnight/commitments.ts`, makes a signer's leaf for every writer; mirrored, so its arguments
     * and encoding are held. */
    circuit: 'signerPublicKey',
    mirrored: () => ({
      fromContract: hex(pureCircuits.signerPublicKey(SIGNING_SECRET)),
      fromClient: MidnightCommitments.signerPublicKey(hex(SIGNING_SECRET))
    })
  },
  {
    /* The Midnight adapter must equal the circuit (here) and the simulated scheme must not (the last tests of this file).
     * The invitation binds the invited address's commitment, the seat's rights and its threshold, all carried through. */
    circuit: 'signerInvitePayload',
    mirrored: () => ({
      fromContract: hex(pureCircuits.signerInvitePayload(LEAF, PAYLOAD, 3n)),
      fromClient: MidnightCommitments.signerInvitePayload(hex(LEAF), hex(PAYLOAD), 3)
    })
  },
  {
    /* The commitment an inviter makes to the invited address's coin public key: the payload above names it. */
    circuit: 'inviteAddressOf',
    mirrored: () => ({
      fromContract: hex(pureCircuits.inviteAddressOf(PK, SALT)),
      fromClient: MidnightCommitments.inviteAddressOf(hex(PK), hex(SALT))
    })
  },
  {
    /* The coin public key a wallet's coin secret key makes, as the ledger does in a shielded address: an invitee's seat
     * is refused unless it is the key the inviter committed to. */
    circuit: 'coinPublicKeyOf',
    mirrored: () => ({
      fromContract: hex(pureCircuits.coinPublicKeyOf(SIGNING_SECRET)),
      fromClient: MidnightCommitments.coinPublicKeyOf(hex(SIGNING_SECRET))
    })
  },
  {
    /* `contractOnly`: `packages/core/src/midnight/commitments.ts` reads both off `pureCircuits`. The simulated scheme holds its own
     * values, which must stay apart from these, not agree. */
    circuit: 'allVaults',
    contractOnly:
      'the scope every signer carries unless narrowed. midnight/commitments.ts reads it off ' +
      'pureCircuits rather than recomputing it; core/ledger.ts holds a deliberately separate ' +
      'simulated sentinel.'
  },
  {
    circuit: 'noVault',
    contractOnly:
      "the scope a proposal names when it concerns no vault — governance and the account's " +
      'own ledger. Same arrangement as allVaults: read off pureCircuits on the Midnight side, ' +
      'a deliberately separate sentinel in the simulation.'
  },
  {
    /* The client builds the tree the signers approve and the contract recomputes each leaf as it is claimed: two
     * derivations would approve a payroll that then pays nobody. */
    circuit: 'payoutLeaf',
    mirrored: () => ({
      fromContract: hex(pureCircuits.payoutLeaf(PAYLOAD, SALT)),
      fromClient: payoutLeafOf({ details: hex(PAYLOAD), nonce: hex(SALT) })
    })
  },
  {
    /* `contractOnly`: `packages/core/src/midnight/run-status.ts` takes this circuit as an argument and never reimplements it;
     * `run-status.test.ts` pins its answers against a real run. */
    circuit: 'paidMovementOf',
    contractOnly:
      'the client calls this circuit rather than deriving the value; run-status.ts takes it as ' +
      'an argument and never reimplements it.'
  },
  {
    /* Bound into the proposal id, so a claim proves the root and the payee count are the approved ones. */
    /* Mirrored: `MidnightCommitments.runPayload` is one line calling this circuit and must stay so, since a second
     * derivation is a proposal id no payment can match. */
    circuit: 'runPayload',
    mirrored: () => ({
      fromContract: hex(pureCircuits.runPayload(ROOT, 5n, 1_800_000_000n, 1_800_604_800n, 3n)),
      fromClient: MidnightCommitments.runPayload(hex(ROOT), 5n, 1_800_000_000n, 1_800_604_800n, 3n)
    })
  },
  {
    /* The circuit is `setThresholdPayload` and the scheme's method `signerThresholdPayload`. The literals are written out
     * (`3n` against `3`) so the adapter's `BigInt()` is what is checked. */
    circuit: 'setThresholdPayload',
    mirrored: () => ({
      fromContract: hex(pureCircuits.setThresholdPayload(3n)),
      fromClient: MidnightCommitments.signerThresholdPayload(3)
    })
  },
  {
    /* Mirrored against the scheme's `vaultThresholdPayload`: the client raises a vault threshold round, so its payload
     * must be this circuit's. */
    circuit: 'setVaultThresholdPayload',
    mirrored: () => ({
      fromContract: hex(pureCircuits.setVaultThresholdPayload(VAULT, 2n)),
      fromClient: MidnightCommitments.vaultThresholdPayload(hex(VAULT), 2)
    })
  },
  {
    /* The client name is `signerRemovePayload`; the circuit's is this. */
    circuit: 'removeAndSetThresholdPayload',
    mirrored: () => ({
      fromContract: hex(pureCircuits.removeAndSetThresholdPayload(LEAF, 2n, RETIREMENT)),
      fromClient: MidnightCommitments.signerRemovePayload(hex(LEAF), 2, hex(RETIREMENT))
    })
  },
  {
    /* `contractOnly`: the device makes an adoption round with this circuit itself (`adoptionRoundOf`, `governancePayloadOf`),
     * and no scheme member derives it; the test of a vault's start below checks it. */
    circuit: 'adoptVaultPayload',
    contractOnly:
      'NO METHOD ON EITHER SCHEME DERIVES THIS, and that is read rather than grepped: the ' +
      'reverse ratchet below maps every member of both CommitmentScheme objects to a circuit, ' +
      'and nothing maps here. The product raises its adopt round from the device with this ' +
      'circuit itself, never through a scheme; the day the account service writes one down, ' +
      'mirror it the way the four governance payloads above are mirrored.'
  },
  {
    /* `contractOnly`: a vault change is claimed by its vault, which passes the salt back in, so a second derivation
     * would raise rounds the vault cannot complete. */
    circuit: 'vaultChangePayload',
    contractOnly:
      'NO METHOD ON EITHER SCHEME DERIVES THIS, read by the reverse ratchet below rather ' +
      'than asserted by hand. A vault change is claimed by its vault from the salt, so ' +
      'a second derivation here produces rounds that can never be run: mirror it instead, ' +
      'and the ratchet will refuse until you do.'
  },
  {
    circuit: 'companyWide',
    contractOnly:
      'a fixed marker naming a company-wide decision, which setVaultThreshold refuses. No ' +
      'client derives it; the day one does, it reads it off pureCircuits as it does noVault.'
  },
  {
    circuit: 'withdrawSecretOf',
    contractOnly:
      'the device works it out in contracts/src/witnesses.ts by calling this circuit off ' +
      'pureCircuits, so there is no second derivation in TypeScript to drift from it.'
  },
  {
    circuit: 'withdrawKeyOf',
    contractOnly:
      'the same as withdrawSecretOf: witnesses.ts calls this circuit off pureCircuits, and ' +
      'cancel recomputes it inside the proof. No TypeScript copy exists.'
  },
  {
    circuit: 'helperKeyOf',
    contractOnly:
      "a helper's key hash, which the signers' grant names and the raise checks inside the proof; no TypeScript copy exists."
  },
  {
    circuit: 'grantSecretHashOf',
    contractOnly:
      "the hash of a grant's secret, which the signers' terms name and the raise checks inside the proof; a device that makes a grant reads it off pureCircuits."
  },
  {
    circuit: 'grantKeyOf',
    contractOnly:
      'where the account keeps a grant, derived inside grantHelper, raiseRunByGrant and revokeGrant; no TypeScript copy exists.'
  },
  {
    circuit: 'grantRunKeyOf',
    contractOnly:
      'where a grant keeps the id of its last run, derived inside the grant circuits; no TypeScript copy exists.'
  },
  {
    circuit: 'grantTermsOf',
    contractOnly:
      "the commitment to a grant's terms the signers approve; a device that raises a grant reads it off pureCircuits."
  },
  {
    circuit: 'grantRecordOf',
    contractOnly:
      'what the account keeps for a grant, written by grantHelper and opened by the raise; no TypeScript copy exists.'
  },
  {
    circuit: 'grantHelperPayload',
    contractOnly: "the payload a grant's governance proposal binds; a device that raises one reads it off pureCircuits."
  },
  {
    circuit: 'approvedPayeeOf',
    contractOnly:
      "an approved payee's leaf, kind and recipient, which a device that builds the approved tree reads off pureCircuits."
  },
  {
    circuit: 'grantNonceOf',
    contractOnly:
      "a grant run's nonce for one payee in a period, derived inside raiseRunByGrant; a helper's device reads it off pureCircuits to build the run's tree."
  },
  {
    circuit: 'companyLabelKey',
    contractOnly:
      'the key the constructor writes the company label under, derived inside the contract ' +
      'and never taken from a caller. Nothing in the product reads the label yet.'
  },
  {
    circuit: 'batchLeafOf',
    contractOnly:
      "the leaf a batch of up to four payees makes in a run's sum tree, under its own tag. " +
      'Whoever builds a run over batches calls this circuit off pureCircuits; no TypeScript copy exists.'
  },
  {
    circuit: 'paidOnceOf',
    contractOnly:
      'the value the account records for the person and month a nonce stands for. The client ' +
      'calls it off pureCircuits (payout-tree.ts, ledger.ts) and never derives it a second way.'
  },
  {
    circuit: 'isNonceSecretShape',
    contractOnly:
      'whether a key fits the field, so a link to it can be masked and opened again; sealToSeat and ' +
      'rotateCompanyKeys check it inside the proof, and a device reads it off pureCircuits.'
  },
  {
    circuit: 'sealedEarlierOf',
    contractOnly:
      'the previous pay key masked by the new one; rotateCompanyKeys writes it inside the proof, and ' +
      'no TypeScript copy exists.'
  },
  {
    circuit: 'earlierSecretOf',
    contractOnly:
      'opens a masked link with the newer key; a device walks back through the epochs by calling this ' +
      'circuit off pureCircuits and has no TypeScript copy.'
  },
  {
    circuit: 'payKeyCommitmentOf',
    contractOnly:
      'the commitment every device checks its unsealed key against; pay-key-commitment.ts calls this ' +
      'circuit off pureCircuits and has no TypeScript copy.'
  },
  {
    circuit: 'anchorKey',
    contractOnly:
      "where the company's record anchor sits in signerRoles, derived inside the contract and " +
      'never taken from a caller; only anchor writes it. key-collisions.test.ts pins it apart.'
  },
  {
    circuit: 'anchorHeadOf',
    contractOnly:
      'the head one batch of records moves the anchor to, from the head before it. anchor computes ' +
      "it inside the proof, and whoever folds the company's records calls this circuit off " +
      'pureCircuits; no TypeScript copy exists.'
  },
  {
    circuit: 'anchorHeldOf',
    contractOnly:
      'what one anchor call folds into the head: the batch, who held the account as it was judged, ' +
      "and the anchoring seat's tag. anchor computes it inside the proof, and whoever folds the " +
      "company's records calls this circuit off pureCircuits in the worker; no TypeScript copy exists."
  },
  {
    circuit: 'anchorSeatKey',
    contractOnly:
      'where the tag of the seat that moved the record anchor last sits in signerRoles, derived inside ' +
      'the contract; only anchor and recoverAnchor write it. key-collisions.test.ts pins it apart.'
  },
  {
    circuit: 'anchorTagOf',
    contractOnly:
      "the tag one seat anchors under in one account, from its key and its leaf's blinding. anchor " +
      'and recoverAnchor work it out inside the proof from the seat they prove, and a member maps a ' +
      'tag to a seat by calling this circuit off pureCircuits; no TypeScript copy exists.'
  },
  {
    circuit: 'anchorRecoveredOf',
    contractOnly:
      'what one recovery folds into the head, under its own tag: as anchorHeldOf, with the head it ' +
      "resumes from. recoverAnchor computes it inside the proof, and whoever folds the company's " +
      'records calls this circuit off pureCircuits; no TypeScript copy exists.'
  },
  {
    circuit: 'recoverAnchorPayload',
    contractOnly:
      'what signers approve to recover the record anchor from a head their devices checked; the ' +
      'raising device calls this circuit off pureCircuits, and recoverAnchor checks the proposal ' +
      'against it; no TypeScript copy exists.'
  },
  {
    circuit: 'lastRecoveryKey',
    contractOnly:
      'where the head the latest recovery carried out wrote sits in signerRoles, derived inside the ' +
      'contract; only recoverAnchor writes it. key-collisions.test.ts pins it apart.'
  },
  {
    circuit: 'assetBlindingOf',
    contractOnly:
      "a company's fixed asset blinding, from its first pay key; commitments.ts calls this circuit off " +
      'pureCircuits and has no TypeScript copy.'
  },
  {
    circuit: 'governanceLife',
    contractOnly:
      'how long a change to the company may stay open; proposal-filing.ts holds the same number and a test ' +
      'pins it to this circuit.'
  },
  {
    circuit: 'brakeLimit',
    contractOnly: 'the longest a pull of the brake or an extension of it lasts; read only inside the contract.'
  },
  {
    circuit: 'runIdOf',
    contractOnly:
      "a run's proposal identity from the terms it was raised with; the device charging a run calls this circuit " +
      'off pureCircuits and has no TypeScript copy.'
  },
  {
    circuit: 'changedMovementOf',
    contractOnly: "a vault change's mark in movements; written only inside approveVaultChange's proof."
  },
  {
    circuit: 'setBrakePayload',
    contractOnly:
      'the payload of a change to the brake; setBrake recomputes it inside the proof, and no client builds one.'
  },
  {
    circuit: 'totalBlindingOf',
    contractOnly:
      "the blinding every period's and leg's total is written under; derived inside clearRun, and by the charging " +
      'device off pureCircuits to open a stored total.'
  },
  {
    circuit: 'runWindowCap',
    contractOnly: "how long after its raise a run's payment window may close; read only inside the contract."
  },
  {
    circuit: 'vaultBarOf',
    contractOnly:
      "the approvals a vault's runs need at least: its own threshold, or the account's when it has " +
      'none. thresholdFor computes it inside the proof; no TypeScript copy exists.'
  },
  {
    circuit: 'runSavable',
    contractOnly:
      'whether approvals from the seats now held can still bring a run to its bar; closeDeadProposal computes it inside ' +
      'the proof, through runApprovalsNeeded; no TypeScript copy exists.'
  },
  {
    circuit: 'runApprovalsNeeded',
    contractOnly:
      'the approvals a run needs before a vault pays or charges it, removals since it was raised ' +
      'included. requireApprovedForVault computes it inside the proof, and vouchingRunsIn calls this ' +
      'circuit off pureCircuits; no TypeScript copy exists.'
  },
  {
    circuit: 'periodTotalTag',
    contractOnly:
      "the tag a period's running total is committed under; periodTotalOf and clearRun take it from " +
      'this circuit, and no client spells it.'
  },
  {
    circuit: 'legTakenTag',
    contractOnly:
      "the tag what a charged leg's retries have taken is committed under, so it never shows as equal " +
      "to a period's total of the same amount; legTakenOf and clearRun take it from this circuit."
  },
  {
    circuit: 'legTakenOf',
    contractOnly:
      "what a charged leg's retries have taken, committed under the leg's period's blinding. clearRun " +
      'commits it inside the proof, and whoever opens it calls this circuit off pureCircuits; no ' +
      'TypeScript copy exists.'
  },
  {
    circuit: 'retrySaltOf',
    contractOnly:
      "a retry's salt, binding its leg's root into the id its signers approve. clearRun recomputes " +
      'it inside the proof, and whoever raises a retry calls this circuit off pureCircuits; no ' +
      'TypeScript copy exists.'
  },
  {
    circuit: 'companyWideDetailsOf',
    contractOnly:
      "binds a company-wide run's leaf to the vault paying it; the account computes it inside " +
      'recordPaymentFromVault. No client builds a company-wide run yet.'
  },
  {
    circuit: 'payKeyPayload',
    contractOnly:
      'what signers approve to move the account to a new pay key; rotateCompanyKeys recomputes it inside ' +
      'the proof.'
  },
  {
    /* The client builds a run's sum tree and the account walks one payee's path up it at every payment: this pins that
     * the client's root is the root the contract's own walk reaches. */
    circuit: 'sumPathRoot',
    mirrored: () => {
      const leaves = [PAYLOAD, SALT, ROOT].map(hex);
      const tree = sumTreeOfLeaves(leaves, [3n, 5n, 7n], hex(PAYLOAD));
      return {
        fromContract: hex(pureCircuits.sumPathRoot(SALT, 5n, tree.pathFor(1), PAYLOAD)),
        fromClient: tree.root
      };
    }
  },
  {
    circuit: 'sumLeafNode',
    contractOnly:
      'a payee node of the sum tree; payout-tree.ts calls this circuit off pureCircuits, and sumPathRoot is pinned above.'
  },
  {
    circuit: 'sumInnerNode',
    contractOnly:
      'an inner node of the sum tree; payout-tree.ts calls this circuit off pureCircuits, and sumPathRoot is pinned above.'
  },
  {
    circuit: 'sumRootOf',
    contractOnly: 'a run root over its top node, total and token; payout-tree.ts calls this circuit off pureCircuits.'
  },
  {
    circuit: 'fitsABand',
    contractOnly:
      'whether a total fits a band of a policy; governed-call-arguments.ts calls this circuit off pureCircuits, and bandApprovals asserts through it inside the proof.'
  },
  {
    circuit: 'bandApprovals',
    contractOnly:
      'the approvals a total needs under a policy; spending-policy.ts calls this circuit off pureCircuits, and clearRun runs it inside the proof.'
  },
  {
    circuit: 'policyCommitmentOf',
    contractOnly:
      "a spending policy's commitment; spending-policy.ts calls this circuit off pureCircuits, and clearRun recomputes it inside the proof."
  },
  {
    circuit: 'setPolicyPayload',
    contractOnly:
      'what signers approve to set a policy; spending-policy.ts calls this circuit off pureCircuits, and setPolicy recomputes it inside the proof.'
  },
  {
    circuit: 'policyKeyOf',
    contractOnly:
      'where a policy sits in the shared map; derived inside setPolicy and clearRun, and read by spending-policy.ts off pureCircuits.'
  },
  {
    circuit: 'policyOnKeyOf',
    contractOnly: 'where the marker that a vault is under a policy sits; derived inside setPolicy and the receipt step.'
  },
  {
    circuit: 'policyOnMark',
    contractOnly: "the marker's value; written by setPolicy and nowhere else."
  },
  {
    circuit: 'periodKeyOf',
    contractOnly:
      "where a period's running total sits; derived inside clearRun, and read by spending-policy.ts off pureCircuits."
  },
  {
    circuit: 'periodTotalOf',
    contractOnly:
      "a period's running total as the chain holds it; clearRun computes it inside the proof, and spending-policy.ts off pureCircuits."
  },
  {
    circuit: 'chargedKeyOf',
    contractOnly: 'where the record that a tree was charged in a period sits; derived inside clearRun only.'
  },
  {
    circuit: 'chargedMark',
    contractOnly: 'the value written under a charged key; clearRun writes it and nothing reads it.'
  },
  {
    circuit: 'policyBarKey',
    contractOnly:
      "the key in the per-vault thresholds for the approvals a policy change needs; setPolicyBar writes it, setPolicy raises it to a policy's highest band, every change of who is seated and both removals read it, setVaultThreshold refuses it, spending-policy.ts off pureCircuits."
  },
  {
    circuit: 'rightsScopeOf',
    contractOnly:
      "a rights record as a leaf's scope; witnesses.ts scopeOfRights calls this circuit off pureCircuits, and every run the seat raises, approves or holds recomputes it inside the proof."
  },
  {
    circuit: 'coversVault',
    contractOnly:
      'whether a rights record covers a vault; only the proof reads it, and the rights test calls it off pureCircuits.'
  },
  {
    circuit: 'reseatPayload',
    contractOnly:
      'what signers approve to replace one leaf with another; reseatSigner recomputes it, and nothing on the client derives it yet.'
  },
  {
    circuit: 'retiredSeatKeyOf',
    contractOnly: "where a removal's retirement digest is kept; devices call it off pureCircuits to read that entry."
  },
  {
    circuit: 'setPolicyBarPayload',
    contractOnly:
      'what signers approve to set the approvals a policy change needs; setPolicyBar recomputes it, and nothing on the client derives it yet.'
  },
  {
    circuit: 'holderKeyOf',
    contractOnly:
      "the key a hold is placed under, from the holder's secret key; only holdRun and releaseHold derive it, inside the proof."
  },
  {
    circuit: 'approvalNullifierOf',
    contractOnly:
      "one seat's approval marker for one proposal in one account; approve and both raises write it through approvalNullifier, and a device reads its own seat's from the ledger's approvals with this circuit off pureCircuits (roundsOnChainIn, startStandingOf), never a copy."
  },
  {
    circuit: 'releasedMark',
    contractOnly:
      'what a released hold is marked with; releaseHold writes it and holdRun and the receipt step compare against it.'
  },
  {
    circuit: 'companyChangeMark',
    contractOnly:
      'what an open company change is stored with where a run stores its change; proposeCompanyChange writes it and no circuit reads it back for a company change.'
  }
];

describe('one definition: the contract and the client agree', () => {
  for (const entry of SCHEMES) {
    if ('contractOnly' in entry) {
      it(`${entry.circuit} is the contract's alone — ${entry.contractOnly.slice(0, 48)}…`, () => {
        expect(entry.contractOnly.length).toBeGreaterThan(20);
      });
      continue;
    }
    it(`${entry.circuit} produces the same value on both sides`, () => {
      const { fromContract, fromClient } = entry.mirrored();
      expect(fromClient).toBe(fromContract);
    });
  }

  it('EVERY exported pure circuit is registered here', () => {
    /* Read off the compiled artifact: an exported pure circuit not registered here fails, so a shared rule cannot gain a
     * TypeScript copy quietly. */
    const compiled = Object.keys(pureCircuits).sort();
    const registered = SCHEMES.map((e) => e.circuit).sort();
    expect(registered).toEqual(compiled);
  });

  /** Every member of either `CommitmentScheme` implementation, read off the objects, is declared against the circuit it
   * derives and how. Only scheme members are seen: a derivation at module scope or in a screen is not. */
  const NO_CIRCUIT = null;

  /** Each scheme member: `mirrored` (the client side of a mirrored entry), `passthrough` (reads a `contractOnly` value off
   * `pureCircuits`, or holds the simulated scheme's own), or `none` with its reason, which nothing here can check. */
  const SCHEME_MEMBERS: {
    method: string;
    circuit: string | null;
    kind: 'mirrored' | 'passthrough' | 'none';
    why?: string;
  }[] = [
    { method: 'signerPublicKey', circuit: 'signerPublicKey', kind: 'mirrored' },
    { method: 'signerLeaf', circuit: 'signerLeaf', kind: 'mirrored' },
    { method: 'assetKey', circuit: 'assetKeyOf', kind: 'mirrored' },
    { method: 'runPayload', circuit: 'runPayload', kind: 'mirrored' },
    { method: 'proposalId', circuit: 'proposalIdOf', kind: 'mirrored' },
    { method: 'changeCommitment', circuit: 'changeCommitmentOf', kind: 'mirrored' },
    { method: 'signerInvitePayload', circuit: 'signerInvitePayload', kind: 'mirrored' },
    { method: 'inviteAddressOf', circuit: 'inviteAddressOf', kind: 'mirrored' },
    { method: 'coinPublicKeyOf', circuit: 'coinPublicKeyOf', kind: 'mirrored' },
    /* The client's name and the circuit's differ for these three, which a comparison of names would not see. */
    { method: 'signerRemovePayload', circuit: 'removeAndSetThresholdPayload', kind: 'mirrored' },
    { method: 'signerThresholdPayload', circuit: 'setThresholdPayload', kind: 'mirrored' },
    { method: 'vaultThresholdPayload', circuit: 'setVaultThresholdPayload', kind: 'mirrored' },
    {
      method: 'noVault',
      circuit: 'noVault',
      kind: 'passthrough',
      why:
        'midnight/commitments.ts reads both sentinels off pureCircuits; core/commitment-scheme.ts ' +
        'holds its own, deliberately apart (decision 0004)'
    },
    {
      method: 'allVaults',
      circuit: 'allVaults',
      kind: 'passthrough',
      why: 'the same arrangement as noVault, and the entry above says so in the registry'
    },
    {
      method: 'assetBlindingOf',
      circuit: 'assetBlindingOf',
      kind: 'passthrough',
      why:
        'midnight/commitments.ts reads the derivation off pureCircuits; core/simulated-payloads.ts holds the simulated ' +
        "scheme's own, deliberately apart"
    },
    {
      method: 'describe',
      circuit: NO_CIRCUIT,
      kind: 'none',
      why: 'a sentence for a log line and a screen, not a value the chain compares against'
    }
  ];

  /** The registry's own answer about each circuit, read off `SCHEMES`. */
  const contractOnlyCircuits = new Set(SCHEMES.filter((e) => 'contractOnly' in e).map((e) => e.circuit));

  it('EVERY member of BOTH schemes is declared here — the reverse ratchet', () => {
    /* Read off both objects, separately: a method added to either implementation, or to one and not the other, is red
     * until it is declared. */
    const declared = SCHEME_MEMBERS.map((m) => m.method).sort();
    expect(Object.keys(SimulatedCommitments).sort()).toEqual(declared);
    expect(Object.keys(MidnightCommitments).sort()).toEqual(declared);
  });

  it('every declared member names a registered circuit, and its kind matches the registry', () => {
    const registered = new Set(SCHEMES.map((e) => e.circuit));
    for (const m of SCHEME_MEMBERS) {
      if (m.circuit === NO_CIRCUIT) {
        expect(m.kind).toBe('none');
        expect(m.why, `${m.method} carries no circuit and no reason`).toBeTruthy();
        continue;
      }
      expect(registered, `${m.method} names ${m.circuit}, which is not a circuit`).toContain(m.circuit);
      /* A member declared `mirrored` against a `contractOnly` entry is the two halves contradicting each other. */
      const isContractOnly = contractOnlyCircuits.has(m.circuit);
      expect(
        m.kind,
        `${m.method} is declared ${m.kind} but ${m.circuit} is registered as ` +
          `${isContractOnly ? 'contractOnly' : 'mirrored'} above. Either the entry's note is ` +
          `false or this row is — and a passthrough must say, in its "why", that the Midnight ` +
          `side reads the circuit rather than recomputing it.`
      ).toBe(isContractOnly ? 'passthrough' : 'mirrored');
      if (m.kind === 'passthrough') {
        expect(m.why, `${m.method} is a passthrough with no reason beside it`).toBeTruthy();
      }
    }
  });

  it('no two members claim the same circuit — a second copy under a second name', () => {
    /* One mirrored member per circuit: the mirrors run per circuit, so a second member claiming the same circuit would be
     * never called and never checked. */
    const claimed = SCHEME_MEMBERS.filter((m) => m.kind === 'mirrored').map((m) => m.circuit);
    expect(
      [...new Set(claimed)].sort(),
      'two scheme members name the same circuit as a mirror. Only one of them can be the ' +
        "client side that this file's mirrored entry actually calls; the other is a second " +
        'copy with nothing checking it.'
    ).toEqual([...claimed].sort());
  });

  it('the circuits NO scheme touches are the ones whose notes say so — and only those', () => {
    /* The `contractOnly` circuits no scheme member names: write a scheme method for any of them and this set shrinks and
     * the test goes red. */
    const named = new Set(SCHEME_MEMBERS.map((m) => m.circuit).filter((c) => c !== NO_CIRCUIT));
    const untouched = [...contractOnlyCircuits].filter((c) => !named.has(c)).sort();
    expect(
      untouched,
      'a circuit registered contractOnly has gained a scheme member, or lost one. If a client ' +
        'copy now exists, turn its registry entry into a mirrored one the way the four ' +
        'governance payloads are — do not write a second derivation. If it is a passthrough ' +
        'that reads the circuit, declare it as one in SCHEME_MEMBERS and say so.'
    ).toEqual([
      'adoptVaultPayload',
      'anchorHeadOf',
      'anchorHeldOf',
      'anchorKey',
      'anchorRecoveredOf',
      'anchorSeatKey',
      'anchorTagOf',
      'approvalNullifierOf',
      'approvedPayeeOf',
      'bandApprovals',
      'batchLeafOf',
      'brakeLimit',
      'changedMovementOf',
      'chargedKeyOf',
      'chargedMark',
      'companyChangeMark',
      'companyLabelKey',
      'companyWide',
      'companyWideDetailsOf',
      'coversVault',
      'earlierSecretOf',
      'fitsABand',
      'governanceLife',
      'grantHelperPayload',
      'grantKeyOf',
      'grantNonceOf',
      'grantRecordOf',
      'grantRunKeyOf',
      'grantSecretHashOf',
      'grantTermsOf',
      'helperKeyOf',
      'holderKeyOf',
      'isNonceSecretShape',
      'lastRecoveryKey',
      'legTakenOf',
      'legTakenTag',
      'paidMovementOf',
      'paidOnceOf',
      'payKeyCommitmentOf',
      'payKeyPayload',
      'periodKeyOf',
      'periodTotalOf',
      'periodTotalTag',
      'policyBarKey',
      'policyCommitmentOf',
      'policyKeyOf',
      'policyOnKeyOf',
      'policyOnMark',
      'recoverAnchorPayload',
      'releasedMark',
      'reseatPayload',
      'retiredSeatKeyOf',
      'retrySaltOf',
      'rightsScopeOf',
      'runApprovalsNeeded',
      'runIdOf',
      'runSavable',
      'runWindowCap',
      'sealedEarlierOf',
      'setBrakePayload',
      'setPolicyBarPayload',
      'setPolicyPayload',
      'slotOf',
      'sumInnerNode',
      'sumLeafNode',
      'sumRootOf',
      'totalBlindingOf',
      'vacantSlot',
      'vaultBarOf',
      'vaultChangePayload',
      'withdrawKeyOf',
      'withdrawSecretOf'
    ]);
  });

  /** The simulated governance payloads pinned to fixed hex: both sides of every simulated check compute them through the
   * same scheme, so nothing else would notice a change of domain string or argument order. */
  /** The two run payloads must never agree, and each carries every argument: a simulated value a chain would accept
   * could sign for the real thing, and a mirror sampled at one tuple cannot see a dropped argument. */
  it('the run payload differs between the schemes and carries all four arguments', () => {
    const r = hex(ROOT);
    expect(SimulatedCommitments.runPayload(r, 5n, 1_800_000_000n, 1_800_604_800n, 0n)).not.toBe(
      MidnightCommitments.runPayload(r, 5n, 1_800_000_000n, 1_800_604_800n, 0n)
    );

    for (const scheme of [MidnightCommitments, SimulatedCommitments]) {
      const base = scheme.runPayload(r, 5n, 1_800_000_000n, 1_800_604_800n, 0n);
      expect(scheme.runPayload(hex(LEAF), 5n, 1_800_000_000n, 1_800_604_800n, 0n)).not.toBe(base);
      expect(scheme.runPayload(r, 6n, 1_800_000_000n, 1_800_604_800n, 0n)).not.toBe(base);
      expect(scheme.runPayload(r, 5n, 1_800_000_001n, 1_800_604_800n, 0n)).not.toBe(base);
      expect(scheme.runPayload(r, 5n, 1_800_000_000n, 1_800_604_801n, 0n)).not.toBe(base);
    }
  });

  it('the SIMULATED governance payloads are pinned to fixed values', () => {
    expect(SimulatedCommitments.signerRemovePayload(hex(LEAF), 0, hex(RETIREMENT))).toBe(
      '858472ea5586b44c91a4358768d27c2ee210091829b903a368457cebd4fb517f'
    );
    expect(SimulatedCommitments.signerThresholdPayload(3)).toBe(
      'cffb8ca4c82c7d95e140142b8947eb56fecca0d575f37fd9af91a5422d212246'
    );
    expect(SimulatedCommitments.vaultThresholdPayload(hex(VAULT), 2)).toBe(
      '68d9a947fd55a7555b1e9d773c22a98a12d3625e226d1c6ebc88fc8bf5674d77'
    );
  });

  /** The adapters pass the arguments they are given: the mirrors above sample one tuple each, so an adapter that ignored
   * an argument would pass them. */
  it('the invitation adapters carry every argument through, not one of them', () => {
    for (const scheme of [MidnightCommitments, SimulatedCommitments]) {
      const base = scheme.signerInvitePayload(hex(LEAF), hex(PAYLOAD), 0);
      /* RED WHEN: an invitation's payload drops the address, so one approval seats any wallet. */
      expect(scheme.signerInvitePayload(hex(VAULT), hex(PAYLOAD), 0)).not.toBe(base);
      /* RED WHEN: an invitation's payload drops the rights, so the invitee chooses their own. */
      expect(scheme.signerInvitePayload(hex(LEAF), hex(ROOT), 0)).not.toBe(base);
      /* RED WHEN: an invitation's payload drops the threshold, so the invitee chooses the threshold the seat sets. */
      expect(scheme.signerInvitePayload(hex(LEAF), hex(PAYLOAD), 3)).not.toBe(base);
      /* RED WHEN: a removal's payload drops the leaf, the threshold or the retirement, so one approval removes anyone. */
      const removal = scheme.signerRemovePayload(hex(LEAF), 0, hex(RETIREMENT));
      expect(scheme.signerRemovePayload(hex(VAULT), 0, hex(RETIREMENT))).not.toBe(removal);
      expect(scheme.signerRemovePayload(hex(LEAF), 2, hex(RETIREMENT))).not.toBe(removal);
      expect(scheme.signerRemovePayload(hex(LEAF), 0, hex(ROOT))).not.toBe(removal);
      const address = scheme.inviteAddressOf(hex(PK), hex(SALT));
      expect(scheme.inviteAddressOf(hex(VAULT), hex(SALT))).not.toBe(address);
      expect(scheme.inviteAddressOf(hex(PK), hex(BATCH))).not.toBe(address);
      expect(scheme.coinPublicKeyOf(hex(SIGNING_SECRET))).not.toBe(scheme.coinPublicKeyOf(hex(BLINDING)));
    }
  });

  it('the threshold adapters carry BOTH arguments through, not one of them', () => {
    const v = hex(VAULT);
    const other = hex(LEAF);
    expect(MidnightCommitments.vaultThresholdPayload(v, 2)).not.toBe(MidnightCommitments.vaultThresholdPayload(v, 3));
    expect(MidnightCommitments.vaultThresholdPayload(v, 2)).not.toBe(
      MidnightCommitments.vaultThresholdPayload(other, 2)
    );
    expect(MidnightCommitments.signerThresholdPayload(2)).not.toBe(MidnightCommitments.signerThresholdPayload(3));
    /* And the same of the simulated pair, which has the same two arguments and
     * its own reason to drop one. */
    expect(SimulatedCommitments.vaultThresholdPayload(v, 2)).not.toBe(
      SimulatedCommitments.vaultThresholdPayload(other, 2)
    );
  });

  it("the simulated schemes are NOT the contract's, and must never become so", () => {
    /* The simulated scheme cannot import generated Midnight code and must never emit values the contract would accept;
     * a tripwire against "unifying" them, since different hash functions cannot collide by a change of string. */
    expect(SimulatedCommitments.signerInvitePayload(hex(LEAF), hex(PAYLOAD), 0)).not.toBe(
      hex(pureCircuits.signerInvitePayload(LEAF, PAYLOAD, 0n))
    );
    expect(SimulatedCommitments.inviteAddressOf(hex(PK), hex(SALT))).not.toBe(
      hex(pureCircuits.inviteAddressOf(PK, SALT))
    );
    expect(SimulatedCommitments.coinPublicKeyOf(hex(SIGNING_SECRET))).not.toBe(
      hex(pureCircuits.coinPublicKeyOf(SIGNING_SECRET))
    );
    expect(SimulatedCommitments.signerRemovePayload(hex(LEAF), 0, hex(RETIREMENT))).not.toBe(
      hex(pureCircuits.removeAndSetThresholdPayload(LEAF, 0n, RETIREMENT))
    );
    /* The two governance payloads whose names differ, so pointing the simulated scheme at the wrong circuit also fails. */
    expect(SimulatedCommitments.signerThresholdPayload(3)).not.toBe(hex(pureCircuits.setThresholdPayload(3n)));
    expect(SimulatedCommitments.vaultThresholdPayload(hex(VAULT), 2)).not.toBe(
      hex(pureCircuits.setVaultThresholdPayload(VAULT, 2n))
    );
  });
});

describe("A VAULT'S START IS MADE BY THE CONTRACTS' OWN FUNCTIONS, NOT A SECOND COPY OF THEM", () => {
  const VAULT_HEX = 'ab'.repeat(32);
  it("the adoption round the product raises is the circuit's adoption payload, under no vault, with its salt", () => {
    const round = adoptionRoundOf(pureCircuits, VAULT_HEX);
    /* RED WHEN: the adoption round is made by anything but the contract's own payload - one vault approved, another adopted. */
    expect(round.payload).toBe(toHex(pureCircuits.adoptVaultPayload(fromHex(VAULT_HEX))));
    expect(round.proposal).toBe(
      toHex(
        pureCircuits.proposalIdOf(
          pureCircuits.adoptVaultPayload(fromHex(VAULT_HEX)),
          pureCircuits.noVault(),
          fromHex(round.salt)
        )
      )
    );
  });

  it("the first secret run's one leaf is the vault's own secret-run details, in the account's own leaf and tree", () => {
    const run = secretRunOf(
      { vault: vaultCircuits, account: pureCircuits },
      {
        vault: VAULT_HEX,
        secret: '5e'.repeat(31) + '00',
        readers: [{ seat: '40'.repeat(32), sealingKey: sealingKeyPairOf(new Uint8Array(32).fill(4)).publicKey }]
      }
    );
    const commitment = vaultCircuits.secretCommitmentOf(fromHex(VAULT_HEX), fromHex('5e'.repeat(31) + '00'));
    expect(run.commitment).toBe(toHex(commitment));
    /* RED WHEN: the run approves details the vault's setNonceSecret does not ask the account for. */
    expect(run.details).toBe(
      toHex(
        vaultCircuits.secretRunDetails(
          fromHex(VAULT_HEX),
          new Uint8Array(32),
          commitment,
          digestOfHex(run.copiesRoot),
          run.count
        )
      )
    );
    const leaf = payoutLeafOf({ details: run.details, nonce: run.nonce });
    expect(toHex(pureCircuits.sumPathRoot(fromHex(leaf), 0n, [...run.path], fromHex(run.asset)))).toBe(run.root);
    expect(secretRunProposalOf(pureCircuits, run, { opensAt: 1n, closesAt: 2n })).toBe(
      toHex(
        pureCircuits.proposalIdOf(
          pureCircuits.runPayload(fromHex(run.root), 1n, 1n, 2n, 0n),
          fromHex(VAULT_HEX),
          fromHex(run.salt)
        )
      )
    );
  });
});
