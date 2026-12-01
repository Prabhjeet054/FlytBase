import { SHARED_OK, sharedPackageName } from '@lir/shared';

export function App() {
  return (
    <main>
      <h1>Live Incident Response</h1>
      <p>Owner console, participant view, and review will live here.</p>
      <p>Shared package: {sharedPackageName}</p>
      <p>Shared ok: {String(SHARED_OK)}</p>
    </main>
  );
}
