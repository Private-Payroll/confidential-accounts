/**
 * Builds the call for each step a company takes on its account contract: the circuit's arguments and what it stages in the
 * calling device's private state first. A step the chain would refuse is refused here before anything is proved or sent.
 */
import type { AccountPrivateState } from '../../contracts/src/witnesses.js';
import { assetIdBytes } from '../core/assets.js';
import type { Hex } from '../core/crypto.js';
import { fromHex, toHex } from '../core/crypto.js';
import type { StateChange } from '../core/ledger.js';
import { AccountReads, ZERO_32 } from './account-reads.js';
import { seatBarParts } from './already-paid.js';
import { MidnightCommitments } from './commitments.js';
import type { PreparedCall, PreparedStep, RunOpeningHex } from './ledger.js';
import { periodWindowOf, policyBarKey, policyCommitmentOf } from './spending-policy.js';
import { retryArgsOf } from './spending-policy-record.js';
type StepOf<K extends PreparedStep['kind']> = Extract<PreparedStep, { kind: K }>;

/** Where one account's private state is filed: `${contractAddress}:${key}`, shared with the scripts so the two never diverge. */
export const privateStateKey = (base: string, accountId: string): string => `${base}:${accountId}`;

/**
 * The missing-private-state message: state written while another contract was addressed is invisible here without being gone,
 * so it names both causes rather than sending people to re-seat signers.
 */
const missingPrivateState = (accountId: string, address: string): string =>
  `no private state for "${accountId}" under contract ${address} on this device. ` +
  'Either this device was never seated on the account — it holds no secret key or ' +
  "blinding factor for it — or the account's private state was written under a " +
  'different contract address. Nothing is staged for THIS contract either way, and ' +
  "proving without it would prove against another contract's view.";

/**
 * The `deadline` a raise carries, the last block time in seconds it may land at: refused before anything is staged when
 * missing or not in seconds, since the chain would refuse the raise at once or never bound it.
 */
const raiseByRequired = (raiseBy: bigint | undefined): bigint => {
  if (raiseBy === undefined) {
    throw new Error(
      'this raise does not carry the time it must reach the chain by, so it was not built. Nothing was sent.'
    );
  }
  if (raiseBy <= 0n || raiseBy > 32_503_680_000n) {
    throw new Error(
      `${raiseBy} is not a time in seconds the raise could reach the chain by, so it was not built. Nothing was sent.`
    );
  }
  return raiseBy;
};

export class AccountSteps extends AccountReads {
  /** Builds the call for a step that raises, approves, holds, releases, cancels or closes a proposal or a run, after the chain checks each needs. */
  protected async prepareRunStep(
    accountId: string,
    step: StepOf<'propose' | 'proposeRun' | 'closeExpiredRun' | 'approve' | 'cancel' | 'holdRun' | 'releaseHold'>,
    address: string,
    privateStateId: string | null,
    circuit: string
  ): Promise<PreparedCall> {
    switch (step.kind) {
      case 'propose':
      case 'proposeRun':
        return this.prepareRaiseStep(accountId, step, address, privateStateId, circuit);

      case 'closeExpiredRun': {
        /* No `requireOpen` beyond the contract's: this removes an authorisation already dead, and a stale view only costs a refused transaction. */
        /*
         * No private-state key: this circuit calls no witness, and the contract leaves it open to anybody so an account whose
         * signers have all left can still have expired rows taken out. */
        return {
          address,
          privateStateId,
          circuit,
          args: [fromHex(step.proposalId)]
        };
      }

      case 'approve': {
        await this.requireOpen(address, step.proposalId, 'approve');
        if (step.opening) await this.stageOpening(accountId, step.proposalId, step.opening);
        /* No "already approved" check: the nullifier needs the signer's secret, which never leaves their device; the contract refuses the duplicate. */
        return {
          address,
          privateStateId,
          circuit,
          args: [fromHex(step.proposalId)]
        };
      }

      case 'cancel': {
        await this.requireOpen(address, step.proposalId, 'cancel');
        return {
          address,
          privateStateId,
          circuit,
          args: [fromHex(step.proposalId)]
        };
      }

      case 'holdRun': {
        await this.requireOpen(address, step.proposalId, 'hold this run');
        if (step.opening) await this.stageOpening(accountId, step.proposalId, step.opening);
        return {
          address,
          privateStateId,
          circuit,
          args: [fromHex(step.proposalId)]
        };
      }

      case 'releaseHold': {
        await this.requireOpen(address, step.proposalId, 'release the hold on this run');
        return {
          address,
          privateStateId,
          circuit,
          args: [fromHex(step.proposalId)]
        };
      }
    }
  }

