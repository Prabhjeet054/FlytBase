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

### 2026-12-02 — Per-socket priority send scheduler

- **Date:** 2026-12-02
- **Decision:** Every live Socket.IO push from the server passes through `PrioritySendScheduler` (`apps/server/src/realtime/scheduler.ts`) with priorities `P0..P5` derived from `priorityOf()` in `@lir/shared`. Each connected socket maintains separate P0–P5 queues drained on a 50ms tick within a per-tick byte budget computed from the client's 5-second heartbeat throughput/RTT metrics and Engine.IO `socket.conn.writeBuffer.length`. All events continue to be appended cleanly to Postgres via `EventStore`; only the live push is thinned. P2 positions and P3 telemetry coalesce in-queue by subject (with an `incident-event.thinned` control hint so online clients do not trigger spurious gap refetches). P5 video frames emit over `socket.volatile` and adapt per client (`good`: 5 fps, `poor`: 1 fps, `bad`: thumbnail every 5s, `very_bad`: paused with `"Video paused to save bandwidth — tap to load a still"`). P0 items bypass byte budgets, never coalesce or drop, and retry until acknowledged by the client. Per-socket stats (`queuedBytesByPriority`, `droppedFrames`, `tickBudgetBytes`, `writeBufferLength`, `videoMode`) are exposed via `GET /api/incidents/:id/realtime-stats` for owner/operator debugging and tests.
- **Alternatives:** Unordered room-wide `io.to(room).emit(...)`. Dropping events before `EventStore` persistence. Refusing telemetry/position updates globally when a single mobile viewer is slow.
- **Reason:** Slow or buffered mobile links otherwise stall urgent P0/P1 traffic behind bursts of P2 positions, P3 telemetry, and P5 video frames (head-of-line blocking) and risk crashing or timing out sockets. Per-socket prioritization isolates slow viewers from fast viewers while keeping the Postgres event log complete for audit, review, and reconnect catchup.

### 2026-12-03 — Who may draw which annotation

- **Date:** 2026-12-03
- **Decision:** Anyone on the incident may create pins, notes, hazards, people, structures, access routes and staging points, and may change or remove the ones they created. No-go zones and search sectors direct where people go, so only the `owner` and `commander` roles may create, update or remove them. The incident area is also open to the `operator`, who watches the fire spread from the drone and keeps the area current (FR-2.4); hotspot suggestions to grow it are still shown to command. One rule in `@lir/shared` (`canCreateCategory`, `canEditAnnotation`) is applied by the socket command and by `POST/DELETE /api/incidents/:id/annotations`, which answers 403 when it refuses. The server also rejects areas with fewer than 3 points or that cross themselves, and assigns per-category callsigns (`H-3`, `Z-2`, `S-4`) that survive new versions.
- **Alternatives:** Letting everyone draw everything and relying on review. A per-incident permissions table. Checking only in the client.
- **Reason:** A wrong no-go zone sends people into danger or keeps them from someone who needs help, so it must come from command. Hazards are the opposite: the person who sees the gas leak must be able to mark it at once. Checking on the server keeps an old or modified client from bypassing the rule.

### 2026-12-03 — Zones are versioned, and a no-go change needs a "Seen"

- **Date:** 2026-12-03
- **Decision:** No-go zones, the incident area, search sectors and staging are never edited in place. A change appends `annotation.updated` with a new id, `version + 1` and `supersedesId`, and the reducer marks the old version `superseded`; both stay in the log, so `buildState(events, upToRecordedAt)` shows the boundary that applied at any moment. Creating or changing a no-go zone is a P0 event. Each participant confirms it with a `receipt.updated` whose `messageId` is the zone version's id and `subject` is `zone`, the same receipt that confirms urgent messages, so one receipt view serves both. A no-go line stores `forbiddenSide` (`left`/`right` of its drawn direction) and forbids that half-plane within 500 m.
- **Alternatives:** Mutating the geometry and keeping an audit table. A separate acknowledgement event type. Drawing a polygon for "nobody past this line".
- **Reason:** People act on the boundary they last saw; if it changes under them without a record, nobody can show who knew what and when. Reusing receipts keeps delivery proof in one place. A line with a side is what commanders actually say on the radio, and the 500 m reach stops the rule from applying across the whole map.

### 2026-12-03 — Wind comes from the drone, or from command by hand

