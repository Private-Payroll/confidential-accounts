/** A private deposit's coin is chosen on the signer's own device; the server is sent only sealed records it cannot open. */
import { canonical, type Hex } from '../../../src/core/crypto.js';
import {
  currentDepositNonceKey,
  keepsEveryEpochOf,
  type NonceSecretReader,
  type OpenedNonceSecrets,
  openNonceSecrets,
  recordsKeypairFrom,
  refileNonceSecret,
  startNonceSecret,
  startNonceSecretAgain
} from '../../../src/midnight/company-nonce-secret.js';
import { claimNewDepositCoin, type DepositCoin, type DepositMoney } from '../../../src/midnight/deposit-nonce.js';
import type { WireRecord } from '../../../src/midnight/sealed-record-wire.js';
import {
  attemptKey,
  DepositJournalInStore,
  noteKey,
  type PaymentStep,
  paymentStep,
  spentNotesKey,
  stepOfLine
} from '../../../src/midnight/vault-journal.js';
import type { Note } from '../../../src/midnight/vault-notes.js';
import {
  assertNoSignerWouldLoseAccess,
  type FiledPoolVersion,
  openPool,
  type PassedOverVersion,
  type PoolSigner,
  sealedCoin,
  SealedNotePool,
  type SealedPageKind,
  type SealedPages,
  type SealedPool,
  type SealedPoolStore,
  sealPool
} from '../../../src/midnight/vault-pool.js';
import { versionsAsFiledOf } from './http-sealed-pool-store.js';
import { secretMustChange } from './who-holds-the-vaults-secret.js';

/** The signer this device acts for, with what their device holds. */
export interface DeviceSigner {
  /** Their seat's id, which their copies of the pool's key are filed under. */
  readonly signerId: string;
  /** The secret their copies of the pool and journals are wrapped to. */
  readonly wrappingSecret: Hex;
  /** The key their wallet released for the vault's company. */
  readonly companyKey: Uint8Array;
}

/** Where this device reads and files a vault's records: the product's server, sealed. */
export type DeviceRecords = (record: WireRecord) => SealedPoolStore;

/** What the chain says about the vault, read on this device before a deposit. */
export interface VaultAsRead {
  /** The ledger's commitment of every coin the chain has ever created for the vault. */
  readonly everCreated: ReadonlySet<string>;
  /** The ledger's commitment of a coin owned by the vault. */
  readonly outputCommitmentOf: (coin: DepositCoin) => Promise<string> | string;
  /**
   * Whether `secret` is the one the vault's commitment on the chain names, in
   * the same state the deposit is built against.
   */
  readonly secretIsTheVaults: (secret: Hex) => Promise<boolean> | boolean;
  /** Whether the vault holds this coin now. */
  readonly heldNow: (coin: DepositCoin) => Promise<boolean> | boolean;
  /** The removals and re-seats the company's account has counted, read after the vault. */
  readonly removals: number;
  /** The account's removal count before the block that set the vault's secret (`whenTheSecretWasSetHere`). */
  readonly secretSet: () => Promise<number>;
}

/** A deposit refused because a signer has left since the vault's secret was set and may hold it; it clears once a signer
 * who stays has the new secret set and filed, or the record filed again with the account's count. */
export class VaultSecretBeingChanged extends Error {
  constructor(readonly vault: Hex) {
    super(
      "a signer has left this company since this vault's secret was last changed, so a deposit made under it could be " +
        'recognised by them. Nothing is filed or deposited. Deposits into this vault resume once its new secret is set and ' +
        'filed. A signer who stays presses Change vault secrets on the Signers page to start it. Once the other signers ' +
        'approve it, the next action a signer who stays takes in their wallet files it.'
    );
    this.name = 'VaultSecretBeingChanged';
  }
}

/** The public half of this signer's records key, which is what other signers wrap the vault's nonce secret to. */
export const recordsReaderOf = (companyKey: Uint8Array): NonceSecretReader => ({
  publicKey: recordsKeypairFrom(companyKey).publicKey
});

