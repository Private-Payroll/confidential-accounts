import { describe, expect, it } from 'vitest';

import { messageOf } from '../../../src/core/what-was-thrown.js';
import { recordsKeypairFrom } from '../../../src/midnight/company-nonce-secret.js';
import { type WireRecord } from '../../../src/midnight/sealed-record-wire.js';
import type { SealedPool } from '../../../src/midnight/vault-pool.js';
import { MemorySealedPoolStore } from '../../../src/midnight/vault-pool.js';
import { aSeat, readerOf } from '../../../src/testing/a-seat-that-opens-its-own-copy.js';
import { VaultSecretBeingChanged } from './deposit-on-device.js';
import {
  ACCOUNT,
  aServiceThatLies,
  asTheLedgerReads,
  builder as anyBuilder,
  type ChainBehind,
  indexerOf,
  inFlightInMemory,
  LABEL,
  nothingToCheck,
  oneKey,
  pacing,
  PARAMS,
  readOnTheDevice,
  serviceFrom,
  VAULT,
  view,
  walletKey,
  walletReadsTheVault
} from './vault-operation.test-support.js';
import { openCompanyVaultPool } from './vault-pool-opened.js';
import { depositIntoCompanyVault, DepositNotYetSeen } from './vault-private-deposit.js';
import { type VaultService } from './vault-service.js';
import { VaultAskFailed, type VaultBuilderClient } from './vault-worker-client.js';

/** The shared stand-in builder, with each transaction it reads calling this vault's deposit, as a deposit's does. */
const builder = (log: string[]): VaultBuilderClient => {
  const base = anyBuilder(log);
  return {
    ...base,
    readTransaction: async (i) => {
      const read = await base.readTransaction?.(i);
      return read ? { ...read, ...asTheLedgerReads([{ address: VAULT, entryPoint: 'deposit', segments: [1] }]) } : null;
    }
  };
};

