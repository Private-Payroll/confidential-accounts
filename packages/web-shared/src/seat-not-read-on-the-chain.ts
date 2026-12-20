/** What a device makes of its read of which seat each invitation's proposal took: a read not made, which reading again
 * may resolve, or a seating refused for good, which it does not. */
import { JoinedAsks } from './company-view-batch.js';

/** The seat each proposal asked about took on the chain, by its identity, null where none: the door every reader asks through. */
export type InvitedSeatsRead = (proposals: readonly string[]) => Promise<Readonly<Record<string, string | null>>>;

const LEFT_OUT = "the chain's read of the seats invitations took left a proposal out, so none of its answers is kept";

/** `read` with the proposals asked in one turn joined into asks of at most 256, each answer kept so a proposal is asked
 * once; a read that fails or leaves one out keeps nothing and fails every reader that asked. */
export const seatsAskedTogether = (read: InvitedSeatsRead): InvitedSeatsRead => {
  const joined = new JoinedAsks<string, string | null>(
    (p) => p,
    async (part) => {
      const answered = await read(part);
      if (typeof answered !== 'object' || answered === null || part.some((p) => !Object.hasOwn(answered, p)))
        throw new Error(LEFT_OUT);
      return part.map((p) => answered[p] ?? null);
    }
  );
  return async (proposals) => {
    const seats = await joined.many(proposals);
    return Object.freeze(Object.fromEntries(proposals.map((p, i) => [p, seats[i] ?? null])));
  };
};

/** The names each stop is noted under; a name crosses the vault worker with its words, where a class does not. */
export const SEAT_READ_STOP = {
  notRead: 'SeatNotReadOnTheChain',
  noIndexer: 'NoIndexerToReadTheChain',
  refused: 'SeatingRefusedOnTheChain',
  proposalsNotRead: 'proposals-not-read'
} as const;

/** What stopped a waiting seat from being read when the company's proposals could not be read from the service. */
export const PROPOSALS_NOT_READ = SEAT_READ_STOP.proposalsNotRead;

/** A read of the chain or of the company's proposals that could not be made: it says nothing about the seat itself,
 * so pressing again reads again. */
export class SeatNotReadOnTheChain extends Error {
  /** Set when its words are its own, which say nothing was sent; words given in their place make no such claim. */
  readonly nothingWasSent: boolean;
  constructor(said?: string) {
    super(
      said ??
        "This device could not read from the network which seat this invitation's proposal took, so nobody was admitted yet. " +
          'Nothing was sent. Press again to read the network again.'
    );
    this.name = SEAT_READ_STOP.notRead;
    this.nothingWasSent = said === undefined;
  }
}

/** Thrown when the person's wallet names no indexer to read the chain through: pressing again cannot resolve it. */
export class NoIndexerToReadTheChain extends Error {
  constructor() {
    super(
      "your wallet did not name the indexer it reads the network through, so which seat an invitation's proposal took was not " +
        'read. Nothing was changed. Open your wallet, check its network, and reload the page'
    );
    this.name = SEAT_READ_STOP.noIndexer;
  }
}

/** A seating the chain shows that this device must not tell as any seat; reading again shows the same, so its words
 * name what the company does about it. */
export class SeatingRefusedOnTheChain extends Error {
  constructor(said: string) {
    super(said);
    this.name = SEAT_READ_STOP.refused;
  }
}

/** Two seatings closed one proposal. */
export const TWO_SEATINGS =
  "two seats were taken on the account under one invitation's proposal, so which is the invited person's was not " +
  'decided, and reading again will not change it. The company removes the seat it did not mean, then reads again';

/** A seating transaction that does not read as one closed proposal and one seat. */
export const UNREAD_SEATING =
  'a seat taken on the account was read from a transaction that does not show one invitation and one seat, so ' +
  'which invitation it answered was not decided, and reading again will not change it. The company removes that seat and invites ' +
  'the person again';

/**
 * Whether anything that stopped the read of the seats people wait for was a read this device could not make, told by
 * the name each stop was noted under (`SEAT_READ_STOP`: the class name is the stop word a roster notes for it). A request refused on what it carries, or a seating refused for good, is no such stop.
 */
export const aReadNotMade = (stopped: readonly string[]): boolean =>
  stopped.some((x) => x === SEAT_READ_STOP.notRead || x === SEAT_READ_STOP.noIndexer || x === PROPOSALS_NOT_READ);

/** The seat each proposal took, asked through `door`, only when the answer holds every proposal asked about.
 * @throws SeatNotReadOnTheChain for a read not made; a missing indexer or a seating refused for good as thrown */
export const seatsTakenAsked = async (
  door: InvitedSeatsRead | undefined,
  proposals: readonly string[],
  said?: string
): Promise<Readonly<Record<string, string | null>>> => {
  if (door === undefined) throw new SeatNotReadOnTheChain(said);
  let answered: Readonly<Record<string, string | null>>;
  try {
    answered = await door(proposals);
  } catch (e) {
    const name = typeof e === 'object' && e !== null && 'name' in e ? e.name : undefined;
    if (name === SEAT_READ_STOP.noIndexer || name === SEAT_READ_STOP.refused) throw e;
    throw new SeatNotReadOnTheChain(said);
  }
  /* A read of the chain answers every proposal asked about, null where it shows no seat taken; one that answers less did not read it. */
  if (typeof answered !== 'object' || answered === null || proposals.some((p) => !Object.hasOwn(answered, p)))
    throw new SeatNotReadOnTheChain(said);
  return answered;
};
