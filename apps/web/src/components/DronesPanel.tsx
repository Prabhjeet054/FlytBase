import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { attachIncidentDrone, detachIncidentDrone, getSite, type IncidentDrone } from '../api';
import { useRealtimeStore } from '../realtime';
import { Icon } from './Icon';
import { DroneDetail } from './DroneDetail';
import type { LiveViewShare } from './DroneLiveView';
import { DroneInventory, DroneListRow, mergeDrones, sourceConnected } from './DroneFleet';
import { readPinnedFields } from './pinnedFields';

export function DronesPanel({
  drones,
  incidentId,
  sessionToken,
  siteId,
  viewerParticipantId,
  layout = 'desktop',
  canManageDrones = false,
  onRequestStill,
  onDetailChange,
  focusRequest,
  incidentLocation,
  onMarkPlace,
  onShareView,
  onSendToParamedics,
}: {
  drones: IncidentDrone[];
  incidentId?: string;
  sessionToken?: string | null;
  siteId?: string;
  viewerParticipantId?: string;
  layout?: 'desktop' | 'phone';
  canManageDrones?: boolean;
  onRequestStill?: (droneId: string) => void;
  onDetailChange?: (open: boolean, droneId?: string | null) => void;
  focusRequest?: { droneId: string; token: number } | null;
  incidentLocation?: { lat: number; lng: number } | null;
  onMarkPlace?: (input: { lat: number; lng: number; label: string }) => void;
  onShareView?: (input: LiveViewShare) => void;
  onSendToParamedics?: (input: { body: string; lat: number; lng: number; droneId: string }) => void;
}) {
  const [manageOpen, setManageOpen] = useState(false);
  const [busyDroneId, setBusyDroneId] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [pins, setPins] = useState<Record<string, string[]>>({});
  const queryClient = useQueryClient();
  const realtimeDrones = useRealtimeStore((state) => state.incidentState.drones);
  const viewer = useRealtimeStore((state) =>
    viewerParticipantId
      ? state.incidentState.participants[viewerParticipantId]?.position
      : undefined,
  );
  const siteQuery = useQuery({
    queryKey: ['site', siteId, incidentId],
    queryFn: () => getSite(siteId!, incidentId, sessionToken),
    enabled: Boolean(siteId),
    retry: false,
  });
  const features = siteQuery.data?.features ?? [];
  const merged = mergeDrones(drones, realtimeDrones);
  const droneList = Array.from(merged.values());
  const selected = selectedId ? merged.get(selectedId) : undefined;
  const openedFocus = useRef<number | null>(null);
  const focusReady = Boolean(focusRequest && merged.has(focusRequest.droneId));

  useEffect(() => {
    if (!focusRequest || !focusReady) return;
    if (openedFocus.current === focusRequest.token) return;
    openedFocus.current = focusRequest.token;
    setSelectedId(focusRequest.droneId);
    setPins((current) => ({
      ...current,
      [focusRequest.droneId]:
        current[focusRequest.droneId] ?? readPinnedFields(focusRequest.droneId),
    }));
    onDetailChange?.(true, focusRequest.droneId);
  }, [focusRequest, focusReady, onDetailChange]);

  function openDetail(droneId: string) {
    setSelectedId(droneId);
    setPins((current) => ({
      ...current,
      [droneId]: current[droneId] ?? readPinnedFields(droneId),
    }));
    onDetailChange?.(true, droneId);
  }

  function closeDetail() {
    setSelectedId(null);
    onDetailChange?.(false, null);
  }

  async function handleAttach(droneId: string) {
    if (!incidentId || !sessionToken) return;
    setBusyDroneId(droneId);
    try {
      await attachIncidentDrone(incidentId, droneId, sessionToken);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['incident-drones', incidentId] }),
        queryClient.invalidateQueries({ queryKey: ['incident-drones-available', incidentId] }),
      ]);
    } finally {
      setBusyDroneId(null);
    }
  }

  async function handleDetach(droneId: string) {
    if (!incidentId || !sessionToken) return;
    setBusyDroneId(droneId);
    try {
      await detachIncidentDrone(incidentId, droneId, sessionToken);
      if (selectedId === droneId) closeDetail();
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['incident-drones', incidentId] }),
        queryClient.invalidateQueries({ queryKey: ['incident-drones-available', incidentId] }),
      ]);
    } finally {
      setBusyDroneId(null);
    }
  }

  if (selected) {
    const telemetry = selected.realtime?.telemetry ?? {};
    return (
      <section className="panel-section drones-panel">
        <DroneDetail
          drone={selected}
          telemetry={telemetry}
          attached={selected.realtime ? selected.realtime.attached : selected.attached}
          sourceConnected={sourceConnected(selected)}
          features={features}
          viewer={viewer ? { lat: viewer.lat, lng: viewer.lng } : null}
          pinned={pins[selected.id] ?? readPinnedFields(selected.id)}
          onPinChange={(keys) => setPins((current) => ({ ...current, [selected.id]: keys }))}
          onBack={closeDetail}
          onRequestStill={onRequestStill ? () => onRequestStill(selected.id) : undefined}
          phone={layout === 'phone'}
          gateFallback={incidentLocation}
          onMarkPlace={onMarkPlace}
          onShareView={onShareView}
          onSendToParamedics={onSendToParamedics}
        />
        {canManageDrones && (
          <button
            type="button"
            className="text-button drone-detach-button"
            onClick={() => void handleDetach(selected.id)}
          >
            Detach
          </button>
        )}
      </section>
    );
  }

  return (
    <section className="panel-section drones-panel">
      <div className="panel-section-heading">
        <div>
          <h2>Aircraft</h2>
          <span className="panel-subtitle">{droneList.length} attached to this incident</span>
        </div>
        <div className="drone-heading-actions">
          {canManageDrones && incidentId && sessionToken && (
            <button
              type="button"
              className="text-button"
              aria-expanded={manageOpen}
              onClick={() => setManageOpen((open) => !open)}
            >
              {manageOpen ? 'Done' : 'Attach drones'}
            </button>
          )}
          <span className="aircraft-count">
            <Icon name="drone" size={14} /> {String(droneList.length).padStart(2, '0')}
          </span>
        </div>
      </div>
      {canManageDrones && manageOpen && (
        <DroneInventory
          incidentId={incidentId}
          sessionToken={sessionToken}
          known={merged}
          busyDroneId={busyDroneId}
          onAttach={(droneId) => void handleAttach(droneId)}
        />
      )}
      <div className="drone-list">
        {droneList.length === 0 ? (
          <p className="panel-empty-state">No drones attached to this incident.</p>
        ) : (
          droneList.map((drone) => (
            <DroneListRow
              key={drone.id}
              drone={drone}
              features={features}
              pins={pins[drone.id] ?? readPinnedFields(drone.id)}
              onOpen={() => openDetail(drone.id)}
            />
          ))
        )}
      </div>
    </section>
  );
}