- **Date:** 2026-12-03
- **Decision:** The map's wind arrow and the staging helper use the freshest wind reading: any attached drone whose open telemetry has fields named like `wind_mps` and `wind_dir_deg` (direction the wind blows from), or a manual entry that command sets with `POST /api/incidents/:id/wind`, stored on the incident through `incident.updated`. The label always says where the reading came from and how old it is. The smoke plume is estimated as a 30° cone, 800 m long, downwind of the incident area's centre; a staging point counts as upwind when the angle between "incident → point" and the wind's from-direction is under 90°.
- **Alternatives:** A weather service. Requiring a drone with a wind sensor. A plume model.
- **Reason:** Many incidents have neither a weather feed nor a drone that reports wind, and a commander can read a windsock. A simple cone is easy to explain and errs on the side of keeping staging out of the smoke; it is drawn translucent and labelled as an estimate.

### 2026-12-03 — Search coverage is computed on the server from raw samples

- **Date:** 2026-12-03
- **Decision:** `GET /api/incidents/:id/sectors/coverage` computes each active sector's coverage from every stored `PositionSample` of the sector's assigned team: tracks are split where a phone jumped (>150 m) or went quiet (>2 min), and a sector cell counts as covered when it lies within 10 m of a track. Cells are about 1/2,500 of the sector, so cost does not grow with sector size. Clients poll it every 10 s while sectors exist. Sector geometry is split and checked for overlap with `polygon-clipping`; equal-area cuts are found by bisection, and a save that overlaps another active sector by more than 1 m² is refused with the overlap geometry. Status and team assignment are new sector versions.
- **Alternatives:** Computing coverage in each browser from the event stream. A spatial database (PostGIS) buffer union. Storing coverage as events.
- **Reason:** Browsers keep only five minutes of trail and position events are thinned, so client-side coverage would drop after a reload and differ between viewers. One server computation from the complete samples gives everyone the same number. A cell grid is exact enough for "32% covered" and needs no new database extension.

### 2026-12-03 — Field photos: browser compression, two-part resumable upload

- **Date:** 2026-12-03
- **Decision:** Phones compress photos on a canvas before upload (long edge 1600 px, about 250 KB, plus a 320 px thumbnail of about 15 KB); canvas re-encoding drops EXIF, and position, accuracy, heading, nearest site structure and zone travel as upload metadata. The upload sends the thumbnail first, then the full image, in 64 KB chunks to `PUT /media/uploads/:uploadId/:part?offset=N`. The server accepts a chunk only at the offset it already holds and returns its progress, so after a dropped link the client continues from the last chunk the server confirmed. Each part is checked by magic bytes, re-encoded with sharp (so no metadata survives) and stored. The thumbnail completing emits `media.shared` with status `uploading`, so others see it at once; the full image re-emits it with status `ready`. "Mark as important" sends an urgent message carrying the photo to command and the chosen teams, and raises a critical alert. Signed media responses allow cross-origin embedding so the web app can show them.
- **Alternatives:** Uploading the original file (several MB) and resizing on the server. tus or S3 multipart uploads. A new `media.updated` event type.
- **Reason:** On a weak signal, every byte saved on the phone matters, and a 15 KB thumbnail reaches command in seconds. Offset-checked chunks make retries idempotent with no extra protocol, and re-emitting `media.shared` (the reducer upserts by media id) avoids a new event type. Upload sessions live in server memory: a server restart during an upload means sending the photo again, which is acceptable for a demo-scale deployment.

### 2026-12-03 — Phone live view uses the drone frame path, not WebRTC

- **Date:** 2026-12-03
- **Decision:** A phone's live camera is captured to a canvas and sent as 480p JPEG frames (q 0.5) in CSI binary frames over the existing socket, with the participant id as the frame source and stream id `phone`. The server checks that the source is the sender and that they have an active share, then hands frames to the same priority scheduler as drone video (weak viewers get fewer frames or a paused notice) and the same review archive (a keyframe every 5 s). The phone keeps one frame in flight and sets its rate from the ack time and connection quality: 4 fps on a good link, 1 fps on a poor one, a still every 4 s on a bad one. Shares stop after ten minutes (a server timer), when the sharer leaves or their last socket disconnects, or under 15% battery (with a warning at 20%). Command asks with `live_share.request`; the phone answers by starting a share with the `requestId` or with `live_share.decline`. WebRTC is not built.
- **Alternatives:** WebRTC peer-to-peer with the JPEG path as fallback. MediaRecorder chunks over HTTP.
- **Reason:** One path means one freshness model, one review archive and one bandwidth policy for every camera, and it degrades to stills on the weak networks the product is for. WebRTC would give smoother video on good networks, but needs TURN servers for phones behind carrier NAT, its own freshness signals and a separate recording path. It stays an optional later step behind a flag. Share timers live in server memory, so a server restart drops them; the phone still ends its share at ten minutes on its own.

