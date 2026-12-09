import { create } from 'zustand';

export interface Place {
  lat: number;
  lon: number;
  label: string;
}

export type TransitMode = 'bus' | 'metro' | 'car';

interface PlannerState {
  origin: Place | null;
  destination: Place | null;
  modes: TransitMode[];
  departAt: string | null;
  activeRouteIndex: number;
  showAirField: boolean;
  colorByAir: boolean;
  setOrigin: (place: Place | null) => void;
  setDestination: (place: Place | null) => void;
  setModes: (modes: TransitMode[]) => void;
  toggleMode: (mode: TransitMode) => void;
  setDepartAt: (value: string | null) => void;
  setActiveRouteIndex: (index: number) => void;
  setShowAirField: (value: boolean) => void;
  setColorByAir: (value: boolean) => void;
  swap: () => void;
}

export const usePlanner = create<PlannerState>((set) => ({
  origin: null,
  destination: null,
  modes: ['bus', 'metro', 'car'],
  departAt: null,
  activeRouteIndex: 0,
  showAirField: true,
  colorByAir: false,
  setOrigin: (origin) => set({ origin }),
  setDestination: (destination) => set({ destination }),
  setModes: (modes) => set({ modes }),
  toggleMode: (mode) =>
    set((state) => ({
      modes: state.modes.includes(mode) ? state.modes.filter((value) => value !== mode) : [...state.modes, mode],
    })),
  setDepartAt: (departAt) => set({ departAt }),
  setActiveRouteIndex: (activeRouteIndex) => set({ activeRouteIndex }),
  setShowAirField: (showAirField) => set({ showAirField }),
  setColorByAir: (colorByAir) => set({ colorByAir }),
  swap: () => set((state) => ({ origin: state.destination, destination: state.origin })),
}));

const ADMIN_TOKEN_KEY = 'zephyr-admin-token';

type AdminTokenListener = (token: string | null) => void;
const adminTokenListeners = new Set<AdminTokenListener>();

export function readAdminToken(): string | null {
  return sessionStorage.getItem(ADMIN_TOKEN_KEY);
}

/**
 * sessionStorage changes do not notify the same tab, so the admin page would
 * stay on its sign-in screen after a successful dialog sign-in. Listeners make
 * the page react to the new token at once.
 */
export function onAdminTokenChange(listener: AdminTokenListener): () => void {
  adminTokenListeners.add(listener);
  return () => {
    adminTokenListeners.delete(listener);
  };
}

export function writeAdminToken(token: string | null): void {
  if (token) sessionStorage.setItem(ADMIN_TOKEN_KEY, token);
  else sessionStorage.removeItem(ADMIN_TOKEN_KEY);
  for (const listener of adminTokenListeners) listener(token);
}