  /** Builds the call for a step that changes who sits in the company's seats or how many approvals it needs, after the chain checks each needs. */
  protected async prepareSeatStep(
    _accountId: string,
    step: StepOf<'reseatSigner' | 'setPolicyBar' | 'setThreshold' | 'removeSigner'>,
    address: string,
    privateStateId: string | null,
    circuit: string
  ): Promise<PreparedCall> {
    switch (step.kind) {
      case 'reseatSigner': {
        await this.requireSeatBar(address, step.proposalId, "change a signer's seat");
        await this.refuseUnusableLeaf(step.newLeaf, 'the signer leaf being seated');
        return {
          address,
          privateStateId,
          circuit,
          args: [fromHex(step.oldLeaf), fromHex(step.newLeaf), fromHex(step.proposalId)]
        };
      }

      case 'setPolicyBar': {
        await this.requireSeatBar(address, step.proposalId, 'change the approvals a policy change needs');
        if (!Number.isInteger(step.newBar) || step.newBar < 1) {
          throw new Error('a policy change needs at least one approval, and a whole number of them');
        }
        {
          const now = await this.readContractState(address);
          if (!now) throw new Error('the contract has no state on chain');
          if (BigInt(step.newBar) > now.signerCount) {
            throw new Error(
              `a policy change cannot need ${step.newBar} approvals when the company has ${now.signerCount} signers; ` +
                'seat more signers first, or choose a smaller number.'
            );
          }
        }
        return {
          address,
          privateStateId,
          circuit,
          args: [BigInt(step.newBar), fromHex(step.proposalId)]
        };
      }

      case 'setThreshold': {
        const before = await this.readContractState(address);
        if (!before) throw new Error('the contract has no state on chain');
        await this.requireApproved(address, step.proposalId, 'change the threshold');
        /* `Number.isInteger`, as the vault-threshold path has it, so `NaN` is refused in a sentence rather than a `RangeError`. */
        if (!Number.isInteger(step.newThreshold) || step.newThreshold < 1) {
          throw new Error('the threshold must be at least one, and a whole number');
        }
        /* A threshold above the seated signers would leave an account that can never approve again. */
        if (BigInt(step.newThreshold) > before.signerCount) {
          throw new Error(
            `the threshold cannot exceed the ${before.signerCount} signers on this account, ` +
              'or one signer could seat their own.'
          );
        }
        return {
          address,
          privateStateId,
          circuit,
          args: [BigInt(step.newThreshold), fromHex(step.proposalId)]
        };
      }

      case 'removeSigner':
        return this.prepareRemoveSignerStep(step, address, privateStateId, circuit);
    }
  }

  /** Builds the call that changes one vault's threshold, refusing a threshold the company's seats or its policy bar cannot support. */
  protected async prepareVaultThresholdStep(
    _accountId: string,
    step: StepOf<'setVaultThreshold'>,
    address: string,
    privateStateId: string | null,
    circuit: string
  ): Promise<PreparedCall> {
    switch (step.kind) {
      case 'setVaultThreshold': {
        /*
         * The account's threshold, not the vault's, as the circuit's `requireApproved(id)` reads it: a vault whose bar is 1 must not
         * authorise its own further changes with one signature. */
        await this.requireApproved(address, step.proposalId, "change a vault's threshold");
        /*
         * Narrower than the contract, which refuses only zero: `NaN`, non-integers and anything below 1 are refused, so a bad value
         * never enters our records. Do not loosen it; the signer-count bound below is the circuit's. */
        if (!Number.isInteger(step.newThreshold) || step.newThreshold < 1) {
          throw new Error('a vault threshold of zero would authorise anything');
        }
        /* The circuit's two further rules, mirrored so a proposal the chain would refuse is refused before a fee: no more than the seated signers, and the approvals a change of who is seated needs. */
        {
          const now = await this.readContractState(address);
          if (!now) throw new Error('the contract has no state on chain');
          if (
            step.vault === toHex((await import('../../contracts/managed/contract/index.js')).pureCircuits.companyWide())
          ) {
            throw new Error(
              "the company-wide decision always takes the account's threshold, so it has no vault threshold."
            );
          }
          if (step.vault === policyBarKey()) {
            throw new Error(
              'that is not a vault; to change the approvals a policy change needs, raise that change instead.'
            );
          }
          if (BigInt(step.newThreshold) > now.signerCount) {
            throw new Error(
              `a vault cannot need ${step.newThreshold} approvals when the company has ${now.signerCount} signers; ` +
                'seat more signers first, or choose a smaller number.'
            );
          }
          const barNow = seatBarParts(now).policyBar;
          if (BigInt(step.newThreshold) > barNow && !(await this.readGovernance(address)).holdsVault(step.vault)) {
            throw new Error(
              `that is not a vault this company holds, so its threshold cannot exceed ${barNow}, the approvals ` +
                'a policy change needs; adopt the vault first, or choose a smaller number.'
            );
          }
          const own = now.vaultThresholds.find((v) => v.vault === step.vault);
          const today = own ? own.threshold : Number(now.threshold);
          if (step.newThreshold > Number(seatBarParts(now).policyBar) || step.newThreshold < today) {
            await this.requireSeatBar(address, step.proposalId, "change a vault's threshold");
          }
        }
        return {
          address,
          privateStateId,
          circuit,
          args: [fromHex(step.vault), BigInt(step.newThreshold), fromHex(step.proposalId)]
        };
      }
    }
  }

