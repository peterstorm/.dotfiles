type Listener = (...args: unknown[]) => void;

export class Emitter {
  private listeners = new Map<string, Array<{ fn: Listener; once: boolean }>>();

  on(event: string, fn: Listener): this {
    const list = this.listeners.get(event) ?? [];
    list.push({ fn, once: false });
    this.listeners.set(event, list);
    return this;
  }

  once(event: string, fn: Listener): this {
    const list = this.listeners.get(event) ?? [];
    list.push({ fn, once: true });
    this.listeners.set(event, list);
    return this;
  }

  off(event: string, fn: Listener): this {
    const list = this.listeners.get(event);
    if (!list) return this;
    const index = list.findIndex((l) => l.fn === fn);
    if (index >= 0) list.splice(index, 1);
    return this;
  }

  emit(event: string, ...args: unknown[]): number {
    const list = this.listeners.get(event);
    if (!list) return 0;
    let called = 0;
    for (let i = 0; i < list.length; i++) {
      const listener = list[i]!;
      if (listener.once) list.splice(i, 1);
      listener.fn(...args);
      called++;
    }
    return called;
  }

  listenerCount(event: string): number {
    return this.listeners.get(event)?.length ?? 0;
  }
}
