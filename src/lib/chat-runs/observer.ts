// The HTTP request owns only the reader. Closing or cancelling it must
// neither stop the producer nor cause an unbounded queue of unsent chunks.
export function observe<T>(
  signal: AbortSignal,
  produce: (write: (data: T) => void) => Promise<void>,
  ping: () => T,
  interval: number,
) {
  let detach = () => {};
  return new ReadableStream<T>({
    start(controller) {
      let open = true;
      const write = (data: T) => {
        if (!open) return;
        // A suspended reader can remain connected without consuming data.
        // Reconnect through the status endpoint if it falls too far behind.
        if ((controller.desiredSize ?? 0) < -512) return detach();
        try {
          controller.enqueue(data);
        } catch {
          detach();
        }
      };
      const timer = setInterval(() => write(ping()), interval);
      detach = () => {
        if (!open) return;
        open = false;
        clearInterval(timer);
        signal.removeEventListener('abort', detach);
        try {
          controller.close();
        } catch {
          /* Already cancelled or errored. */
        }
      };
      if (signal.aborted) detach();
      else signal.addEventListener('abort', detach, { once: true });

      // Never return the producer promise from start. Cancellation should
      // complete immediately, even during a long-running model call.
      void produce(write)
        .catch((error) => {
          if (open) controller.error(error);
        })
        .finally(detach);
    },
    cancel() {
      detach();
    },
  });
}
