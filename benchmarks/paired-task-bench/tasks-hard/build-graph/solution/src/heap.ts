// A binary min-heap of strings ordered by JavaScript `<` (UTF-16 code units).

export class MinHeap {
  readonly #items: string[] = [];

  get size(): number {
    return this.#items.length;
  }

  push(item: string): void {
    const a = this.#items;
    a.push(item);
    let i = a.length - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      const p = a[parent] as string;
      if (p <= item) break;
      a[i] = p;
      i = parent;
    }
    a[i] = item;
  }

  pop(): string | undefined {
    const a = this.#items;
    const top = a[0];
    const last = a.pop();
    if (top === undefined || last === undefined || a.length === 0) return top;
    let i = 0;
    for (;;) {
      const l = 2 * i + 1;
      if (l >= a.length) break;
      const r = l + 1;
      const child = r < a.length && (a[r] as string) < (a[l] as string) ? r : l;
      const c = a[child] as string;
      if (last <= c) break;
      a[i] = c;
      i = child;
    }
    a[i] = last;
    return top;
  }
}
