/**
 * Give up on a body reader. Cancelling an aborted body rejects with the abort that is already being
 * handled, and left unhandled that rejection ends a Bun or Node server.
 */
export function cancelReader(reader: { cancel: () => Promise<void> }): void {
  void reader.cancel().catch(() => {});
}
