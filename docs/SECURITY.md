# Security model

## Trust boundaries

- An invite URL is a bearer credential to join one active incident. Its random token has 256 bits of entropy; only its SHA-256 hash is stored. The public preview reveals only that incident's title, type, and inviter organization.
- A six-character radio code is weaker by design. Code attempts are limited by client IP, while authenticated incident writes are limited to 30 requests per session per minute in PostgreSQL.
- A participant session is a bearer credential. The server stores only its hash, sets incident-path-scoped `HttpOnly; Secure; SameSite=Lax` cookies, and accepts an `Authorization: Bearer` token for API and Socket.IO clients.
- The operator passcode is currently global, not an organization identity system. An authenticated operator can list and open any incident through `/api/ops/*`; participant sessions cannot use those routes.

## Threat scenarios

### Leaked invite link

A leaked link can be used to join its one incident until it expires, is revoked, or reaches its use limit. It does not authenticate as an existing participant, expose the operator console, enumerate incidents or sites, or list drones. Invitees can see only the join preview before joining.

### Guessed invite link or radio code

Link tokens are generated from 32 random bytes, making guessing infeasible. Radio codes use an ambiguity-free alphabet and are IP-rate-limited; they are not a substitute for the high-entropy link.

### Removed or former participant

Incident API access requires a non-revoked session for the URL's incident and a participant whose `leftAt` is null. Removing a participant sets `leftAt` and revokes their sessions. Their existing sockets are disconnected, and signed media URLs are bound to the session and re-check that session on every request.

### Attempt to access another incident

Every participant route resolves the session centrally and compares its incident ID with the URL parameter. A mismatch returns `403`. Socket rooms are derived from the authenticated session; the client cannot select or join an incident room by sending an ID. Drone responses query only active `IncidentDrone` links for the authorized incident.

### Ended incident

Ending requires the current owner to type `END`. The `incident.ended` P0 event, ended status, and revocation of every participant session and invite commit in one transaction. Connected non-owner sockets are disconnected after the event is broadcast; the operator can still review the event log through the operator-only review route.

Known old participant sessions and valid invite credentials receive `410 Gone` after closure. Invite previews and joins reject ended incidents, and media reads check incident status before session or signed-URL authorization. Participant clients persist only a closure tombstone, remove incident-scoped query/local/session data, and ask IndexedDB and the service worker to purge matching incident records. A reload with the tombstone renders the closed screen without requesting incident APIs.

### Command handover

Only the current owner can propose a handover. The proposal and note are written to the event log; the selected participant or recipient of a dedicated single-use invite must accept before ownership and roles change. On acceptance, the former owner remains a commander and other pending proposals are superseded. Handover events remain in the read-only operator review.

## Authorization policy

`requireIncidentSession('id', prisma)` is the shared Fastify pre-handler for participant-scoped routes. It accepts a session cookie or bearer token, rejects revoked sessions, removed participants, cross-incident requests, and ended incidents, then attaches the participant and incident to the request. `requireRole(...roles)` is layered after it for privileged actions.

Owners and commanders may manage invites, assign teams, and remove participants. Only the current owner may end an incident or propose a handover; a handover recipient becomes owner only after accepting. The incident owner cannot be removed. **No-go zone changes are restricted to owners and commanders** because changing a safety boundary can put responders at risk. This API slice does not yet expose annotation/zone mutation routes; any future route that creates or changes a `no_go` annotation must enforce this role policy before writing.

## Media and browser protections

Media is not mounted from a public static directory. Files are read only through `/api/incidents/:id/media/:mediaId`, after session authorization or validation of a session-bound HMAC URL that expires within 10 minutes. Stored paths are resolved beneath `UPLOAD_DIR`, including symlink checks, and only approved inline media types are served.

Fastify Helmet sets security headers and a restrictive Content Security Policy. The CSP allows same-origin resources and the required `https://tiles.openfreemap.org` tile resources; it does not allow arbitrary scripts, objects, or frames.
