# Architecture

## Purpose

Live Incident Response lets outsiders — fire, police, paramedics, and utility crews — join one live incident by link. They need no account, no install, and no training. Everyone on that link shares one live picture with the drone operator's team.

## Components

- **web** (`apps/web`) — owner console, participant view, and review view. Mobile first.
- **server** (`apps/server`) — REST, Socket.IO, and a Postgres append-only event log. The EventStore is the only writer of incident state.
- **simulator** (`apps/simulator`) — drones through one common simulator interface over WebSocket, plus fake participant bots.
- **shared** (`packages/shared`) — cross-app types, Zod schemas, and the freshness engine. Apps import `@lir/shared` and do not copy those types.

## Principles

1. Every state change is an event appended to an ordered, timestamped, hash-chained log. Each event stores the hash of the previous event so the sequence can be checked.
2. Live state is a projection of that log. Readers rebuild the picture from events; they do not keep a second source of truth.
3. Every piece of live data shows exactly one freshness state: Live, Delayed, Stale, Disconnected, or Unavailable. Clients age data with the clock-sync helper `serverNow()`, not with a raw local clock.
4. When bandwidth is short, video drops first and urgent messages last. Drop from P5 toward P0.
5. Mobile first. Layouts start at 360px wide, and touch targets are at least 44px.
6. Access is scoped to one incident and dies when that incident ends.
7. The product displays drone state and routes requests to the operator. It does not command the aircraft.

Unavailable means the source has no reading to age. The other four states come from the age of the last reading, using the thresholds below.

## Freshness thresholds

| Source                   | Live   | Delayed | Stale | Disconnected |
| ------------------------ | ------ | ------- | ----- | ------------ |
| Drone telemetry/position | <=2s   | 2-5s    | >5s   |              |
| Drone video frame        | <=1.5s | 1.5-4s  | >4s   |              |
| Participant position     | <=10s  | 10-30s  | >30s  |              |
| Participant presence     | <=10s  | 10-20s  | >20s  | after 45s    |

## Bandwidth priority

When the link is short, shed work in this order. Higher priority stays.

- **P0** urgent broadcasts/acks/incident ended/zone changes
- **P1** messages, annotations, alerts, joins/leaves
- **P2** positions
- **P3** telemetry detail
- **P4** photos and voice notes
- **P5** video frames