### 2026-12-03 — Site knowledge is a hazard annotation; warnings are computed on each phone

- **Date:** 2026-12-03
- **Decision:** "Add site knowledge" saves a `hazard` annotation with a `knowledgeType`, a short `note`, a severity and (when picked from the site plan) a `structureRef`. Any participant may add one. Each phone decides for itself when to warn: a critical item within 30 m of its position, measured to the item's nearest edge (0 inside), or anywhere inside a search sector assigned to its team. The banner vibrates and stays until "Got it", which records a `receipt.updated` with subject `knowledge`; an acknowledged item never shows again for that person. Command's "Site warnings" list shows who has acknowledged each item, and the owner can promote a site-plan hazard (solvent, tank, chemical, fuel, gas features) to an active warning in one tap. Critical items get a red dashed outline on every map, the drone operator's included.
- **Alternatives:** A server-side proximity service pushing alerts. A separate "knowledge" entity outside annotations. Distance to the item's centroid.
- **Reason:** The phone already has its own position and the full annotation set, so it can warn without a round trip, even on a weak link. Reusing annotations keeps versioning, permissions and the map rendering. Receipts give command proof of who was told. Edge distance matters for long buildings: a wall 20 m away is close even when the centroid is 100 m off.

## Template

Copy this block for each entry.

### YYYY-MM-DD — Title

- **Date:** YYYY-MM-DD
- **Decision:**
- **Alternatives:**
- **Reason:**

## Prompt 36 — Messaging: everyone, one person, a group, or everyone in an area

- **Recipients are resolved once, on the server, at send time** and stored in `message.sent.recipients` with a readable `audienceLabel`. Group membership and positions change during an incident; review needs to know exactly who a message reached, and delivery must not depend on what the client thinks the audience is. Incident-wide messages carry no list (they include people who join later).
- **Group ids are namespaced**: `org:Fire`, `team:Crew 1`, `custom:<uuid>` (custom groups are a `group.created` event). A bare id from older events is treated as a team or organisation name. Area groups are a zone (`area`) or a point and radius (`radius`, "within 100 m of Tank 3").
- **The server never broadcasts a private message.** The scheduler, hello/replay batches, snapshots (`redactStateFor`) and `GET /events` all filter with `eventVisibleTo`. Sockets that may not see an event get its seq in `incident-event.thinned`, the existing "skipped on purpose" signal, so clients do not treat it as a gap (batches now honour it too).
- **Receipts are private too**: receipts for a private message carry `visibleTo` (sender + recipients), stamped by the server, and a receipt from someone outside the audience is rejected.
- Receipts: delivered when the event reaches the device, read after 1 s at least 60% on screen with the tab visible, acknowledged only when `requiresAck`. Mentions (`@First` or `@First Last`) are resolved on the server and limited to recipients.
- Background notifications use the Notification API only when permission was granted (asked on first tap), for urgent, direct and @mention messages.
- "Send to Paramedics" targets `org:Paramedics`. Messages from the console operator (organisation "Cockpit" or role operator) carry a "Drone team" badge.
- Not covered by e2e: attaching a drone-view snapshot to a message (the button and chip exist, but exercising it needs the shared drone simulator, whose specs run serially).

## Prompt 37 — Urgent broadcasts that cannot be missed, with proof of delivery

