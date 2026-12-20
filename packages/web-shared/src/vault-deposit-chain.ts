/** What a private deposit into a company vault is built on: the chain at one block, its parameters, and the coin chosen here. */

import type { Hex } from '../../../src/core/crypto.js';
import type { DepositMoney } from '../../../src/midnight/deposits-on-the-chain.js';
import { depositCoinOnThisDevice } from './deposit-on-device.js';
import type { BuiltOnHereDoors } from './vault-doors.js';
import { theChainWins } from './vault-pool-opened.js';
import type { DepositDoors } from './vault-private-deposit.js';
import { chainAtOneBlockHere } from './vault-read-here.js';

/** How the parameters of the ledger version this page builds with begin, version included; any other is refused. */
export const LEDGER_PARAMETERS_HEADER = 'midnight:ledger-parameters[v8]:';

/** The vault and the company's account at one block, as the wallet's indexer shows them. */
type OneBlock = Awaited<ReturnType<typeof chainAtOneBlockHere>>;

/** The vault and the account at one block for a deposit, refused in a deposit's own words unless its ledger parameters are
 * this version's. */
export async function chainForADeposit(doors: BuiltOnHereDoors, vault: Hex): Promise<OneBlock> {
  const notRead = () =>
    new Error(
      "the chain's current parameters could not be read for this vault, so no " +
        'coin was chosen and nothing was built or sent. Try again shortly.'
    );
  let at: OneBlock;
  try {
    at = await chainAtOneBlockHere(doors, vault);
  } catch {
    throw notRead();
  }
  const answeredWrongly = (why: string) =>
    new Error(
      'the chain your wallet reads answered with something other than ' +
        `this vault's current parameters (${why}), so no coin was chosen and nothing was built or sent. Try again; if ` +
        'this happens again, the indexer your wallet names needs attention.'
    );
  if (typeof at.parameters !== 'string' || at.parameters.length === 0) {
    throw answeredWrongly("the answer was not this vault's parameters");
  }
  let header: string;
  try {
    header = atob(at.parameters.slice(0, 44));
  } catch {
    throw answeredWrongly('the answer was not ledger parameters');
  }
  if (!header.startsWith(LEDGER_PARAMETERS_HEADER.slice(0, LEDGER_PARAMETERS_HEADER.indexOf('[v') + 2))) {
    throw answeredWrongly('the answer was not ledger parameters');
  }
  if (!header.startsWith(LEDGER_PARAMETERS_HEADER)) {
    throw new Error(
      'the network is running a different ledger version from the one this page builds deposits with, ' +
        'so no coin was chosen, nothing was built or sent, and no money has moved. Reload the page; if this stays, ' +
        'deposits cannot be made from this page until it matches the network again.'
    );
  }
  return at;
}

/** The ledger parameters the chain holds now, read for a deposit and refused unless they are this ledger version's. */
export const chainParametersForADeposit = async (doors: BuiltOnHereDoors, vault: Hex): Promise<string> =>
  (await chainForADeposit(doors, vault)).parameters;

/** The coin for a private deposit, made against the vault's deposit key at the block `chain` was read at and filed on
 * this device, with the removal count it was made under and the moment the choosing began. */
export async function theCoinChosenHere(
  doors: DepositDoors,
  vault: Hex,
  money: DepositMoney,
  { state, chain }: { readonly state: string; readonly chain: OneBlock }
) {
  /* The records' newest secret is the vault's own, filed again from an earlier version when it is not. */
  await theChainWins(doors, vault, state);
  doors.progress?.('choosing the coin');
  /* Taken before the coin is filed in the vault's deposit journal, so no later than the line's own time. */
  const choosing = (doors.clock ?? Date.now)();
  const made = await doors.builder.depositCoin({
    vault,
    money: { token: money.token, value: money.value.toString() },
    chain
  });
  const chosen = await depositCoinOnThisDevice({
    vault,
    me: doors.me,
    signers: doors.signers,
    records: doors.records,
    chain: {
      coin: { nonce: made.coin.nonce as Hex, token: made.coin.token as Hex, value: BigInt(made.coin.value) },
      sender: BigInt(made.sender),
      secretMadeAt: made.secretMadeAt,
      removals: made.removals
    },
    ...(doors.clock === undefined ? {} : { now: doors.clock })
  });
  return { ...chosen, choosing };
}
