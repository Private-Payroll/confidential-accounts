// Cutting a wallet into pieces that a person places, and reading one back before anything is written down.
import type { Secret } from 'midnight-identity';
import { walletIdOf } from 'midnight-identity/store';
import type { ReactNode } from 'react';

import { useSecuring } from './secure-hooks.js';
import { PlanForm } from './secure-plan-form.js';
import { Cards, Done, Prove, Secured, Sheet } from './secure-views.js';

export function Secure({ secret }: { readonly secret: Secret }): ReactNode {
  const securing = useSecuring(secret);
  const { view, setView, start, set } = securing;
  const walletId = walletIdOf(secret);
  const onSheet = (): void => {
    setView('sheet');
  };
  if (view === 'sheet')
    return (
      <Sheet
        walletId={walletId}
        onBack={() => {
          setView(start());
        }}
      />
    );
  if (view === 'existing')
    return (
      <Secured
        walletId={walletId}
        onSheet={onSheet}
        onPlan={() => {
          setView('plan');
        }}
      />
    );
  if (view === 'plan' || set === null) return <PlanForm securing={securing} walletId={walletId} />;
  if (view === 'done') return <Done set={set} onSheet={onSheet} />;
  if (view === 'prove') return <Prove securing={securing} set={set} />;
  return <Cards securing={securing} set={set} />;
}