- **One receipt system.** Urgent orders, zone changes (prompt 30) and site warnings (prompt 35) all use `receipt.update` → `receipt.updated` (delivered / read = "Seen" / acked), keyed by subject id; the delivery panel reads the same receipts.
- **Only command sends urgent orders** (owner or commander, enforced in `commands.ts`), max 80 characters, from four templates or custom. An urgent order to everyone also records `recipients` (everyone present at send time), so "Acknowledged 9/12" has a fixed denominator; people joining later still see it.
- **Not delivered** reasons come from presence: disconnected → "Offline since 14:02:11"; still marked connected but no heartbeat for 15 s → "Offline since … (no signal — likely a dead spot)".
- **Escalation is server-side** (`UrgentEscalator`): 30 s after the order, anyone who has not acknowledged gets a `message.escalated` event (by `auto`) and a fresh push; repeated every 30 s, at most 5 times. The sender's Resend uses the same event (`by` = their id) via `message.resend`. Timers are in memory: after a server restart, open orders are not re-escalated automatically (Resend still works). Accepted for now.
- **Urgent first on reconnect.** Pending, unacknowledged urgent orders are pushed on a separate `urgent.pending` channel when a socket connects, before the presence event, the hello reply and any backlog. The client shows the takeover from that push at once, and the event stream catches up behind it. An e2e test checks the frame order.
- **The takeover cannot be dismissed**: Escape is swallowed, Back re-pushes history, taps outside do nothing; only ACKNOWLEDGE. It vibrates and beeps every 2.4 s until acknowledged (Web Audio unlocked on the first tap after join), and starts again at once on escalation. Read-aloud is a button (speechSynthesis), not automatic.
- **Phone number at join** is optional and kept only in the `participant.joined` event (not a database column), so it reaches state for the "Call" (`tel:`) link without a migration.

## Prompt 38 — Hands full, eyes busy: quick replies and voice

- **Quick replies are messages**: one tap sends a direct message to the original sender with `tag: 'quick_reply'` and `replyTo`. The sender sees them under the original ("Ana Crew: Copy 14:02") as well as in the direct conversation. The server checks that the replier could see the original.
- **Status buttons** go to a new `command` audience (owner and commanders). "Need help" is urgent-lite: priority urgent but no acknowledgement, so it notifies without taking over the screen, and anyone may send it. "I'm OK" and "Pulling back" are normal. Each carries the sender's location when known.
- **MAYDAY** needs a 2 s hold (progress fill; a shorter press does nothing). It is an urgent order that must be acknowledged, the one kind a field participant may send (`tag: 'mayday'`). It goes to everyone within 200 m (radius audience) plus command, resolved on the server; without a fix it still reaches command. It switches position sharing to emergency mode: GPS every 3 s regardless of movement or network. Recipients get the full takeover with "Location: N m from you".
- **Voice notes**: hold to record, up to 30 s, with MediaRecorder. Opus/WebM is preferred; AAC/MP4 is the iOS Safari fallback. The recording goes up as one request (`POST /media/voice`, at most 1.5 MB; the server checks the container bytes, not the claimed type), separate from the chunked photo pipeline. A recording this size does not need resumable chunks. The waveform (48 bars) and an optional SpeechRecognition transcript travel as metadata; without a transcript receivers see "No transcript". "Auto-play voice orders" (off by default, per device) plays new voice notes from command or urgent senders.
- **Field view**: on a field participant's phone the message list shows the latest three items in large type; anything over 140 characters is cut with "more".
- Read receipts now count a message as read when at least half of it, or 60 px of it, has been on screen for 1 s (taller rows with quick replies rarely reach 60% in a phone sheet).
- Urgent-first on reconnect is now enforced by ordering: the socket joins the event fan-out, and hello is answered, only after the pending urgent orders have been pushed.

## Prompt 39 — The incident feed: everything, in context, in order