  /** Builds the call for a vault's spending policy, a run charged to it, or the company's sealed pay-record key, after the chain checks each needs. */
  protected async preparePolicyStep(
    accountId: string,
    step: StepOf<'setPolicy' | 'clearRun' | 'sealPayKey'>,
    address: string,
    privateStateId: string | null,
    circuit: string
  ): Promise<PreparedCall> {
    switch (step.kind) {
      case 'setPolicy': {
        await this.requireSeatBar(address, step.proposalId, "set this vault's spending policy");
        if (step.vault === MidnightCommitments.noVault()) throw new Error('a spending policy is set on a vault');
        if (!(await this.readGovernance(address)).holdsVault(step.vault)) {
          throw new Error('that is not a vault this company holds; adopt the vault first, then set its policy.');
        }
        await this.stageFor(accountId, { assetId: assetIdBytes(step.asset), policy: step.policy });
        return {
          address,
          privateStateId,
          circuit,
          args: [fromHex(step.vault), fromHex(policyCommitmentOf(step.policy)), fromHex(step.proposalId)]
        };
      }

      case 'clearRun': {
        const window = periodWindowOf(step.policy, step.period);
        if (step.run.opensAt < window.from || step.run.closesAt > window.until) {
          const day = (t: bigint) => new Date(Number(t) * 1000).toISOString().slice(0, 10);
          throw new Error(
            `this run's window, ${day(step.run.opensAt)} to ${day(step.run.closesAt)}, does not lie inside ` +
              `the period ${day(window.from)} to ${day(window.until)} of its vault's policy, so it cannot be ` +
              'charged to it. Charge it to the period its window lies in; if its window crosses two periods, ' +
              'raise the run again inside one.'
          );
        }
        await this.stageFor(accountId, {
          assetId: assetIdBytes(step.asset),
          policy: step.policy,
          periodSpent: step.spent
        });
        return {
          address,
          privateStateId,
          circuit,
          args: [
            fromHex(step.proposalId),
            fromHex(step.run.vault),
            fromHex(step.run.root),
            step.run.payees,
            step.run.opensAt,
            step.run.closesAt,
            step.run.required ?? 0n,
            fromHex(step.salt),
            step.top,
            step.total,
            step.period,
            ...retryArgsOf(fromHex(step.fresh))
          ]
        };
      }

      case 'sealPayKey':
        return this.prepareSealPayKeyStep(step, address, privateStateId, circuit);
    }
  }

