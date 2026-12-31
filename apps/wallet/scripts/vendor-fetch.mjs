// A download that is named before it starts, says what has arrived, and is given up only when nothing arrives.

/** `from` with those three things added; the whole answer is read before it is handed on. */
export const watched =
  (from, { log, silentMs = 120_000, everyMs = 5_000 }) =>
  async (url, init = {}) => {
    const name = new URL(url).pathname.slice(1);
    const stop = new AbortController();
    const signal = init.signal ? AbortSignal.any([init.signal, stop.signal]) : stop.signal;
    let arrived = 0;
    /* One step of the download, refused when it brings nothing for the limit. */
    const heard = (step) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          const error = new Error(`no byte for ${silentMs / 1000} s from ${name}`);
          stop.abort(error);
          reject(error);
        }, silentMs);
        step.then(resolve, reject).finally(() => clearTimeout(timer));
      });
    log(`  fetching ${name}`);
    const told = setInterval(() => log(`     ${name}: ${(arrived / 1e6).toFixed(1)} MB so far`), everyMs);
    try {
      const answer = await heard(from(url, { ...init, signal }));
      if (!answer.ok || answer.body === null) return answer;
      const reader = answer.body.getReader();
      const parts = [];
      for (let next = await heard(reader.read()); !next.done; next = await heard(reader.read())) {
        parts.push(next.value);
        arrived += next.value.length;
      }
      return new Response(new Blob(parts), { status: answer.status, statusText: answer.statusText });
    } finally {
      clearInterval(told);
    }
  };
