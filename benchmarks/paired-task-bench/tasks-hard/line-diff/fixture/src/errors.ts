export type PatchErrorKind = 'malformed' | 'mismatch';

// Thrown by applyPatch.
// - kind 'malformed': the patch text is not a valid patch; `hunk` is null.
// - kind 'mismatch': the patch is valid but does not fit the lines it is applied to;
//   `hunk` is the 0-based index (in patch order) of the first hunk that does not fit.
export class PatchError extends Error {
  constructor(
    readonly kind: PatchErrorKind,
    readonly hunk: number | null,
    message: string,
  ) {
    super(message);
    this.name = 'PatchError';
  }
}