  /** Builds the call that raises a proposal or a run, refusing what the chain would refuse before anything is staged. */
  private async prepareRaiseStep(
    accountId: string,
    step: StepOf<'propose' | 'proposeRun'>,
    address: string,
    privateStateId: string | null,
    circuit: string
  ): Promise<PreparedCall> {
    switch (step.kind) {
      case 'propose': {
        /*
         * No "a proposal is already open" refusal: one can be raised while another collects signatures.
         * `propose` reads the change from the caller's private state, so staging below is not optional. */
        /*
         * The vault is refused before anything is staged: a refusal after `stageChange` would leave a `proposalSalt` for a proposal
         * never raised. The caller names it, never defaulted, since a wrong vault yields an id nobody can claim. */
        if (step.vault !== MidnightCommitments.noVault()) throw new Error('a governance round cannot name a vault');
        const raiseBy = raiseByRequired(step.raiseBy);
        await this.stageChange(accountId, step.change);
        /* The merged `propose` on its opaque path: `isRun` is false and the run parts are zero. */
        return {
          address,
          privateStateId,
          circuit,
          args: [fromHex(step.payloadHash), fromHex(ZERO_32), 0n, 0n, 0n, 0n, false, fromHex(step.vault), raiseBy]
        };
      }

      case 'proposeRun': {
        /*
         * Refused early, above staging, since they read `step` alone: a refusal after staging leaves a stray `proposalSalt`.
         * The chain asserts the same; these give a person a sentence. */
        if (step.payees < 1n) {
          throw new Error('a payroll run needs at least one payee');
        }
        if (step.opensAt >= step.closesAt) {
          throw new Error(
            `this run's window closes at ${step.closesAt} and opens at ${step.opensAt}, ` +
              'so no payment could ever fall inside it'
          );
        }
        /* A window in milliseconds builds a run that opens in the year 56000: the contract compares seconds, so past the year 3000 is refused. */
        if (step.closesAt > 32_503_680_000n) {
          throw new Error(
            `${step.closesAt} is not a time in seconds — that is the year ${new Date(
              Number(step.closesAt) * 1000
            ).getUTCFullYear()}. ` + 'Block time is seconds since the Unix epoch, not milliseconds.'
          );
        }
        const raiseBy = raiseByRequired(step.raiseBy);
        await this.stageChange(accountId, step.change);
        /* The MERGED `propose`: the run path. `isRun` true, opaque hash zero. */
        return {
          address,
          privateStateId,
          circuit,
          args: [
            fromHex(ZERO_32),
            fromHex(step.root),
            step.payees,
            step.opensAt,
            step.closesAt,
            step.required ?? 0n,
            true,
            fromHex(step.vault),
            raiseBy
          ]
        };
      }
    }
  }

  /** Builds the call that removes a signer, refusing a removal that leaves fewer signers than either approval floor. */
  private async prepareRemoveSignerStep(
    step: StepOf<'removeSigner'>,
    address: string,
    privateStateId: string | null,
    circuit: string
  ): Promise<PreparedCall> {
    const before = await this.readContractState(address);
    if (!before) throw new Error('the contract has no state on chain');
    await this.requireSeatBar(address, step.proposalId, 'remove a signer');
    if (before.signerCount - 1n < before.threshold) {
      throw new Error(
        `that would leave ${before.signerCount - 1n} signers against a threshold of ` +
          `${before.threshold}, and the account could never approve anything again.`
      );
    }
    /* The circuit's second floor: never fewer signers than a policy change needs. */
    const { policyBar } = seatBarParts(before);
    if (before.signerCount - 1n < policyBar) {
      throw new Error(
        `that would leave ${before.signerCount - 1n} signers when a policy change needs ${policyBar}; ` +
          'seat another signer first, or lower the approvals policy changes need.'
      );
    }
    /* The leaf leaving, 0 to keep the threshold in force, and the approved removal. */
    return {
      address,
      privateStateId,
      circuit,
      args: [fromHex(step.removedLeaf), 0n, fromHex(step.proposalId)]
    };
  }

  /** Builds the call that seals this device's copy of the company's pay-record key against the commitment on chain. */
  private async prepareSealPayKeyStep(
    step: StepOf<'sealPayKey'>,
    address: string,
    privateStateId: string | null,
    circuit: string
  ): Promise<PreparedCall> {
    if (step.wrap.length !== 4 || step.wrap.some((p) => fromHex(p).length !== 32)) {
      throw new Error('a sealed pay-record key is four 32-byte entries');
    }
    const committed = await this.payKeyCommitmentAt(address);
    if (committed === null) {
      /* Never first-come: the first copy writes the commitment every later device checks its key against. */
      if (!step.proposalId) {
        throw new Error(
          "nobody has confirmed this company's pay-record key on chain yet. Raise a proposal " +
            'that names it, get it approved, then seal your copy again with that proposal.'
        );
      }
      await this.requireApproved(address, step.proposalId, 'commit this company to its pay-record key');
    } else if (committed.toLowerCase() !== step.commitment.toLowerCase()) {
      throw new Error(
        'the pay-record key on this device is not the one this company confirmed on chain, so it ' +
          "cannot be sealed. Reopen the company's key from its sealed records and try again."
      );
    }
    return {
      address,
      privateStateId,
      circuit,
      args: [step.wrap.map((p) => fromHex(p)), fromHex(step.commitment), fromHex(step.proposalId ?? '00'.repeat(32))]
    };
  }

