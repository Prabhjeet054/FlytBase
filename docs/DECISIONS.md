# Decisions

Technical decisions worth remembering.

### 2026-12-01 — Hash-chained event log

- **Date:** 2026-12-01
- **Decision:** Each incident event stores `prevHash` and `hash`. The hash is SHA-256 over the concatenation of `prevHash`, `seq`, `type`, `recordedAt`, and the canonical JSON of `payload`. Canonical JSON sorts object keys, drops `undefined`, and keeps array order. The first event uses an empty `prevHash`. Sequence numbers start at 1. `EventStore.append` takes the next sequence inside a `SERIALIZABLE` transaction that also locks the incident row with `SELECT … FOR UPDATE`. `verifyChain` recomputes each hash and checks that `prevHash` matches the previous event.
- **Alternatives:** A database sequence without a hash. Signing each event with a private key. Hashing `JSON.stringify` in insertion order.
- **Reason:** A hash link makes a deleted, reordered, or edited event detectable. Canonical JSON keeps the hash stable when Postgres returns JSONB keys in a different order. The row lock allocates `seq` without a gap when two appends arrive together. A signature key is more machinery than this assignment needs, and insertion-order JSON would break verification after a JSONB round trip.

### 2026-12-01 — Event rows cannot be updated or deleted

- **Date:** 2026-12-01
- **Decision:** The migration installs a Postgres trigger, `event_append_only`, that runs `BEFORE UPDATE OR DELETE` on `Event` and raises `Event log is append-only`. A second trigger rejects `TRUNCATE`. The primary key is `(incidentId, seq)`, which is the required unique pair. Ended incidents reject further appends except `incident.ended` and review bookmarks from the incident owner, a participant with role `operator` or `owner`, or the passcode console acting as `{ kind: 'system', id: 'operator' }`.
- **Alternatives:** Enforcing append-only only in `EventStore`. A soft-delete column. Revoking `UPDATE` and `DELETE` from the database role.
- **Reason:** Application checks can be skipped by a future query or a console session. The trigger rejects the write inside Postgres, so the log stays immutable even if a caller uses the database directly. Role grants would also block the migration role that owns the table. `TRUNCATE` does not fire row delete triggers, so it is rejected on its own.

## Template

Copy this block for each entry.

### YYYY-MM-DD — Title

- **Date:** YYYY-MM-DD
- **Decision:**
- **Alternatives:**
- **Reason:**