/** Starts a vault's nonce secret here, filed only sealed and wrapped to every signer given (this one included), good for
 * the account's removal count `removals`. */
export async function startVaultNonceSecretOnThisDevice(
  vault: Hex,
  me: DeviceSigner,
  others: readonly NonceSecretReader[],
  records: DeviceRecords,
  /** Every coin the chain has ever created for the vault, as read now. */
  everCreated: ReadonlySet<string>,
  removals = 0
): Promise<SealedPool> {
  const store = records('nonce-secret');
  if (await store.get(vault)) {
    throw new Error(
      'this vault already has a nonce secret. Starting another would make deposits nobody else can name. ' +
        'Nothing is written.'
    );
  }
  if (everCreated.size > 0) {
    /* A vault with money in it and no secret has lost it, or was funded some other way: a new one would leave every
     * earlier deposit named by nothing. */
    throw new Error(
      'the chain has already made coins for this vault, and no nonce secret is filed for it. That is a ' +
        'record that has been lost, or a vault funded before its deposits were derived from a nonce secret, ' +
        'not a new vault. Nothing is written. If the company keeps a copy of the vault\x27s nonce secret, ' +
        'file that copy again. A vault funded before nonce secrets existed has none, and cannot take a ' +
        'private deposit from this device: deposit into a new vault instead.'
    );
  }
  const made = startNonceSecret(vault, [recordsReaderOf(me.companyKey), ...others], removals);
  await store.put(vault, made);
  return made;
}

/** A store that can also list every version as filed, without the check of who filed it. */
interface ListsAsFiled {
  versionsAsFiled(vault: string): Promise<readonly FiledPoolVersion[]>;
}

/** What became of the records' newest nonce secret against the vault's own commitment. */
type ChainsSecret =
  /** The newest version this device believes holds the secret the vault's commitment names. */
  | 'the-newest'
  /** A filed version holding the vault's secret was filed again, as the newest, under this device's own seat. */
  | 'filed-again'
  /** No filed version this device can open holds the secret the vault's commitment names. */
  | 'none-names-it';

/** Makes the records' newest nonce secret the one the vault's commitment names: the newest version this signer opens whose
 * secret the chain vouches for, dropping no epoch a newer version holds, is filed again as the newest under this seat. */
export async function fileTheChainsSecretAsTheNewest(input: {
  readonly vault: Hex;
  readonly me: DeviceSigner;
  readonly records: DeviceRecords;
  /** Whether `secret` is the one the vault's commitment names; never for a vault whose commitment is unset. */
  readonly secretIsTheVaults: (secret: Hex) => Promise<boolean> | boolean;
}): Promise<ChainsSecret> {
  const store = input.records('nonce-secret');
  const opener = recordsKeypairFrom(input.me.companyKey);
  const newestSecretOf = (rec: SealedPool): Hex | null => {
    try {
      const opened = openNonceSecrets(rec, input.vault, opener);
      return opened.secrets[opened.secrets.length - 1]!;
    } catch {
      return null;
    }
  };
  /* A newest version that does not read is believed by nobody, so every version is read as filed. */
  const believed = await store.get(input.vault).catch(() => null);
  if (believed !== null) {
    const s = newestSecretOf(believed);
    if (s !== null && (await input.secretIsTheVaults(s))) return 'the-newest';
  }
  const all = await versionsAsFiledOf(store, input.vault);
  if (all.length === 0) return 'none-names-it';
  const newestVersion = all[all.length - 1]!.version;
  const openedOf = (rec: SealedPool): OpenedNonceSecrets | null => {
    try {
      return openNonceSecrets(rec, input.vault, opener);
    } catch {
      return null; // a version this signer cannot open says nothing about which epochs a re-file keeps
    }
  };
  const believedOpened = believed === null ? null : openedOf(believed);
  const newer: OpenedNonceSecrets[] = believedOpened === null ? [] : [believedOpened];
  for (let i = all.length - 1; i >= 0; i -= 1) {
    /* A version the company's records passed over carries no bytes here. */
    const v: FiledPoolVersion | PassedOverVersion = all[i]!;
    if (v.neverEntered === true) continue;
    const candidate = openedOf(v.sealed);
    const s = candidate === null ? null : candidate.secrets[candidate.secrets.length - 1]!;
    if (candidate !== null && newer.some((n) => !keepsEveryEpochOf(candidate, n))) continue;
    if (candidate !== null) newer.push(candidate);
    if (s === null || !(await input.secretIsTheVaults(s))) continue;
    await store.put(input.vault, refileNonceSecret(v.sealed, input.vault, opener, newestVersion + 1));
    return 'filed-again';
  }
  return 'none-names-it';
}

