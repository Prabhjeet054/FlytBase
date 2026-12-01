import { create } from 'zustand';

export type Theme = 'dark' | 'light';
export type ToastKind = 'success' | 'info' | 'warning';

export interface ToastMessage {
  id: number;
  message: string;
  kind: ToastKind;
}

interface UiState {
  theme: Theme;
  operatorUnlocked: boolean;
  toasts: ToastMessage[];
  setTheme: (theme: Theme) => void;
  toggleTheme: () => void;
  unlockOperator: () => void;
  lockOperator: () => void;
  addToast: (message: string, kind?: ToastKind) => void;
  dismissToast: (id: number) => void;
}

function getInitialTheme(): Theme {
  if (typeof window === 'undefined') return 'dark';
  return window.localStorage.getItem('lir-theme') === 'light' ? 'light' : 'dark';
}

export const useUiStore = create<UiState>((set, get) => ({
  theme: getInitialTheme(),
  operatorUnlocked: false,
  toasts: [],
  setTheme: (theme) => {
    window.localStorage.setItem('lir-theme', theme);
    set({ theme });
  },
  toggleTheme: () => {
    get().setTheme(get().theme === 'dark' ? 'light' : 'dark');
  },
  unlockOperator: () => set({ operatorUnlocked: true }),
  lockOperator: () => set({ operatorUnlocked: false }),
  addToast: (message, kind = 'info') => {
    const id = Date.now() + Math.random();
    set((state) => ({ toasts: [...state.toasts, { id, message, kind }] }));
    window.setTimeout(() => get().dismissToast(id), 4200);
  },
  dismissToast: (id) =>
    set((state) => ({ toasts: state.toasts.filter((toast) => toast.id !== id) })),
}));
