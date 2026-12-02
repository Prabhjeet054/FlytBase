export function droneStreamRoom(incidentId: string, droneId: string, streamId: string): string {
  return `incident:${incidentId}:drone:${droneId}:${streamId}`;
}
