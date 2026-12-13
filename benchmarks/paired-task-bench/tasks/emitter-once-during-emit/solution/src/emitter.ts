type Listener = (...args: unknown[]) => void;
type Registration = { fn: Listener; once: boolean; removed: boolean };

export class Emitter {
  private listeners = new Map<string, Registration[]>();

  private add(event: string, fn: Listener, once: boolean): this {
    // A new array, so an emit in progress keeps iterating its own snapshot.
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), { fn, once, removed: false }]);
    return this;
  }

  private remove(event: string, registration: Registration): void {
    registration.removed = true;
    this.listeners.set(
      event,
      (this.listeners.get(event) ?? []).filter((r) => r !== registration),
    );
  }

  on(event: string, fn: Listener): this {
    return this.add(event, fn, false);
  }

  once(event: string, fn: Listener): this {
    return this.add(event, fn, true);
  }

  off(event: string, fn: Listener): this {
    const registration = this.listeners.get(event)?.find((r) => r.fn === fn);
    if (registration) this.remove(event, registration);
    return this;
  }

  emit(event: string, ...args: unknown[]): number {
    const snapshot = this.listeners.get(event) ?? [];
    let called = 0;
    for (const registration of snapshot) {
      if (registration.removed) continue;
      if (registration.once) this.remove(event, registration);
      registration.fn(...args);
      called++;
    }
    return called;
  }

  listenerCount(event: string): number {
    return this.listeners.get(event)?.length ?? 0;
  }
}
