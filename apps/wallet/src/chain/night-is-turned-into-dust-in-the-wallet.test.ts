// @vitest-environment jsdom
/** The wallet's NIGHT registered for DUST, against the wallet SDK's own pretend chain and the wallet's real keys. */
import { DefaultForkSchedule, type FacadeState, WalletFacade } from '@midnightntwrk/wallet-sdk';
import { Buffer as PolyfillBuffer } from 'buffer/';
import { type Identity, identityFromWords } from 'midnight-identity';
import { firstValueFrom, of } from 'rxjs';
import { letGoLater, refusedAtTheDoor } from 'vaults-core/midnight/fee-payer-stand-ins.test-support.js';
import { MayStillLand } from 'vaults-web-shared/hand-over.js';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { untilRead } from './chain-read-wait.js';
import { heldAlone } from './coins-in-hand.js';
import { type NightIntoDustDoors, nightTurnedIntoDust } from './dust-registered.js';
import { FeeRefused } from './fee-refused.js';
import { type Rehearsal, startRehearsal } from './rehearsal.js';
import { unshieldedKeystoreFor } from './unshielded.js';

(globalThis as { Buffer?: unknown }).Buffer = PolyfillBuffer;

const DAY = 86_400n;
const onLedgerNine = (state: FacadeState): FacadeState =>
  Object.defineProperty(state, 'activeProtocolVersion', { value: DefaultForkSchedule.v9 });
let person: Identity;
let chain: Rehearsal | null = null;
beforeAll(() => {
  person = identityFromWords(`${'abandon '.repeat(23)}art`);
});
afterEach(async () => {
  await chain?.stop();
  chain = null;
});

const aWallet = async (stars?: bigint): Promise<{ doors: NightIntoDustDoors; on: Rehearsal }> => {
  const on = await startRehearsal(person, 0, {
    withoutDust: true,
    ...(stars === undefined ? {} : { unshieldedStars: stars })
  });
  chain = on;
  /* The pretend chain's wallets are stamped with the first version, so the facade is told it is on ledger 9. */
  vi.spyOn(on.facade, 'state').mockReturnValue(of(onLedgerNine(await firstValueFrom(on.facade.state()))));
  const keystore = unshieldedKeystoreFor(person, 0);
  return {
    on,
    doors: {
      facade: async () => on.facade,
      untilRead: (parts) => untilRead(on.facade, parts),
      inHand: heldAlone,
      owner: () => ({ verifyingKey: keystore.getPublicKey(), sign: keystore.signDataAsync }),
      leave: async () => undefined
    }
  };
};
const wanted = () => true;
const dustOf = async (on: Rehearsal): Promise<bigint> => (await on.facade.dust.waitForSyncedState()).balance(on.now());

