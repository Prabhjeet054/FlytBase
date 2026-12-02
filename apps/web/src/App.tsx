import { lazy, Suspense, useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { getOperatorSession } from './api';
import { IncidentWorkspace } from './components/IncidentWorkspace';
import { ToastViewport } from './components/ToastViewport';
import { JoinPage } from './pages/JoinPage';
import { LandingPage } from './pages/LandingPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { OperatorPage } from './pages/OperatorPage';
import { ParticipantPage } from './pages/ParticipantPage';
import { useUiStore } from './stores/ui';

const ReviewPage = lazy(() => import('./pages/ReviewPage'));
const FreshnessGalleryPage = lazy(() =>
  import('./pages/FreshnessGalleryPage').then((mod) => ({ default: mod.FreshnessGalleryPage })),
);

function ReviewRoute() {
  const operatorSession = useQuery({
    queryKey: ['ops', 'session'],
    queryFn: getOperatorSession,
    retry: false,
  });

  if (operatorSession.isPending) {
    return <div className="route-loading">Checking operator access…</div>;
  }
  if (!operatorSession.isSuccess) {
    return <Navigate to="/ops" replace />;
  }

  return (
    <Suspense fallback={<div className="route-loading">Loading incident review…</div>}>
      <ReviewPage />
    </Suspense>
  );
}

function OperatorIncidentRoute() {
  return <IncidentWorkspace mode="operator" />;
}

function AppRoutes() {
  const theme = useUiStore((state) => state.theme);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.colorScheme = theme;
    document
      .querySelector<HTMLMetaElement>('meta[name="theme-color"]')
      ?.setAttribute('content', theme === 'dark' ? '#0c1118' : '#eef2f4');
  }, [theme]);

  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<LandingPage />} />
        <Route path="/ops" element={<OperatorPage />} />
        <Route path="/ops/incidents/:id" element={<OperatorIncidentRoute />} />
        <Route path="/j/:token" element={<JoinPage />} />
        <Route path="/code" element={<JoinPage />} />
        <Route path="/i/:incidentId" element={<ParticipantPage />} />
        <Route path="/review/:incidentId" element={<ReviewRoute />} />
        <Route
          path="/__freshness-gallery"
          element={
            <Suspense fallback={null}>
              <FreshnessGalleryPage />
            </Suspense>
          }
        />
        <Route path="*" element={<NotFoundPage />} />
      </Routes>
      <ToastViewport />
    </BrowserRouter>
  );
}

export function App() {
  return <AppRoutes />;
}