  /**
   * The account's asset blinding from this device's private state, throwing rather than defaulting: a wrong blinding derives a
   * different asset key, so this device could not compute or check the commitment a proposal carries.
   */
  protected async assetBlindingOf(accountId: string): Promise<Hex> {
    const providers = await this.providers();
    // Read under the account's own contract address, like every private state access: another contract's blinding derives
    // another asset key.
    const existing = await providers.privateStateProvider
      .forContract(await this.requireDeployed(accountId))
      .get(privateStateKey(this.cfg.privateStateId, accountId));
    if (!existing?.assetBlinding) {
      throw new Error(
        `no asset blinding in the private state for "${accountId}" on this device. ` +
          'It is written when the account is opened and every signer needs the same one — ' +
          "without it this device cannot derive the account's asset key, and so cannot " +
          'compute or check the change commitment a proposal carries.'
      );
    }
    return toHex(existing.assetBlinding);
  }

  protected async changeCommitmentOf(c: StateChange, assetBlinding: Hex): Promise<Hex> {
    const { pureCircuits } = await import('../../contracts/managed/contract/index.js');
    /* No cast: the circuit's typed arity is checked at compile time. */
    return toHex(
      pureCircuits.changeCommitmentOf(
        fromHex(MidnightCommitments.assetKey(c.asset, assetBlinding)),
        c.amount,
        fromHex(c.batchDigest),
        fromHex(c.salt)
      )
    );
  }

  /**
   * Puts the approved change where the witnesses find it, merged rather than replaced, since private state holds more than one
   * call's witnesses. `propose` reads the change; every governance circuit and `recordPayment` recompute the id from the salt.
   */
  private async stageChange(accountId: string, change: StateChange): Promise<void> {
    const providers = await this.providers();
    // The private state is opened under the account this stage is for, never another contract's.
    const address = await this.requireDeployed(accountId);
    const states = providers.privateStateProvider.forContract(address);
    const key = privateStateKey(this.cfg.privateStateId, accountId);
    const existing = await states.get(key);
    if (!existing) {
      throw new Error(missingPrivateState(accountId, address));
    }
    await states.set(key, {
      ...existing,
      // The asset travels with the change, because `propose` derives the asset
      // key from it.
      assetId: assetIdBytes(change.asset),
      changeAmount: change.amount,
      changeBatchDigest: fromHex(change.batchDigest),
      proposalSalt: fromHex(change.salt)
    });
  }

  /** Stages what one run's id opens to, beside any this device already holds. */
  private async stageOpening(accountId: string, proposalId: Hex, opening: RunOpeningHex): Promise<void> {
    const providers = await this.providers();
    const address = await this.requireDeployed(accountId);
    const states = providers.privateStateProvider.forContract(address);
    const key = privateStateKey(this.cfg.privateStateId, accountId);
    const existing: AccountPrivateState | null = await states.get(key);
    if (!existing) throw new Error(missingPrivateState(accountId, address));
    await this.stageFor(accountId, {
      runOpenings: {
        ...(existing.runOpenings ?? {}),
        [proposalId.replace(/^0x/, '').toLowerCase()]: {
          payload: fromHex(opening.payload),
          vault: fromHex(opening.vault),
          salt: fromHex(opening.salt)
        }
      }
    });
  }

  /** Writes the named values into this account's private state on this device, beside what is there, for a call whose witnesses read them. */
  private async stageFor(accountId: string, values: Partial<AccountPrivateState>): Promise<void> {
    const providers = await this.providers();
    const address = await this.requireDeployed(accountId);
    const states = providers.privateStateProvider.forContract(address);
    const key = privateStateKey(this.cfg.privateStateId, accountId);
    const existing = await states.get(key);
    if (!existing) throw new Error(missingPrivateState(accountId, address));
    await states.set(key, { ...existing, ...values });
  }
}