describe("a person's NIGHT turned into a source of DUST", () => {
  it('NIGHT that has made its fee is registered once: it makes DUST, and a second press sends nothing', async () => {
    const { doors, on } = await aWallet();
    await on.fastForward(DAY);
    const night = (await on.facade.unshielded.waitForSyncedState()).balances;
    const done = await nightTurnedIntoDust(doors, wanted);
    /* RED WHEN: nothing is registered, or the fee it cost is not told. */
    expect(done).toMatchObject({ name: 'turned', coins: 1 });
    expect(done.name === 'turned' && done.fee > 0n).toBe(true);
    await on.fastForward(DAY);
    expect(await dustOf(on)).toBeGreaterThan(0n);
    /* RED WHEN: a registration spends any of the person's NIGHT. */
    expect((await on.facade.unshielded.waitForSyncedState()).balances).toEqual(night);
    const submit = vi.spyOn(on.facade, 'submitTransaction');
    /* RED WHEN: NIGHT already registered is registered again. */
    expect(await nightTurnedIntoDust(doors, wanted)).toEqual({ name: 'already' });
    expect(submit).not.toHaveBeenCalled();
  });

  it('too early is answered at once with the time, and nothing is waited for or sent', async () => {
    const { doors, on } = await aWallet();
    const wait = vi.spyOn(on.facade, 'waitForGeneratedDust');
    const submit = vi.spyOn(on.facade, 'submitTransaction');
    const before = on.now().getTime();
    const early = await nightTurnedIntoDust(doors, wanted);
    /* RED WHEN: a press waits for DUST to be made, or is told it is too early with no time. */
    expect(early.name === 'too-early' && early.at !== null && early.at.getTime() > before).toBe(true);
    expect(wait).not.toHaveBeenCalled();
    expect(submit).not.toHaveBeenCalled();
    /* RED WHEN: the NIGHT set aside by the refused press is not given back, so the press at that time finds none. */
    await on.fastForward(DAY);
    expect(await nightTurnedIntoDust(doors, wanted)).toMatchObject({ name: 'turned', coins: 1 });
  });

  it('NIGHT that can never make its fee is told as that, with no time', async () => {
    const { doors } = await aWallet(20_000n);
    /* RED WHEN: a person is told to come back at a time that never helps. */
    expect(await nightTurnedIntoDust(doors, wanted)).toEqual({ name: 'too-early', at: null });
  });

  it('a wallet with no NIGHT is told that, not that its NIGHT already makes DUST', async () => {
    const { doors } = await aWallet(1n);
    /* RED WHEN: a person with nothing to register is told all is done. */
    expect(await nightTurnedIntoDust(doors, wanted)).toEqual({ name: 'no-night' });
  });

  it('a page left before the registration is sent sends nothing and gives the NIGHT back', async () => {
    const { doors, on } = await aWallet();
    await on.fastForward(DAY);
    let looks = 0;
    const submit = vi.spyOn(on.facade, 'submitTransaction');
    const register = vi.spyOn(on.facade, 'registerNightUtxosForDustGeneration');
    const left = nightTurnedIntoDust(doors, () => {
      looks += 1;
      return register.mock.calls.length === 0;
    });
    /* RED WHEN: a registration is sent after the person left, or its NIGHT stays set aside. */
    await expect(left).rejects.toBeInstanceOf(FeeRefused);
    expect(looks).toBeGreaterThan(0);
    expect(submit).not.toHaveBeenCalled();
    expect((await on.facade.unshielded.waitForSyncedState()).pendingCoins).toEqual([]);
  });

  it('refused because another window registered the same NIGHT meanwhile, it says the NIGHT makes DUST', async () => {
    const { doors, on } = await aWallet();
    await on.fastForward(DAY);
    const send = on.facade.submitTransaction.bind(on.facade);
    const refusal = await refusedAtTheDoor(1010, 'Custom error: 195');
    vi.spyOn(on.facade, 'submitTransaction').mockImplementation(async (tx) => {
      await send(tx);
      throw refusal;
    });
    /* RED WHEN: the window that lost is told its NIGHT is as it was, though the other has just registered it. */
    expect(await nightTurnedIntoDust(doors, wanted)).toEqual({ name: 'already' });
  });

  it('refused with nothing registered, it says so; with the NIGHT not read, it claims nothing of it', async () => {
    const { doors, on } = await aWallet();
    await on.fastForward(DAY);
    const refusal = await refusedAtTheDoor(1010, 'Custom error: 115');
    const submit = vi.spyOn(on.facade, 'submitTransaction').mockRejectedValue(refusal);
    /* RED WHEN: a registration refused for a reason of its own is told as done. */
    await expect(nightTurnedIntoDust(doors, wanted)).rejects.toThrow(/did not take it.*Your NIGHT is as it was/u);
    await on.fastForward(DAY);
    submit.mockImplementation(async () => {
      vi.spyOn(on.facade.unshielded, 'waitForSyncedState').mockRejectedValue(new Error('away'));
      throw refusal;
    });
    /* RED WHEN: the NIGHT is said to be as it was when nobody could read it. */
    await expect(nightTurnedIntoDust(doors, wanted)).rejects.toThrow(
      /could not read whether your NIGHT is registered/u
    );
  });

  it('taken in and then let go of, with nothing seen on the chain, it may still land', async () => {
    const { doors: made, on } = await aWallet();
    const doors = { ...made, pace: { lookEveryMs: 10, noAnswerAfterMs: 100 } };
    await on.fastForward(DAY);
    vi.spyOn(on.facade, 'submitTransaction').mockRejectedValue(await letGoLater('usurped'));
    /* RED WHEN: a registration another node may still hold is told as refused, with the NIGHT as it was. */
    await expect(nightTurnedIntoDust(doors, wanted)).rejects.toBeInstanceOf(MayStillLand);
  });

  it('is asked of the SDK by the name it has there', () => {
    /* RED WHEN: the wallet SDK drops or renames what a registration is made with. */
    expect(typeof WalletFacade.prototype.registerNightUtxosForDustGeneration).toBe('function');
  });
});
