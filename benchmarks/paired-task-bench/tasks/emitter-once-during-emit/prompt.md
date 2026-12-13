Two bug reports against `src/emitter.ts`:

1. "When two `once` listeners are registered for the same event, only the first one runs on the first `emit`. The second one runs on the *next* emit instead."
2. "If a listener calls `off` for another listener of the same event while `emit` is running, the listener after that one is sometimes skipped."

Fix the emitter. The intended semantics, which the fix must keep:

- `emit` calls the listeners registered for the event at the moment `emit` starts, in registration order. Listeners added during an `emit` run from the next `emit` on.
- A listener removed with `off` during an `emit` that has not yet been called in that `emit` is not called.
- A `once` listener runs at most once, even if the event is emitted again from inside a listener.
- Registering the same function twice registers it twice; `off(event, fn)` removes the earliest registration of `fn` that is still registered (whether it was added by `on` or `once`).
- `emit` returns the number of listeners it called.
- `listenerCount(event)` is the number of registrations currently held.

Keep the public API. The existing tests are in `src/emitter.test.ts`; run them with `bun test`.