/** What became of the vault's pool against the notes the chain holds for it. */
export interface PoolTheChainHolds {
  readonly answer:
    /** The pool this device believes agrees with the chain, and no version filed above it was passed over: nothing filed. */
    | 'the-newest'
    /** The pool was filed again as the newest, under this device's own seat, from what the chain vouches for. */
    | 'filed-again'
    /** The pool this device believes holds a note the chain does not, and no version passed over names anything to file. */
    | 'none-vouched';
  /** The journals filed again, each carrying forward every passed-over line the chain vouches for. */
  readonly journals: readonly ('payment-journal' | 'deposit-journal')[];
  /** What this device could not take from a passed-over version, in words a person can act on; never empty when a
   * landed payment's change is missing from what was filed, or a journal could not be filed again. */
  readonly said: readonly string[];
}

/** What a re-file of a vault's records from what the chain vouches for reads, files and asks. */
interface FiledAgainFromTheChain {
  readonly vault: Hex;
  readonly me: Pick<DeviceSigner, 'signerId' | 'wrappingSecret'>;
  readonly records: DeviceRecords;
  /** Everybody who must be able to open what this files: the pool's signers. */
  readonly signers: () => Promise<readonly PoolSigner[]>;
  /** Whether the chain holds the vault's commitment to `note`, as this device's vault worker reads it. */
  readonly held: (note: Note) => Promise<boolean>;
  /** The coin a payment line keeps as change, worked out with the vault's own functions and secret; null for none. */
  readonly changeOf?: (step: PaymentStep) => Promise<Note | null>;
}

/** Words for a journal this device could not file again from what the chain vouches for: what failed, and what clears
 * it. While a version filed above the one believed is passed over, nothing is added to that journal. */
const notFiledAgain = (record: 'payment-journal' | 'deposit-journal', e: unknown): string =>
  `this vault's ${record === 'deposit-journal' ? 'deposit' : 'payment'} journal could not be filed again from what the chain ` +
  `vouches for (${e instanceof Error ? e.message : String(e)}), so no line is added to it while a version a seat that ` +
  'left filed sits above the one believed; the next read of this vault by a seat that may file its records tries again';

/** The same step, keyed as every other reader of the payment journal keys it. */
const stepKey = (a: PaymentStep): string => attemptKey(stepOfLine(a));

/** The page of `record` sealed in `rec`, opened with this signer's own key; null when it does not open as that page. */
const openedPage = <K extends SealedPageKind>(
  input: FiledAgainFromTheChain,
  rec: SealedPool,
  record: K,
  store: SealedPoolStore
): SealedPages[K] | null => {
  try {
    return openPool(rec, input.me.signerId, input.me.wrappingSecret, {
      record,
      unlabelled: store.unlabelledRecordsFiled === true ? 'accept' : 'refuse'
    });
  } catch {
    return null; // a version this signer cannot open names nothing it may take
  }
};

