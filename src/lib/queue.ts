/**
 * A pushable async iterable.
 *
 * Lets work running inside `Promise.all` emit events that an outer async
 * generator can yield as they happen — without waiting for the whole batch
 * to settle first.
 */
export function createQueue<T>() {
  const buffer: T[] = [];
  let wake: (() => void) | null = null;
  let closed = false;

  return {
    push(item: T) {
      if (closed) return;
      buffer.push(item);
      wake?.();
      wake = null;
    },
    close() {
      closed = true;
      wake?.();
      wake = null;
    },
    async *drain(): AsyncGenerator<T> {
      for (;;) {
        while (buffer.length) yield buffer.shift() as T;
        if (closed) return;
        await new Promise<void>((r) => (wake = r));
      }
    },
  };
}
