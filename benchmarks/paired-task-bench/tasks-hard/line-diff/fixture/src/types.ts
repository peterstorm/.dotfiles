// One step of an edit script that turns `a` into `b`. Reading the script in order and
// keeping the `equal` and `delete` lines gives `a`; keeping `equal` and `insert` gives `b`.
export type Edit =
  | { readonly kind: 'equal'; readonly line: string }
  | { readonly kind: 'delete'; readonly line: string }
  | { readonly kind: 'insert'; readonly line: string };

// A hunk: a contiguous slice of the edit script and where it sits in both files.
// `oldIndex` / `newIndex` are 0-based: the index in `a` (`b`) of the first line the hunk
// covers, or, when the hunk covers no line of that file, the index it would insert before.
export type Hunk = {
  readonly oldIndex: number;
  readonly oldCount: number;
  readonly newIndex: number;
  readonly newCount: number;
  readonly edits: readonly Edit[];
};