/** The version of `record` this device believes, and whether a version filed above it was passed over: one read. */
const believedOf = async (input: FiledAgainFromTheChain, record: SealedPageKind) => {
  const store = input.records(record);
  const believed = await store.get(input.vault);
  const filed = store.filedPast?.(input.vault);
  return { store, believed, above: filed !== undefined && filed > (believed?.version ?? 0) };
};

/** Every version of a record a device passes over, wherever it sits, with its bytes as filed, and the newest version filed. */
const passedOverIn = async (input: FiledAgainFromTheChain, store: SealedPoolStore & Partial<ListsAsFiled>) => {
  const judged = await store.versions(input.vault);
  const passed = new Set(judged.filter((v) => v.neverEntered === true).map((v) => v.version));
  const asFiled =
    passed.size === 0 || typeof store.versionsAsFiled !== 'function' ? [] : await store.versionsAsFiled(input.vault);
  return {
    passed: asFiled.filter((v) => passed.has(v.version)),
    newest: judged.length === 0 ? 0 : judged[judged.length - 1]!.version
  };
};

const heldAll = async (input: FiledAgainFromTheChain, notes: readonly Note[]): Promise<boolean> => {
  for (const n of notes) if (!(await input.held(n))) return false;
  return true;
};

const goneAll = async (input: FiledAgainFromTheChain, notes: readonly Note[]): Promise<boolean> => {
  for (const n of notes) if (await input.held(n)) return false;
  return true;
};

/** Files `page` as the next version of `record`, wrapped to the pool's signers, never dropping a signer it was wrapped to. */
const refile = async <K extends SealedPageKind>(
  input: FiledAgainFromTheChain,
  store: SealedPoolStore,
  believed: SealedPool | null,
  page: SealedPages[K],
  version: number,
  record: K
): Promise<void> => {
  const to = await input.signers();
  if (believed !== null)
    assertNoSignerWouldLoseAccess(
      believed.wrapped.map((w) => w.signerId),
      to.map((x) => x.id)
    );
  await store.put(input.vault, sealPool(input.vault, page, to, version, record));
};

/** A passed-over payment line carried into the journal filed again: as filed, and as read where it reads in full. */
interface LandedLine {
  readonly filed: unknown;
  readonly step: PaymentStep | null;
}

/** What the landed read carries, and what it could not judge, in words. */
interface LandedRead {
  readonly lines: readonly LandedLine[];
  readonly said: readonly string[];
}

const spentNotes = paymentStep.pick({ spent: true, further: true });

/** A payment line as read, with the one key it is carried by: its step's where it reads in full, else its spent notes',
 * else its bytes as sealed. */
const lineRead = (filed: unknown) => {
  const step = paymentStep.safeParse(filed);
  const notes = spentNotes.safeParse(filed);
  return {
    step: step.success ? step.data : null,
    spends: notes.success ? [notes.data.spent, ...(notes.data.further ?? [])] : null,
    key: step.success
      ? stepKey(step.data)
      : notes.success
        ? `spends:${spentNotesKey(notes.data)}`
        : `filed:${canonical(filed)}`
  };
};

const passedOverLine = (version: number, what: string): string =>
  `version ${version} of this vault's payment journal, filed by a seat past the boundary its leaving keeps, ${what}`;

/** The passed-over payment lines to carry, each once and as filed: every line the chain shows landed (every note it spent
 * is gone), and every line whose spent notes do not read. A chain read that fails is thrown, so nothing is filed from it. */
const landedPaymentsIn = async (input: FiledAgainFromTheChain): Promise<LandedRead> => {
  const lines: LandedLine[] = [];
  const said: string[] = [];
  const seen = new Set<string>();
  const store = input.records('payment-journal');
  for (const v of (await passedOverIn(input, store)).passed) {
    for (const filed of openedPage(input, v.sealed, 'payment-journal', store)?.attempts ?? []) {
      const { step, spends, key } = lineRead(filed);
      if (seen.has(key) || (spends !== null && !(await goneAll(input, spends)))) continue;
      seen.add(key);
      lines.push({ filed, step });
      if (spends === null)
        said.push(passedOverLine(v.version, 'holds a line that spends notes that do not read; it is carried as filed'));
      else if (step === null)
        said.push(
          passedOverLine(v.version, 'holds a landed line not read in full, carried as filed; its change is not checked')
        );
    }
  }
  return { lines, said };
};

