import { useSyncExternalStore } from 'react';

export type LayoutMode = 'phone' | 'tablet' | 'desktop';

function getLayoutMode(): LayoutMode {
  if (typeof window === 'undefined') return 'phone';
  if (window.innerWidth < 768) return 'phone';
  if (window.innerWidth < 1024) return 'tablet';
  return 'desktop';
}

function subscribe(onChange: () => void) {
  window.addEventListener('resize', onChange);
  return () => window.removeEventListener('resize', onChange);
}

export function useLayoutMode(): LayoutMode {
  return useSyncExternalStore(subscribe, getLayoutMode, () => 'phone');
}
