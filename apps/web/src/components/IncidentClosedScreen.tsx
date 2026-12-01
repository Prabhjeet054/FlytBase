import { Icon } from './Icon';
import type { ClosedIncident } from '../incidentCache';

export function IncidentClosedScreen({ closed }: { closed: ClosedIncident }) {
  const time =
    closed.endedAt === null
      ? null
      : new Date(closed.endedAt).toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit',
          hour12: false,
        });

  return (
    <main className="incident-closed-screen" role="alert">
      <div className="incident-closed-card">
        <span className="incident-closed-icon">
          <Icon name="check" size={26} />
        </span>
        <p className="eyebrow">INCIDENT CLOSED</p>
        <h1>Incident closed</h1>
        <p>
          {time
            ? `Incident closed at ${time} by ${closed.closedBy}. Thank you.`
            : 'This incident is closed. Thank you.'}
        </p>
      </div>
    </main>
  );
}