/** The payment journal filed again when a version above the one believed was passed over: its lines and every passed-over
 * line the landed read carries, each as filed. */
const paymentJournalFiledAgain = async (
  input: FiledAgainFromTheChain,
  landed: () => Promise<readonly LandedLine[]>
): Promise<boolean> => {
  const payments = await believedOf(input, 'payment-journal');
  if (!payments.above) return false;
  const believedLines =
    payments.believed === null
      ? []
      : (openedPage(input, payments.believed, 'payment-journal', payments.store)?.attempts ?? []);
  const believedKeys = new Set(believedLines.map((l) => lineRead(l).key));
  const carried = [
    ...believedLines,
    ...(await landed()).filter((l) => !believedKeys.has(lineRead(l.filed).key)).map((l) => l.filed)
  ];
  const { newest } = await passedOverIn(input, payments.store);
  await refile(input, payments.store, payments.believed, { attempts: carried }, newest + 1, 'payment-journal');
  return true;
};

/** The deposit journal filed again when a version above the one believed was passed over: its lines and every passed-over
 * line whose coin the chain holds, each carried as filed. */
const depositJournalFiledAgain = async (input: FiledAgainFromTheChain): Promise<boolean> => {
  const deposits = await believedOf(input, 'deposit-journal');
  if (!deposits.above) return false;
  const carried = [
    ...(deposits.believed === null
      ? []
      : (openedPage(input, deposits.believed, 'deposit-journal', deposits.store)?.notes ?? []))
  ];
  const kept = new Set(carried.map((l) => noteKey(sealedCoin.parse(l))));
  const { passed, newest } = await passedOverIn(input, deposits.store);
  for (const v of passed) {
    for (const line of openedPage(input, v.sealed, 'deposit-journal', deposits.store)?.notes ?? []) {
      const coin = sealedCoin.parse(line);
      if (kept.has(noteKey(coin)) || !(await input.held(coin))) continue;
      carried.push(line);
      kept.add(noteKey(coin));
    }
  }
  await refile(input, deposits.store, deposits.believed, { notes: carried }, newest + 1, 'deposit-journal');
  return true;
};

/** Every note the chain holds from the pool believed and from each passed-over version this signer opens; a version that
 * does not open, or names a note twice, gives nothing, and that is said. */
const notesTheChainHolds = async (
  input: FiledAgainFromTheChain,
  believed: readonly Note[],
  passed: readonly FiledPoolVersion[],
  store: SealedPoolStore,
  said: string[]
): Promise<Map<string, Note>> => {
  const taken = new Map<string, Note>();
  for (const n of believed) if (await input.held(n)) taken.set(noteKey(n), n);
  for (const v of passed) {
    const notes = openedPage(input, v.sealed, 'pool', store)?.notes;
    if (notes === undefined) {
      said.push(
        `version ${v.version} of this vault's pool, filed by a seat past the boundary its leaving keeps, does not open ` +
          "with this signer's key, so none of its notes is taken"
      );
      continue;
    }
    if (new Set(notes.map((n) => n.nonce.toLowerCase())).size !== notes.length) {
      said.push(
        `version ${v.version} of this vault's pool, filed by a seat past the boundary its leaving keeps, names a note ` +
          'more than once, so it is not a pool and none of its notes is taken'
      );
      continue;
    }
    for (const n of notes) if (!taken.has(noteKey(n)) && (await input.held(n))) taken.set(noteKey(n), n);
  }
  return taken;
};

