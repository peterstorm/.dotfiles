Implement `get` and `set` in `src/pointer.ts` for JSON Pointers (RFC 6901). The signatures and the error class are there.

- A pointer is `""` (the whole document) or a sequence of `/`-prefixed reference tokens. In a token, `~1` means `/` and `~0` means `~` (decode `~1` before `~0`, so `~01` is the literal `~1`). A pointer is malformed only when it is not empty and does not start with `/`, or when a `~` is followed by anything other than `0` or `1`.
- On an array, a token names an element only when it is `0` or a positive integer without leading zeros, less than the length. `-` names the position after the last element; only `set` can use it, and only as the final token (it appends). Any other token on an array (`01`, `-1`, `1.0`, `x`, an index out of range, or `-` anywhere else, `get` included) is well-formed but names nothing.
- On an object, a token is a property name; only own properties count (`get(doc, "/toString")` on `{}` is not found).
- `get(doc, pointer)` returns the value, or `undefined` when the pointer is well-formed but nothing is there. It throws `PointerError` with `kind: "malformed"` for a malformed pointer.
- `set(doc, pointer, value)` returns a **new** document with the value placed at the pointer; it never mutates `doc`, and it shares every subtree it did not change. Setting `""` returns `value`. Setting a missing property of an existing object adds it; setting an existing array index replaces that element; `-` appends. It throws `PointerError` with `kind: "malformed"` for a malformed pointer and `kind: "missing"` when a parent on the path does not exist or is not a container, or a token on an array names nothing (other than `-` at the end).

Write tests in `src/pointer.test.ts` and run them with `bun test`.