describe('THE POOL AND A DEPOSIT', () => {
  const wrapping = recordsKeypairFrom(new Uint8Array(32).fill(3));
  /* Ada's seat: its leaf is her signer id, and the opener of its own copies is on her device, as her wallet hands it. */
  const ADA = aSeat(3);
  const me = {
    signerId: ADA.seat,
    wrappingSecret: wrapping.secret,
    companyKey: new Uint8Array(32).fill(3),
    ownCopy: ADA.open
  };
  /* The pool opened with Ada's seat as the one reader her wallet read, unless a test names its own. */
  type Opened = Parameters<typeof openCompanyVaultPool>;
  const openPool = (
    doors: Opened[0],
    vault: Opened[1],
    check: Opened[2],
    chains?: Opened[4],
    removals?: Opened[5],
    readers: Opened[3] = async () => [readerOf(ADA)]
  ) => openCompanyVaultPool(doors, vault, check, readers, chains, removals);
  const stores = () => {
    const s = new Map<WireRecord, MemorySealedPoolStore>();
    return (r: WireRecord) => s.get(r) ?? s.set(r, new MemorySealedPoolStore()).get(r)!;
  };
  const poolDoors = (service: VaultService, records = stores()) => ({
    ...pacing,
    ...walletReadsTheVault,
    service,
    indexer: indexerOf(service),
    builder: { vaultOnChain: readOnTheDevice },
    me,
    myRecordsKey: 'ff'.repeat(32),
    records,
    signers: async () => [{ id: ADA.seat, wrappingPublicKey: wrapping.publicKey }]
  });

  /* RED WHEN: a nonce secret can be filed with no check of who it is wrapped to - the check made optional again. */
  it('A NONCE SECRET IS NEVER FILED WITHOUT THE CHECK OF WHO IT IS WRAPPED TO', async () => {
    const records = stores();
    const ready = view({ heldByCommittee: true, state: 'AAAA', notes: [], everCreated: [] });
    const noCheck = undefined;
    await expect(
      // @ts-expect-error -- a caller outside the type checker passes no check, and the refusal must still hold
      openPool(poolDoors(serviceFrom([ready], []), records), VAULT, noCheck)
    ).rejects.toThrow();
    expect(await records('nonce-secret').get(VAULT)).toBeNull();
    /* RED WHEN: the pool is filed before the check, so the service's refusal of it speaks before the check's own words. */
    const refused = async () => {
      throw new Error('the readers were refused');
    };
    await expect(openPool(poolDoors(serviceFrom([ready], []), records), VAULT, refused)).rejects.toThrow(
      /the readers were refused/
    );
    expect(await records('pool').get(VAULT)).toBeNull();
    expect(await records('nonce-secret').get(VAULT)).toBeNull();
    const seen: string[][] = [];
    await openPool(
      poolDoors(serviceFrom([ready], []), records),
      VAULT,
      async (readers) => {
        seen.push([...readers]);
      },
      undefined,
      undefined,
      async () => [readerOf(aSeat(0x5c)), readerOf(ADA)]
    );
    /* RED WHEN: the readers a new secret is checked and sealed to are the service's list, not the directory's. */
    expect(seen).toEqual([['5c'.repeat(32), ADA.seat]]);
  });

  it("A NEW VAULT'S SECRET KEPT ON THIS DEVICE IS FILED AGAIN WHEN THE RECORDS HOLD NONE, AND IS KNOWN AS MADE HERE WHEN READ BACK", async () => {
    const ready = view({ heldByCommittee: true, state: 'AAAA', notes: [], everCreated: [] });
    const keptMap = new Map<string, SealedPool>();
    const kept = {
      keep: async (v: string, p: SealedPool) => {
        keptMap.set(v, p);
      },
      held: async (v: string) => keptMap.get(v) ?? null,
      drop: async (v: string) => {
        keptMap.delete(v);
      }
    };
    const first = stores();
    const made = await openPool(
      { ...poolDoors(serviceFrom([ready], []), first), secretKeptHere: kept },
      VAULT,
      nothingToCheck
    );
    expect(made.madeHere).toBe(true);
    const filed = await first('nonce-secret').get(VAULT);
    await kept.keep(VAULT, filed!);
    /* RED WHEN: a secret this device kept, which the service did not file, is replaced by a new one, so a vault whose commitment names it can never be finished. */
    const lost = stores();
    const again = await openPool(
      { ...poolDoors(serviceFrom([ready], []), lost), secretKeptHere: kept },
      VAULT,
      nothingToCheck
    );
    expect([again.secret, again.madeHere]).toEqual([made.secret, true]);
    expect(await lost('nonce-secret').get(VAULT)).toEqual(filed);
    /* RED WHEN: a secret read back from the records that this device kept is taken as one it only read back, so its first secret run cannot be raised from here. */
    const back = await openPool(
      { ...poolDoors(serviceFrom([ready], []), lost), secretKeptHere: kept },
      VAULT,
      nothingToCheck
    );
    expect([back.secret, back.madeHere]).toEqual([made.secret, true]);
    const elsewhere = await openPool(poolDoors(serviceFrom([ready], []), lost), VAULT, nothingToCheck);
    expect(elsewhere.madeHere).toBe(false);
  });

  it('A SECRET THE CHAIN ALREADY HOLDS IS NEVER MADE AFRESH, AND THE ONE THIS WALLET KEPT IS FILED AGAIN AS THE NEWEST WHEN THE CHAIN SHOWS IT', async () => {
    /* Device A made the secret and kept it; its page withheld the filing; the secret was set on the chain. */
    const ready = view({ heldByCommittee: true, state: 'AAAA', notes: [], everCreated: [] });
    const set = view({
      heldByCommittee: true,
      state: 'AAAA',
      notes: [],
      everCreated: [],
      nonceCommitment: '5c'.repeat(32)
    });
    const keptMap = new Map<string, SealedPool>();
    const kept = {
      keep: async (v: string, p: SealedPool) => {
        keptMap.set(v, p);
      },
      held: async (v: string) => keptMap.get(v) ?? null,
      drop: async (v: string) => {
        keptMap.delete(v);
      }
    };
    const onA = stores();
    const made = await openPool(
      { ...poolDoors(serviceFrom([ready], []), onA), secretKeptHere: kept },
      VAULT,
      nothingToCheck
    );
    await kept.keep(VAULT, (await onA('nonce-secret').get(VAULT))!);
    const theChains = async (secret: string) => secret.toLowerCase() === made.secret.toLowerCase();
    /* Device B, same seat, an honest service that holds nothing, no secret kept on B. */
    const service = stores();
    const onB = openPool(poolDoors(serviceFrom([set], []), service), VAULT, nothingToCheck, theChains);
    /* RED WHEN: a device makes a fresh secret over a vault whose secret the chain already holds, so the service's records name one the chain never will. */
    await expect(onB).rejects.toThrow(/already holds a secret[^]*on the device whose wallet made it/);
    expect(await service('nonce-secret').get(VAULT)).toBeNull();
    /* Another secret reached the records meanwhile (filed before the chain held one). */
    await openPool(poolDoors(serviceFrom([ready], []), service), VAULT, nothingToCheck);
    const before = await openPool(poolDoors(serviceFrom([ready], []), service), VAULT, nothingToCheck);
    expect(before.secret).not.toBe(made.secret);
    /* Back on device A with an honest page. */
    const back = await openPool(
      { ...poolDoors(serviceFrom([set], []), service), secretKeptHere: kept },
      VAULT,
      nothingToCheck,
      theChains
    );
    /* RED WHEN: the secret this wallet kept, which the chain shows, is passed over for the records' other one, so the vault's copies are never written. */
    expect([back.secret, back.madeHere]).toEqual([made.secret, true]);
    /* RED WHEN: the kept secret is used but not filed again as the newest, so every other device still reads the one the chain does not hold. */
    expect((await openPool(poolDoors(serviceFrom([set], []), service), VAULT, nothingToCheck, theChains)).secret).toBe(
      made.secret
    );
    /* RED WHEN: a kept secret the chain does not show is filed over a vault whose secret is set. */
    const none = stores();
    await expect(
      openPool(
        { ...poolDoors(serviceFrom([set], []), none), secretKeptHere: kept },
        VAULT,
        nothingToCheck,
        async () => false
      )
    ).rejects.toThrow(/already holds a secret/);
    expect(await none('nonce-secret').get(VAULT)).toBeNull();
  });

  it('A POOL IS OPENED FOR A VAULT PINNED TO THE ACCOUNT WHATEVER KEYS HOLD IT, AND NO EMPTY ONE FOR A VAULT WITH MONEY', async () => {
    /* RED WHEN: opening a vault's pool reads who holds the vault - a committee change left half done would then stop it. */
    await openPool(poolDoors(serviceFrom([oneKey], [])), VAULT, nothingToCheck);
    const records = stores();
    await expect(
      openPool(
        poolDoors(serviceFrom([view({ heldByCommittee: true, everCreated: ['01'] })], []), records),
        VAULT,
        nothingToCheck
      )
    ).rejects.toThrow(/already put money in this vault and it has no pool/);
    expect(await records('pool').get(VAULT)).toBeNull();
  });

  it("A PRIVATE DEPOSIT INTO A VAULT WHOSE COMMITTEE DIFFERS FROM THE ACCOUNT'S GOES AHEAD WHILE THE VAULT IS PINNED TO THE ACCOUNT", async () => {
    const log: string[] = [];
    const records = stores();
    /* Started and pinned to the company's account, and held by other keys than the account is, as the chain shows both. */
    const otherKeys = view({ heldByCommittee: false, started: true, state: 'AAAA', notes: [], everCreated: [] });
    await openPool(poolDoors(serviceFrom([otherKeys], log), records), VAULT, nothingToCheck);
    const e = await depositIntoCompanyVault(
      {
        ...poolDoors(serviceFrom([otherKeys], log), records),
        company: LABEL,
        account: ACCOUNT,
        inFlight: inFlightInMemory(),
        builder: builder(log),
        pay: async () => {
          log.push('paid');
          return { transaction: 'X', leaves: [] };
        }
      },
      VAULT,
      { token: 'ab'.repeat(32), value: 7n }
    ).catch((x) => x);
    /* RED WHEN: a deposit reads who holds the vault - a committee change the service leaves half done would then stop every deposit. */
    expect(e).toBeInstanceOf(DepositNotYetSeen);
    /* The block is read once for the deposit's coin, parameters and count of removals, and again for the count before it is sent. */
    expect(log).toEqual([
      'read the block here',
      `build deposit with ${PARAMS}`,
      'paid',
      'read the block here',
      'sent deposit'
    ]);
  });

  it("A DEPOSIT WHOSE COIN'S COMMITMENTS CANNOT BE WORKED OUT AFTER ITS BUILD STOPS BEFORE THE WALLET IS ASKED, HOLDING NOTHING", async () => {
    /* RED WHEN: the coin's commitments are worked out after the send - a vault worker that stops then reads as a failure, not as a deposit that may have been sent. */
    const log: string[] = [];
    const records = stores();
    const ready = view({ heldByCommittee: true, started: true, state: 'AAAA', notes: [], everCreated: [] });
    await openPool(poolDoors(serviceFrom([ready], log), records), VAULT, nothingToCheck);
    const base = builder(log);
    let built = false;
    const stopsAfterTheBuild: VaultBuilderClient = {
      ...base,
      deposit: async (input) => {
        const done = await base.deposit(input);
        built = true;
        return done;
      },
      commitments: async (input) => {
        if (built)
          throw new VaultAskFailed(
            'commitments',
            'stopped',
            'the part of this page that builds and proves vault transactions stopped before it answered.'
          );
        return base.commitments(input);
      }
    };
    const inFlight = inFlightInMemory<never>();
    const e = await depositIntoCompanyVault(
      {
        ...poolDoors(serviceFrom([ready], log), records),
        company: LABEL,
        account: ACCOUNT,
        inFlight,
        builder: stopsAfterTheBuild,
        pay: async () => {
          log.push('paid');
          return { transaction: 'X', leaves: [] };
        }
      },
      VAULT,
      { token: 'ab'.repeat(32), value: 7n }
    ).catch((x) => x);
    expect(e).toBeInstanceOf(VaultAskFailed);
    expect(log).not.toContain('paid');
    expect(log).not.toContain('sent deposit');
    expect(await inFlight.get(VAULT)).toBeNull();
  });

  it("A DEPOSIT INTO A VAULT THE ACCOUNT HAS NOT ADOPTED, AS THE SIGNER'S OWN WALLET READS IT, IS REFUSED BEFORE A COIN IS CHOSEN", async () => {
    const log: string[] = [];
    const records = stores();
    const fundableView = view({ heldByCommittee: true, started: true, state: 'AAAA', notes: [], everCreated: [] });
    await openPool(poolDoors(serviceFrom([fundableView], log), records), VAULT, nothingToCheck);
    const e = await depositIntoCompanyVault(
      {
        ...poolDoors(serviceFrom([fundableView], log), records),
        company: LABEL,
        account: ACCOUNT,
        inFlight: inFlightInMemory(),
        builder: builder(log),
        onChain: async (v: string) => ({
          ...(await walletReadsTheVault.onChain(v)),
          holders: { ...(await walletReadsTheVault.onChain(v)).holders, adoptedVaults: [] }
        }),
        pay: async () => {
          log.push('paid');
          return { transaction: 'X', leaves: [] };
        }
      },
      VAULT,
      { token: 'ab'.repeat(32), value: 7n }
    ).catch((x: Error) => x);
    /* RED WHEN: money goes into a vault the service's rows name and the account never adopted. */
    expect(messageOf(e)).toMatch(/not one your company's account has adopted/);
    expect(log).toEqual([]);
    expect(await records('deposit-journal').get(VAULT)).toBeNull();
  });

  it('A VAULT TAKES NO MONEY WHILE IT IS NOT STARTED, AND THE WALLET IS NEVER ASKED TO PAY; WHO HOLDS THE ACCOUNT IS NOT ASKED', async () => {
    /* RED WHEN: the fundable answer's check in `depositIntoCompanyVault` is removed or moved after the coin is chosen -
     * the log then carries 'build deposit' and 'paid', and the journal holds a coin for a deposit that cannot land. */
    const log: string[] = [];
    const records = stores();
    const notStarted = view({ heldByCommittee: true, started: false, state: 'AAAA', notes: [], everCreated: [] });
    await openPool(poolDoors(serviceFrom([notStarted], log), records), VAULT, nothingToCheck);
    await expect(
      depositIntoCompanyVault(
        {
          ...poolDoors(serviceFrom([notStarted], log), records),
          company: LABEL,
          account: ACCOUNT,
          inFlight: inFlightInMemory(),
          builder: builder(log),
          pay: async () => {
            log.push('paid');
            return { transaction: 'X', leaves: [] };
          }
        },
        VAULT,
        { token: 'ab'.repeat(32), value: 7n }
      )
    ).rejects.toThrow(/this vault has not been started/);
    expect(log).toEqual([]);
    expect(await records('deposit-journal').get(VAULT)).toBeNull();
    // RED WHEN: who holds the vault is compared with who holds the account; the account here is held by other keys or
    // another threshold, as the signer's own wallet reads it.
    const ready = view({ heldByCommittee: true, started: true, state: 'AAAA', notes: [], everCreated: [] });
    const temporary = async (v: string) => ({
      ...(await walletReadsTheVault.onChain(v)),
      holders: {
        ...(await walletReadsTheVault.onChain(v)).holders,
        committee: [{ tag: 'schnorr', value: walletKey(0x77) }]
      }
    });
    const two = async (v: string) => ({
      ...(await walletReadsTheVault.onChain(v)),
      holders: { ...(await walletReadsTheVault.onChain(v)).holders, threshold: 2 }
    });
    for (const onChain of [temporary, two]) {
      const goes: string[] = [];
      const own = stores();
      await openPool(poolDoors(serviceFrom([ready], goes), own), VAULT, nothingToCheck);
      const e = await depositIntoCompanyVault(
        {
          ...poolDoors(serviceFrom([ready], goes), own),
          onChain,
          company: LABEL,
          account: ACCOUNT,
          inFlight: inFlightInMemory(),
          builder: builder(goes),
          pay: async () => {
            goes.push('paid');
            return { transaction: 'X', leaves: [] };
          }
        },
        VAULT,
        { token: 'ab'.repeat(32), value: 7n }
      ).catch((x) => x);
      expect(e).toBeInstanceOf(DepositNotYetSeen);
      expect(goes).toContain('paid');
    }
  });

  it("A DEPOSIT IS BUILT ON THE PARAMETERS THIS DEVICE READ AT THE WALLET'S INDEXER; WHAT THE SERVICE WOULD SERVE IS NEVER ASKED", async () => {
    const log: string[] = [];
    const asked: string[] = [];
    const records = stores();
    const ready = view({ heldByCommittee: true, started: true, state: 'AAAA', notes: [], everCreated: [] });
    await openPool(poolDoors(serviceFrom([ready], log), records), VAULT, nothingToCheck);
    const doors = poolDoors(serviceFrom([ready], log), records);
    await depositIntoCompanyVault(
      {
        ...doors,
        service: aServiceThatLies(doors.service, asked),
        company: LABEL,
        account: ACCOUNT,
        inFlight: inFlightInMemory(),
        builder: builder(log),
        pay: async () => {
          log.push('paid');
          return { transaction: 'X', leaves: [] };
        }
      },
      VAULT,
      { token: 'ab'.repeat(32), value: 7n }
    ).catch(() => undefined);
    /* RED WHEN: the deposit's block, or the transaction it is looked for in, is asked of the service. */
    expect(asked).toEqual([]);
    /* RED WHEN: the deposit is built with any parameters but those this device read. */
    expect(log.filter((l) => l.startsWith('build'))).toEqual([`build deposit with ${PARAMS}`]);
  });

  it('A DEPOSIT THE CHAIN HAS NOT SHOWN IS NOT RECORDED IN THE POOL, AND SAYS IT MAY STILL LAND', async () => {
    const log: string[] = [];
    const records = stores();
    const ready = view({ heldByCommittee: true, started: true, state: 'AAAA', notes: [], everCreated: [] });
    await openPool(poolDoors(serviceFrom([ready], log), records), VAULT, nothingToCheck);
    const e = await depositIntoCompanyVault(
      {
        ...poolDoors(serviceFrom([ready], log), records),
        company: LABEL,
        account: ACCOUNT,
        inFlight: inFlightInMemory(),
        builder: builder(log),
        pay: async () => {
          log.push('paid');
          return { transaction: 'X', leaves: [] };
        }
      },
      VAULT,
      { token: 'ab'.repeat(32), value: 7n }
    ).catch((x) => x);
    expect(e).toBeInstanceOf(DepositNotYetSeen);
    /* RED WHEN: the deposit is built with anything but the parameters the block read served, or the block is not read. */
    /* The block is read once for the deposit's coin, parameters and count of removals, and again for the count before it is sent. */
    expect(log).toEqual([
      'read the block here',
      `build deposit with ${PARAMS}`,
      'paid',
      'read the block here',
      'sent deposit'
    ]);
    expect((await records('pool').versions(VAULT)).length).toBe(1);
    expect(await records('deposit-journal').get(VAULT)).not.toBeNull();
  });

  it('A DEPOSIT IS NOT SENT WHEN A REMOVAL IS COUNTED WHILE IT IS BUILT AND PAID FOR', async () => {
    const log: string[] = [];
    const records = stores();
    const ready = view({ heldByCommittee: true, started: true, state: 'AAAA', notes: [], everCreated: [] });
    await openPool(poolDoors(serviceFrom([ready], log), records), VAULT, nothingToCheck);
    const base = builder(log);
    /* The coin's read shows no removal; the count read again before the send shows one. */
    const counting: VaultBuilderClient = {
      ...base,
      startStanding: async (i) => {
        const read = await base.startStanding(i);
        return { ...read, standing: { ...read.standing, removals: 1 } };
      }
    };
    const e = await depositIntoCompanyVault(
      {
        ...poolDoors(serviceFrom([ready], log), records),
        company: LABEL,
        account: ACCOUNT,
        inFlight: inFlightInMemory(),
        builder: counting,
        pay: async () => {
          log.push('paid');
          return { transaction: 'X', leaves: [] };
        }
      },
      VAULT,
      { token: 'ab'.repeat(32), value: 7n }
    ).catch((x) => x);
    /* RED WHEN: a deposit whose count moved after the gate is sent under the secret the signer who left holds. */
    expect(e).toBeInstanceOf(VaultSecretBeingChanged);
    expect(log.includes('sent deposit')).toBe(false);
  });

  it('A DEPOSIT IS BUILT WITH THE COIN AND SENDER THE WORKER READ OFF THE CHAIN, AFTER ITS JOURNAL LINE IS FILED', async () => {
    const log: string[] = [];
    const records = stores();
    const ready = view({ heldByCommittee: true, started: true, state: 'AAAA', notes: [], everCreated: [] });
    await openPool(poolDoors(serviceFrom([ready], log), records), VAULT, nothingToCheck);
    const chosen = 'cd'.repeat(32);
    const asked: unknown[] = [];
    const filedBefore: (boolean | null)[] = [];
    const base = builder(log);
    const e = await depositIntoCompanyVault(
      {
        ...poolDoors(serviceFrom([ready], log), records),
        company: LABEL,
        account: ACCOUNT,
        inFlight: inFlightInMemory(),
        builder: {
          ...base,
          depositCoin: async (i) => {
            asked.push(i.money);
            return {
              coin: { nonce: chosen, token: i.money.token, value: i.money.value },
              sender: '9',
              secretMadeAt: 0,
              removals: 0
            };
          },
          deposit: async (i) => {
            filedBefore.push((await records('deposit-journal').get(VAULT)) !== null);
            asked.push([i.coin.nonce, i.sender, i.reference, i.account]);
            return base.deposit(i);
          }
        },
        pay: async () => ({ transaction: 'X', leaves: [] })
      },
      VAULT,
      { token: 'ab'.repeat(32), value: 7n }
    ).catch((x) => x);
    expect(e, 'the stand-in chain never shows the deposit, so the call ends unseen').toBeInstanceOf(DepositNotYetSeen);
    expect(
      asked,
      'RED WHEN: the deposit is built with a coin or sender other than the one the chain read named, or the payer is not named'
    ).toEqual([{ token: 'ab'.repeat(32), value: '7' }, [chosen, '9', '', ACCOUNT]]);
    expect(filedBefore, 'RED WHEN: the journal line is filed after the deposit is built').toEqual([true]);
  });

  it('A DEPOSIT WHOSE CHAIN PARAMETERS CANNOT BE READ CHOOSES NO COIN, BUILDS NOTHING AND ASKS NO WALLET', async () => {
    const ready = view({ heldByCommittee: true, started: true, state: 'AAAA', notes: [], everCreated: [] });
    const COULD_NOT_READ =
      /^the chain's current parameters could not be read for this vault, so no coin was chosen and nothing was built or sent/;
    const ANSWERED_WRONGLY =
      /^the chain your wallet reads answered with something other than this vault's current parameters \(.+\), so no coin was chosen and nothing was built or sent/;
    const refusals: [string, Partial<ChainBehind>][] = [
      [
        'the block cannot be read',
        {
          payoutState: async () => {
            throw new Error('the chain could not be read');
          }
        }
      ],
      [
        'the block names no parameters',
        {
          payoutState: async (v) => ({
            vault: v,
            account: ACCOUNT,
            blockHash: 'B1',
            vaultState: 'V',
            zswapState: 'Z',
            parameters: '',
            accountState: 'A'
          })
        }
      ],
      [
        "the block's parameters are not parameters",
        {
          payoutState: async (v) => ({
            vault: v,
            account: ACCOUNT,
            blockHash: 'B1',
            vaultState: 'V',
            zswapState: 'Z',
            parameters: btoa('not parameters at all, just bytes'),
            accountState: 'A'
          })
        }
      ],
      [
        "the block's parameters are not base64",
        {
          payoutState: async (v) => ({
            vault: v,
            account: ACCOUNT,
            blockHash: 'B1',
            vaultState: 'V',
            zswapState: 'Z',
            parameters: '%%%%',
            accountState: 'A'
          })
        }
      ]
    ];
    for (const [why, over] of refusals) {
      const log: string[] = [];
      const records = stores();
      await openPool(poolDoors(serviceFrom([ready], log), records), VAULT, nothingToCheck);
      /* RED WHEN: the parameters are read after the coin is chosen, or a failed or foreign read is let through -
       * the journal then holds a coin, and the log carries 'build deposit' or 'paid'. */
      const said = await depositIntoCompanyVault(
        {
          ...poolDoors(serviceFrom([ready], log, over), records),
          company: LABEL,
          account: ACCOUNT,
          inFlight: inFlightInMemory(),
          builder: builder(log),
          pay: async () => {
            log.push('paid');
            return { transaction: 'X', leaves: [] };
          }
        },
        VAULT,
        { token: 'ab'.repeat(32), value: 7n }
      ).then(
        () => 'it went ahead',
        (x: Error) => x.message
      );
      /* RED WHEN: a block that cannot be read is called an answer the service got wrong, or the other way round. */
      expect(said, why).toMatch(why === 'the block cannot be read' ? COULD_NOT_READ : ANSWERED_WRONGLY);
      /* RED WHEN: any of a deposit's own refusals is worded for a payment. */
      expect(said, why).not.toMatch(/paid out|payment/i);
      expect(
        log.filter((l) => l !== 'read the block here'),
        why
      ).toEqual([]);
      expect(await records('deposit-journal').get(VAULT), why).toBeNull();
    }
  });

  it("A DEPOSIT'S REFUSAL CARRIES NONE OF THE PAYMENT ROUTE'S WORDS WHEN THE BLOCK CANNOT BE READ", async () => {
    const ready = view({ heldByCommittee: true, started: true, state: 'AAAA', notes: [], everCreated: [] });
    /* What the route the block is read through answers when it refuses, word for word. */
    const routeSays = [
      'this company has no contract on the chain this service can read, so nothing can be paid out.',
      'this deployment reads no chain, so nothing can be paid out.',
      'the chain could not be read for this payment: the indexer is down'
    ];
    for (const said of routeSays) {
      const log: string[] = [];
      const records = stores();
      await openPool(poolDoors(serviceFrom([ready], log), records), VAULT, nothingToCheck);
      const e = await depositIntoCompanyVault(
        {
          ...poolDoors(
            serviceFrom([ready], log, {
              payoutState: async () => {
                throw new Error(said);
              }
            }),
            records
          ),
          company: LABEL,
          account: ACCOUNT,
          inFlight: inFlightInMemory(),
          builder: builder(log),
          pay: async () => {
            log.push('paid');
            return { transaction: 'X', leaves: [] };
          }
        },
        VAULT,
        { token: 'ab'.repeat(32), value: 7n }
      ).catch((x: Error) => x);
      expect(messageOf(e), said).toMatch(/current parameters could not be read.*no coin was chosen/);
      /* RED WHEN: the route's own refusal is carried into the deposit's, so a deposit says nothing can be paid out. */
      expect(messageOf(e), said).not.toMatch(/paid out|payment/i);
      expect(
        log.filter((l) => l !== 'read the block here'),
        said
      ).toEqual([]);
      expect(await records('deposit-journal').get(VAULT), said).toBeNull();
    }
  });

  it("PARAMETERS OF A VERSION THIS PAGE DOES NOT BUILD WITH ARE REFUSED BEFORE A COIN'S JOURNAL LINE IS FILED", async () => {
    const ready = view({ heldByCommittee: true, started: true, state: 'AAAA', notes: [], everCreated: [] });
    for (const other of ['v7', 'v9', 'v80', 'v']) {
      const log: string[] = [];
      const records = stores();
      const served = btoa(`midnight:ledger-parameters[${other}]:stand-in`);
      await openPool(poolDoors(serviceFrom([ready], log), records), VAULT, nothingToCheck);
      const e = await depositIntoCompanyVault(
        {
          ...poolDoors(
            serviceFrom([ready], log, {
              payoutState: async (v) => ({
                vault: v,
                account: ACCOUNT,
                blockHash: 'B1',
                vaultState: 'V',
                zswapState: 'Z',
                parameters: served,
                accountState: 'A'
              })
            }),
            records
          ),
          company: LABEL,
          account: ACCOUNT,
          inFlight: inFlightInMemory(),
          builder: builder(log),
          pay: async () => {
            log.push('paid');
            return { transaction: 'X', leaves: [] };
          }
        },
        VAULT,
        { token: 'ab'.repeat(32), value: 7n }
      ).catch((x: Error) => x);
      /* RED WHEN: only the header's start is checked, so another version reaches the worker after the journal line is filed. */
      expect(messageOf(e), other).toMatch(
        /different ledger version from the one this page builds deposits with, so no coin was chosen, nothing was built or sent/
      );
      expect(messageOf(e), other).not.toMatch(/paid out|payment/i);
      expect(
        log.filter((l) => l !== 'read the block here'),
        other
      ).toEqual([]);
      expect(await records('deposit-journal').get(VAULT), other).toBeNull();
    }
  });
});