/** Each landed payment's change: taken from the line where the chain holds it; said where nothing taken holds it. */
const changeOfLanded = async (
  input: FiledAgainFromTheChain,
  landed: readonly LandedLine[],
  taken: Map<string, Note>,
  said: string[]
): Promise<void> => {
  for (const { step: line } of landed) {
    if (line === null) continue;
    const spentValue = [line.spent, ...(line.further ?? [])].reduce((a, n) => a + n.value, 0n);
    const keeps = spentValue - (line.step === 'merge' ? 0n : line.amount);
    if (keeps <= 0n) continue;
    const change = input.changeOf === undefined ? null : await input.changeOf(line);
    if (change !== null && !taken.has(noteKey(change)) && (await input.held(change))) {
      taken.set(noteKey(change), change);
      said.push(
        `a payment a seat that left carried out after its removal was raised kept ${keeps} as change, and no pool it ` +
          "filed holds that change; the chain holds it, so it is taken from the payment journal's line"
      );
      continue;
    }
    if (
      ![...taken.values()].some((n) => n.token.toLowerCase() === line.spent.token.toLowerCase() && n.value === keeps)
    ) {
      said.push(
        `a payment a seat that left carried out after its removal was raised landed - every note it spent is gone from the ` +
          `chain - and kept ${keeps} as change, which no pool this device can take holds. The chain holds that change: a ` +
          'rebuild of the vault from its journals and the chain names it'
      );
    }
  }
};

/** The pool filed again when the one believed holds a note the chain does not, or a version above it was passed over. */
const poolFiledAgain = async (
  input: FiledAgainFromTheChain,
  landed: () => Promise<readonly LandedLine[]>,
  said: string[]
): Promise<PoolTheChainHolds['answer']> => {
  const pool = await believedOf(input, 'pool');
  const believedNotes =
    pool.believed === null ? [] : (openedPage(input, pool.believed, 'pool', pool.store)?.notes ?? []);
  const contradicted = !(await heldAll(input, believedNotes));
  if (!contradicted && !pool.above) return 'the-newest';
  const { passed, newest } = await passedOverIn(input, pool.store);
  if (passed.length === 0) return contradicted ? 'none-vouched' : 'the-newest';
  const taken = await notesTheChainHolds(input, believedNotes, passed, pool.store, said);
  await changeOfLanded(input, await landed(), taken, said);
  await refile(input, pool.store, pool.believed, { notes: [...taken.values()] }, newest + 1, 'pool');
  return 'filed-again';
};

/** Files the vault's pool and journals again under this device's own seat from what the chain vouches for, over every
 * version a device passes over, so no later write is built on a version no device believes (`passedOverAbove`). */
export async function fileThePoolTheChainHolds(input: FiledAgainFromTheChain): Promise<PoolTheChainHolds> {
  const said: string[] = [];
  const journals: ('payment-journal' | 'deposit-journal')[] = [];
  let landedRead: Promise<readonly LandedLine[]> | undefined;
  const landed = () =>
    (landedRead ??= landedPaymentsIn(input).then((read) => {
      said.push(...read.said);
      return read.lines;
    }));
  /* A journal this device cannot read or file now is left as it is and said, and nothing is appended to it until it is. */
  try {
    if (await paymentJournalFiledAgain(input, landed)) journals.push('payment-journal');
  } catch (e) {
    said.push(notFiledAgain('payment-journal', e));
  }
  try {
    if (await depositJournalFiledAgain(input)) journals.push('deposit-journal');
  } catch (e) {
    said.push(notFiledAgain('deposit-journal', e));
  }
  const answer = await poolFiledAgain(input, landed, said);
  return { answer, journals, said };
}

/** A fresh first secret in place of one nothing vouches for, filed as the next version after `filed`; only for a vault the
 * chain has made nothing for, and refused when another version was filed since. */
