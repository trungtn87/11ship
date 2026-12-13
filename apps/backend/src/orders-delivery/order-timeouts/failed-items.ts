const ITEM_FAILURE_LOG_INTERVAL_MS = 5 * 60_000;
const MAX_TRACKED_FAILURES = 10_000;

export class FailedItems {
  readonly #oldestFailureFirst = new Set<string>();
  readonly #loggedAt = new Map<string, number>();

  ids(): string[] {
    return [...this.#oldestFailureFirst];
  }

  succeeded(id: string): void {
    this.#oldestFailureFirst.delete(id);
  }

  failed(id: string): void {
    this.#oldestFailureFirst.delete(id);
    this.#oldestFailureFirst.add(id);
    if (this.#oldestFailureFirst.size > MAX_TRACKED_FAILURES) this.#oldestFailureFirst.delete(this.#oldestFailureFirst.values().next().value!);
  }

  shouldLog(id: string): boolean {
    const now = Date.now();
    for (const [loggedId, at] of this.#loggedAt) {
      if (now - at < ITEM_FAILURE_LOG_INTERVAL_MS) break;
      this.#loggedAt.delete(loggedId);
    }
    if (this.#loggedAt.has(id)) return false;
    this.#loggedAt.set(id, now);
    return true;
  }
}
