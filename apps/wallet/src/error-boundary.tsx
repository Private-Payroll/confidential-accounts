import type { ErrorInfo, ReactNode } from 'react';
import { Component } from 'react';

import { describeFailure } from './lib/failure-text.js';

/**
 * Catches a failure while drawing at the root, so the person reads a sentence and a way to try again, not a blank
 * page.
 */

interface Caught {
  readonly error: unknown;
}

export class ErrorBoundary extends Component<{ readonly children: ReactNode }, Caught> {
  constructor(props: { readonly children: ReactNode }) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error: unknown): Caught {
    return { error };
  }

  override componentDidCatch(error: unknown, info: ErrorInfo): void {
    /* The sentence above is for a person; the stack is for whoever fixes it. */
    console.error(error, info.componentStack);
  }

  override render(): ReactNode {
    if (this.state.error === null) return this.props.children;
    return (
      <div className="shell">
        <main className="content narrow">
          <h1>Something broke while drawing this page.</h1>
          <div className="error" role="alert">
            {describeFailure(this.state.error)}
          </div>
          <p className="muted" style={{ marginTop: '1rem' }}>
            Your account has not been touched. Nothing stored in this browser changed. The browser console has the full
            trace.
          </p>
          <button type="button" className="primary" onClick={() => this.setState({ error: null })}>
            Try again
          </button>
        </main>
      </div>
    );
  }
}
