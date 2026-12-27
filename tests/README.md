# Cinema regression tests

From the repository root with the declared dependencies already available (verified on Node 22.22.3):

    npm run test:cinema

This runs geometry, lifecycle and ownership invariants with Node's test runner
and the existing tsx loader. No database, server,
credentials, generated client, or external fixture directory is required for
these tests. The lifecycle file can also run directly with Node from any working
directory. To isolate a case, for example:

    node --test --test-name-pattern='checkout:' tests/seat-lifecycle.test.cjs

- **Inventory invariants:** Keystone field metadata and malformed ownership,
  membership, expiry and receipt cases. The printer regression uses Keystone’s
  installed artifact API on the registered Lists in memory, without writing
  schema files, generating a client or connecting to a database.
- **Competing guests:** the wheelchair space can be held alone or with its
  companion. Concurrent attempts cannot double-allocate or orphan a companion.
- **Block generations:** compare current seats with committed staff events and
  worker expiry history, including missing, foreign and retired pointers.
- **Staff:** block and unblock delivery race settlement and the admission cutoff;
  the desk resolves a delayed change after remount without resubmitting it.
  The desk finder narrows loaded positions without changing the selection, the
  affected group or the submitted command.
- **Lost guest replies:** remount verifies committed holds, extensions, releases
  and replacements; it fences undelivered releases and replacements.
- **Checkout exit:** Manage held seats cannot restore stale controls from a
  previous map. A newer hold requires a fresh bound read, even on the same pair.

## Test boundary

`support/cinema.cjs` loads local TS/TSX sources in memory with the project's
TypeScript dependency and explicit module bindings. Tests execute the real
publication parser, seating logic, screen projection, hold and checkout services,
guest actions and staff resolvers. A test-only transaction copy, FIFO queue and
controlled clock model one screening. The clock starts at 2027-01-01 00:00 UTC.
`support/picker.cjs` exercises the real JSX handlers with isolated hook, storage,
form and timer ports. Each guest has a separate in-memory cookie jar. No clocks,
secrets, globals or module caches are changed in the application.

These cases verify handler behavior for the specified orderings. They do not
verify PostgreSQL locking, schema constraints, Next request handling, React DOM,
browser focus, layout, or actual transport scheduling.
