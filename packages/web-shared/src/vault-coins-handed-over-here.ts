/** The coins this device keeps for a vault, handed to another signer as a file and taken from one. */
import type { Hex } from 'vaults-core/core/crypto.js';

import { type CoinKept, type CoinsFileCompany, coinsFileRead, coinsFileText } from './vault-coins-kept-here.js';
import type { RebuildDoors } from './vault-notes-here.js';
import { NO_VAULT_YET, readHere } from './vault-read-here.js';

/** The coins this device keeps for a vault, as a file sealed for the company's signers, and how many it holds that do not open. */
export async function coinsToHandOverHere(
  doors: Pick<RebuildDoors, 'kept'>,
  vault: Hex,
  company: CoinsFileCompany
): Promise<{ readonly text: string; readonly leftOut: number }> {
  const { coins, unread } = (await doors.kept?.coins(vault)) ?? { coins: [], unread: 0 };
  return { text: coinsFileText(vault, coins, company), leftOut: unread };
}

/** Coins another signer handed over as a file, kept here only where the chain made each one for this vault. */
export async function coinsHandedOverHere(
  doors: RebuildDoors,
  vault: Hex,
  text: string,
  company: CoinsFileCompany
): Promise<{ readonly kept: number; readonly refused: number }> {
  const coins = coinsFileRead(text, vault, company);
  if (doors.kept === undefined)
    throw new Error('this device keeps no coins, so the file was not taken. Nothing was kept.');
  const read = await readHere(doors, vault);
  if (!read.onChain)
    throw new Error(
      `the chain, as this device read it, does not show this vault, so no coin was kept. ${NO_VAULT_YET}`
    );
  const made = new Set(read.everCreated.map((c) => c.toLowerCase().replace(/^0x/u, '')));
  const taken: CoinKept[] = [];
  for (const c of coins) {
    const { output } = await doors.builder.commitments({ vault, coin: c });
    if (made.has(output.toLowerCase().replace(/^0x/u, ''))) taken.push(c);
  }
  await doors.kept.keep(vault, taken);
  return { kept: taken.length, refused: coins.length - taken.length };
}
