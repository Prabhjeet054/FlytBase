import { useEffect, useState } from 'react';
import type { ParticipantMapPosition } from '../components/MapCanvas';

export function useInjectedParticipants(): ParticipantMapPosition[] | null {
  const [people, setPeople] = useState<ParticipantMapPosition[] | null>(null);
  useEffect(() => {
    const onInject = (event: Event) => {
      const detail = (event as CustomEvent<ParticipantMapPosition[]>).detail;
      if (!Array.isArray(detail)) return;
      setPeople(detail);
    };
    window.addEventListener('lir-map-participants', onInject);
    return () => window.removeEventListener('lir-map-participants', onInject);
  }, []);
  return people;
}
