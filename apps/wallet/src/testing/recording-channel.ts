import type { Channel } from 'midnight-identity/profile/channel';

/**
 * A channel that keeps what a screen sent, and the one rule the real one keeps: one terminal message. `answers` holds each
 * that went, `{ refused }` for a refusal; one after the first is refused as the real channel refuses it, and kept in `dropped`.
 */
export function recordingChannel(answers: unknown[], dropped: unknown[] = []): Channel {
  let ended = false;
  const end = (message: unknown): boolean => {
    if (ended) {
      dropped.push(message);
      return false;
    }
    ended = true;
    answers.push(message);
    return true;
  };
  return {
    answer: (a) => end(a),
    refuse: (r) => end({ refused: r }),
    over: () => ended,
    stop: () => undefined
  };
}
