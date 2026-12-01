import { useParams } from 'react-router-dom';
import { IncidentWorkspace } from '../components/IncidentWorkspace';

export function ParticipantPage() {
  const { incidentId } = useParams();
  return <IncidentWorkspace key={incidentId} mode="participant" />;
}