export async function startVaultNonceSecretAgainOnThisDevice(
  vault: Hex,
  me: DeviceSigner,
  others: readonly NonceSecretReader[],
  records: DeviceRecords,
  everCreated: ReadonlySet<string>,
  filed: SealedPool,
  removals = 0
): Promise<SealedPool> {
  if (everCreated.size > 0) {
    throw new Error(
      'the chain has already made coins for this vault, so its secret is not replaced. Nothing is written.'
    );
  }
  const store = records('nonce-secret');
  const newest = await store.get(vault);
  if (newest === null || newest.version !== filed.version) {
    throw new Error(
      'another secret was filed for this vault while this one was being checked. Nothing is written; try again.'
    );
  }
  const made = startNonceSecretAgain(filed, vault, [recordsReaderOf(me.companyKey), ...others], removals);
  await store.put(vault, made);
  return made;
}

/** Chooses a private deposit's coin on this device, files its journal line sealed and signed, and returns the coin for
 * this device to build the deposit's transaction with. */
export async function depositCoinOnThisDevice(input: {
  readonly vault: Hex;
  readonly money: DepositMoney;
  readonly me: DeviceSigner;
  /** Everybody the pool and the journals are wrapped to. */
  readonly signers: () => Promise<readonly PoolSigner[]>;
  readonly records: DeviceRecords;
  readonly chain: VaultAsRead;
}): Promise<{ readonly coin: DepositCoin; readonly slot: number; readonly epoch: number }> {
  const { vault, me } = input;
  const opener = recordsKeypairFrom(me.companyKey);
  /* Only the newest version: a signer with no copy in it has left, and a deposit under a secret they can still open is one
   * they could go on confirming. */
  const newest = await input.records('nonce-secret').get(vault);
  if (newest === null) {
    throw new Error(
      'this vault has no nonce secret yet, so a private deposit would be one the company could not name ' +
        'again. Nothing is filed or deposited. Start the vault\x27s nonce secret first.'
    );
  }
  const secrets = openNonceSecrets(newest, vault, opener);
  if (!Number.isSafeInteger(input.chain.removals) || input.chain.removals < 0) {
    throw new Error(
      'how many signers the company has removed was not read from the chain, so nothing is filed or deposited. Try again.'
    );
  }
  /*
   * **NO DEPOSIT UNDER A SECRET A LEAVER MAY HOLD, CHECKED BEFORE THE JOURNAL AND THE CLAIM**, so a refused deposit
   * leaves no line. It rests on the chain's counts, never on what a version says of itself (`secretMustChange`).
   */
  if (
    (await secretMustChange({ opened: secrets, chainRemovals: input.chain.removals, set: input.chain.secretSet })) !==
    null
  )
    throw new VaultSecretBeingChanged(vault);
  if (!(await input.chain.secretIsTheVaults(secrets.secrets[secrets.secrets.length - 1]!))) {
    throw new Error(
      'the secret the company\x27s records hold for this vault is not the one the vault holds on the chain, so a ' +
        'deposit made under it could be traced by whoever made it. Nothing is filed or deposited; contact support.'
    );
  }
  const journal = new DepositJournalInStore(
    input.records('deposit-journal'),
    vault,
    { id: me.signerId, wrappingSecret: me.wrappingSecret },
    input.signers,
    currentDepositNonceKey(secrets)
  );
  const pool = new SealedNotePool(
    input.records('pool'),
    { signerId: me.signerId, wrappingSecret: me.wrappingSecret },
    input.signers
  );
  const { coin, slot } = await claimNewDepositCoin({
    vault,
    money: input.money,
    journal,
    nonceAt: (m, s) => journal.nonceAt(vault, m, s),
    everCreated: input.chain.everCreated,
    outputCommitmentOf: input.chain.outputCommitmentOf,
    heldNow: input.chain.heldNow,
    poolHoldsTheNonce: async (nonce) => (await pool.load(vault)).notes.some((n) => n.nonce === nonce)
  });
  return { coin, slot, epoch: secrets.epoch };
}
