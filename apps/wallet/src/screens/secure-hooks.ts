// The steps of cutting a wallet into pieces: the plan, the cards, and one piece read back before anything is written down.
import type { PieceSet, Secret } from 'midnight-identity';
import { checkPlan, toBase64Url, warningsFor } from 'midnight-identity';
import { enoughLeft, walletIdOf } from 'midnight-identity/store';
import { useMemo, useState } from 'react';
import { flushSync } from 'react-dom';
import { useText } from 'vaults-ui';

import { piecesOf, placePieces } from '../accounts/pieces.js';
import { describeFailure } from '../lib/failure-text.js';
import { whyIn } from '../lib/storage-words.js';
import { useSession } from '../session.js';
import { piecesOfTheWallet } from '../session/asked-first.js';
import { askToBeKept } from '../session/kept-by-the-browser.js';
import type { Row } from './secure-plan.js';
import { DEFAULT_CANDIDATES, holderOf, normalise, planFromCandidates, toPlacement } from './secure-plan.js';

/** The plan as it is being made, held to the rules that cut. */
function usePlan() {
  const [initial] = useState(() => planFromCandidates(DEFAULT_CANDIDATES));
  const [rows, setRows] = useState<Row[]>(initial.rows);
  const [threshold, setThreshold] = useState(initial.threshold);
  const [nextId, setNextId] = useState(100);
  const placements = useMemo(() => rows.map(toPlacement), [rows]);
  const planProblem = useMemo(() => {
    try {
      checkPlan(placements, threshold);
      return null;
    } catch (e) {
      return describeFailure(e);
    }
  }, [placements, threshold]);

  const warnings = useMemo(
    () => (planProblem === null ? warningsFor(placements, threshold) : []),
    [placements, threshold, planProblem]
  );
  return {
    initial,
    rows,
    threshold,
    setThreshold,
    placements,
    planProblem,
    warnings,
    addPlace: () => {
      setRows([...rows, { id: nextId, kind: 'device', detail: '' }]);
      setNextId(nextId + 1);
    },
    changePlace: (id: number, change: Partial<Row>) => {
      setRows(rows.map((row) => (row.id === id ? { ...row, ...change } : row)));
    },
    removePlace: (id: number) => {
      setRows(rows.filter((row) => row.id !== id));
    }
  };
}
export type Plan = ReturnType<typeof usePlan>;

/** What each place says of when it was last asked: paper never can be, and the others have not been yet. */
const notYetAsked = (rows: readonly Row[]): Record<string, 'never' | null> =>
  Object.fromEntries(rows.map((row) => [holderOf(row), row.kind === 'paper' ? null : 'never']));

export type SecuringView = 'existing' | 'plan' | 'cards' | 'prove' | 'done' | 'sheet';

/** Cutting, printing and reading back; the pieces live here alone and go with the screen. */
export function useSecuring(secret: Secret) {
  const start = (): SecuringView => (enoughLeft(piecesOf(walletIdOf(secret))) ? 'existing' : 'plan');
  const say = useText();
  const {
    askAgain,
    idle: { whileWorking }
  } = useSession();
  const [view, setView] = useState<SecuringView>(start);
  const plan = usePlan();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notUsed, setNotUsed] = useState(false);
  const [set, setSet] = useState<PieceSet | null>(null);
  const [placed, setPlaced] = useState<ReadonlySet<number>>(new Set());
  const [printing, setPrinting] = useState<number | null>(null);
  const [proveIndex, setProveIndex] = useState(0);
  const [typed, setTyped] = useState('');
  // The rows the cut was made from, which say what kind of place each piece went to.
  const [cutRows, setCutRows] = useState<Row[]>([]);

  /** One print job holds one card: it alone is on the page while the browser prints. */
  const print = (index: number): void => {
    flushSync(() => {
      setPrinting(index);
    });
    window.print();
    setPrinting(null);
  };

  const togglePlaced = (index: number): void => {
    const next = new Set(placed);
    if (!next.delete(index)) next.add(index);
    setPlaced(next);
  };

  /** The pieces, once the passkey was used; null when it was not. */
  const cutOnceAsked = async (): Promise<PieceSet | null> => {
    const proved = await askAgain('make-pieces');
    return proved === null ? null : piecesOfTheWallet(proved, secret, plan.placements, plan.threshold);
  };

  const cut = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    setNotUsed(false);
    try {
      const fresh = await whileWorking(cutOnceAsked());
      if (fresh === null) {
        setNotUsed(true);
        return;
      }
      setSet(fresh);
      setCutRows(plan.rows);
      setPlaced(new Set());
      setView('cards');
    } catch (e) {
      setError(describeFailure(e));
    } finally {
      setBusy(false);
    }
  };

  const startProof = (): void => {
    if (!set) return;
    /* Chosen by the wallet and not the person: read back from its card, it proves that a card exists away from this screen. */
    const pick = new Uint32Array(1);
    crypto.getRandomValues(pick);
    setProveIndex((pick[0] ?? 0) % set.pieces.length);
    setTyped('');
    setError(null);
    setView('prove');
  };

  const finish = async (): Promise<void> => {
    if (!set) return;
    const expected = toBase64Url(set.pieces[proveIndex]?.bytes ?? new Uint8Array());
    if (normalise(typed) !== expected) {
      setError(say('secure.prove.wrong', { n: proveIndex + 1 }));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await whileWorking(placePieces(secret, set, notYetAsked(cutRows)));
      askToBeKept();
      setView('done');
    } catch (e) {
      setError(whyIn(say, e));
    } finally {
      setBusy(false);
    }
  };

  return {
    view,
    setView,
    start,
    plan,
    busy,
    error,
    notUsed,
    set,
    placed,
    togglePlaced,
    printing,
    print,
    proveIndex,
    typed,
    setTyped,
    cut,
    startProof,
    finish
  };
}
export type Securing = ReturnType<typeof useSecuring>;