- **One derivation.** `feedItemFor(event, state, viewer)` in `@lir/shared` turns an event into a feed item, or nothing for receipts, telemetry, positions and drone keyframes. The live feed and the review page both call `buildFeed`; review first replays the events through the shared reducer (`buildState`). Items have a subject id, so a later event about the same thing (a live share ending, a drone request changing status, a snapshot and the message that carries it) updates one row instead of adding another.
- **Privacy is the same filter as everywhere else**: `eventVisibleTo` runs on the server before a page leaves (`GET /events?feed=1`) and again in `feedItemFor`.
- **History is paged by seq**: `GET /events?feed=1&before=<seq>&limit=100` returns the newest feed events before `seq`, filtered by type in the database (`FEED_EVENT_TYPES`) so telemetry does not eat the page. The newest page is fetched again after every reconnect; live items arrive through the socket.
- **Where** is a place chip from the nearest site feature (the same helper as photos). **Drone context** is the drone's archived keyframe closest to the item's time (within 30 s), shown when the item is tapped; tapping also centres the map (`focusMap`).
- **Unread line**: the newest seq seen is kept per incident in localStorage; next time, a "New since you looked" separator sits above the first already-seen item. "Jump to latest (n new)" appears once the list is scrolled away from the top.
- **Phone**: Feed is the default tab of the bottom sheet; rows are condensed to one line (fixed 56 px) and expand on tap. Only the rows near the screen are rendered, with spacers for the rest. The desktop side panel, hidden on phones, does not mount its own copy of the feed.
- **Infinite scroll is measured in the scroll handler**, not with an IntersectionObserver: the bottom sheet clips the last pixels of its content, so a sentinel at the very end never counts as visible there.
- **Jank test**: scrolling back 500 items on a Pixel 7 profile is checked with Long Animation Frames: per frame, the page's own script plus the style/layout it forces must stay under 50 ms (about 43 ms at worst when a page of 100 items arrives). Raw long tasks are logged but not asserted. In headless Chromium the map's WebGL runs on a software renderer, and the frame that follows a new page waits 80–300 ms on the compositor for it. Those waits disappear when the map is hidden and are unchanged whether 40 or 500 rows are in the DOM, so they measure the CI GPU, not the feed.
- The old placeholder feed (fixed sample rows and a fixed "2 NEW") is gone. Live-share cards and the pending handover banner stay pinned above the items.
- **Test deviation**: the spec asks for 10 minutes of the chemical-fire scenario. `pnpm sim run` starts its own drone simulator with the same drone ids as the e2e simulator, which the parallel specs share, so the e2e drives the same kinds of event (messages, an urgent order, a direct message, a zone, people joining, drone keyframes and a detection) through the API and the simulator cockpit, and compares feed counts with the database.

## Prompt 40 — Asking the drone team: look here, stay on us, show me that again

- **Entry points all go through one place** (`askDrone` in the web app): the map's long-press menu ("Ask drone to look here"), an annotation card (target = the annotation, so the request follows a redrawn zone), a person card ("Watch over Ana"), a team in the roster ("Watch over Crew 2", target `{ team }`, resolved to every member's live position), and a detection or snapshot in the feed ("Show me this again", `revisit_detection`). Requests carry an optional note, an urgency and a readable target label.
- **The system picks the drone** at the moment of the request (§6.5 "Two drones, one question"): one whose current footprint already contains the target (`dronesSeeingPoint`), else the closest live drone with more than 30% battery, else "no drone available". The suggestion and its reason are stored on the request, so the queue and review show why. For "Show me this again" the requester's app opens the suggested drone's view at once, without asking.
- **The queue belongs to the drone team** (owner, commander, console operator): the UI shows it only to them, and `GET /api/incidents/:id/drone-requests` answers 403 to anyone else. Accept, decline (a reason is required) and done are a `drone_request.update` command that only those roles may send. The request events themselves stay visible to everyone, so the feed can say "Fran asked the drone team…" and the requester sees each answer. Open requests are drawn as markers on the drone team's map.
- **Accept tells the simulator stand-in** (`server.request.notify`, now also sent on accept with the assigned drone and status). Flight stays in the Cockpit: the product never commands a drone.
- **In progress and "lost them" are decided on the server** (`DroneRequestWatcher`), once a second, from the projection's drone camera and participant positions: accepted → in progress when the assigned drone's footprint covers every known point of the target. For a follow, `coverage: 'lost'` after 20 s out of view, and `covered` again when they are back. Each is a `drone_request.updated` event from the system actor, so everyone involved (the requester, the people followed and command) gets the change and a toast. The watcher keeps its timers in memory; after a restart it resumes when the next request event arrives.
- The requester sees their requests pinned at the top of the feed: Sent → Accepted by Pilot (Drone 2) → In progress → Done (or Declined: reason), with "Open Drone 2 view". A follow shows "Drone 1 is watching Crew 2" for the crew, the requester and command.
- The map's long-press menu now sits above the map's floating cards: on a phone it opened underneath the location-sharing card and could not be tapped.
- "Sees the target" and "live" for requests use the drone's position and camera reported in the last 15 s (`REQUEST_TELEMETRY_MAX_AGE_MS`) plus a connected link, not the stricter freshness badges: telemetry reaches the event log once a second and positions are thinned, and a hovering drone must still count as watching. A drone whose link is lost is never suggested. The e2e spec waits for both simulator links to be connected before asking, because under test load the simulator's 5 s link watchdog can fire briefly.
- The e2e spec puts both simulator drones back over their docks, heading north, when it finishes, because later specs expect them there.
