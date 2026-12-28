import { useCallback, useEffect, useState } from 'react';

export interface SavedVisitorLocation {
  nodeId: string;
  name: string;
  buildingName: string;
  level: number;
  floorName?: string;
  headingDeg?: number | null;
  source: 'photo' | 'manual';
  updatedAt: number;
}

const EVENT_NAME = 'navigator:location-changed';
const SENIOR_EVENT = 'navigator:senior-mode-changed';
const SENIOR_KEY = 'navigator_senior_mode';
const UNIT_EVENT = 'navigator:distance-unit-changed';
const UNIT_KEY = 'navigator_distance_unit';

export type DistanceUnit = 'm' | 'ft';

export function getSavedDistanceUnit(): DistanceUnit {
  try {
    return localStorage.getItem(UNIT_KEY) === 'ft' ? 'ft' : 'm';
  } catch {
    return 'm';
  }
}

export function formatDistanceUnit(meters: number, unit: DistanceUnit = getSavedDistanceUnit()): string {
  const safeM = Number.isFinite(meters) && meters > 0 ? meters : 0;
  if (unit === 'ft') {
    return `${Math.round(safeM * 3.28084)} ft`;
  }
  return `${Math.round(safeM)} m`;
}

export function useDistanceUnit() {
  const [unit, setUnitState] = useState<DistanceUnit>(() => getSavedDistanceUnit());

  useEffect(() => {
    const sync = () => setUnitState(getSavedDistanceUnit());
    window.addEventListener(UNIT_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(UNIT_EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);

  const toggleUnit = useCallback(() => {
    try {
      const next: DistanceUnit = getSavedDistanceUnit() === 'm' ? 'ft' : 'm';
      localStorage.setItem(UNIT_KEY, next);
      setUnitState(next);
      window.dispatchEvent(new CustomEvent(UNIT_EVENT));
    } catch {
      // Ignore
    }
  }, []);

  return { unit, toggleUnit };
}

function storageKey(slug: string): string {
  return `navigator_visitor_loc_${slug}`;
}

export function getSavedLocation(slug: string): SavedVisitorLocation | null {
  try {
    const raw = localStorage.getItem(storageKey(slug));
    if (!raw) return null;
    return JSON.parse(raw) as SavedVisitorLocation;
  } catch {
    return null;
  }
}

export function saveVisitorLocation(slug: string, loc: SavedVisitorLocation | null): void {
  try {
    if (!loc) {
      localStorage.removeItem(storageKey(slug));
    } else {
      localStorage.setItem(storageKey(slug), JSON.stringify(loc));
    }
    window.dispatchEvent(new CustomEvent(EVENT_NAME, { detail: { slug } }));
  } catch {
    // Ignore storage failures
  }
}

export function useVisitorLocation(slug: string | undefined) {
  const [location, setLocationState] = useState<SavedVisitorLocation | null>(() =>
    slug ? getSavedLocation(slug) : null,
  );

  useEffect(() => {
    if (!slug) {
      setLocationState(null);
      return;
    }
    setLocationState(getSavedLocation(slug));

    const handleChange = () => {
      setLocationState(getSavedLocation(slug));
    };

    window.addEventListener(EVENT_NAME, handleChange);
    window.addEventListener('storage', handleChange);
    return () => {
      window.removeEventListener(EVENT_NAME, handleChange);
      window.removeEventListener('storage', handleChange);
    };
  }, [slug]);

  const setLocation = useCallback(
    (loc: SavedVisitorLocation | null) => {
      if (!slug) return;
      saveVisitorLocation(slug, loc);
      setLocationState(loc);
    },
    [slug],
  );

  return { location, setLocation };
}

export function useSeniorMode() {
  const [seniorMode, setSeniorState] = useState<boolean>(() => {
    try {
      return localStorage.getItem(SENIOR_KEY) === '1';
    } catch {
      return false;
    }
  });

  useEffect(() => {
    const sync = () => {
      try {
        const active = localStorage.getItem(SENIOR_KEY) === '1';
        setSeniorState(active);
        document.documentElement.classList.toggle('senior-mode', active);
      } catch {
        // Ignore
      }
    };
    window.addEventListener(SENIOR_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(SENIOR_EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);

  const toggleSeniorMode = useCallback(() => {
    try {
      const next = localStorage.getItem(SENIOR_KEY) !== '1';
      localStorage.setItem(SENIOR_KEY, next ? '1' : '0');
      document.documentElement.classList.toggle('senior-mode', next);
      setSeniorState(next);
      window.dispatchEvent(new CustomEvent(SENIOR_EVENT));
    } catch {
      // Ignore
    }
  }, []);

  return { seniorMode, toggleSeniorMode };
}

export function formatEta(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '< 1 min';
  if (seconds < 60) return `${Math.round(seconds)} sec`;
  const mins = Math.floor(seconds / 60);
  const rem = Math.round(seconds % 60);
  if (mins >= 10 || rem < 10) return `${mins} min`;
  return `${mins} min ${rem}s`;
}

export function formatLevel(level: number, floorName?: string): string {
  if (floorName && floorName.trim()) return floorName;
  if (level === 0) return 'Ground Floor';
  if (level < 0) return `Basement ${Math.abs(level)}`;
  return `Floor ${level}`;
}

export function estimateWalkSteps(meters: number): number {
  if (!Number.isFinite(meters) || meters <= 0) return 0;
  return Math.max(1, Math.round(meters / 0.72));
}

export function formatHumanDistance(
  meters: number,
  floorDiff = 0,
): {
  metersRounded: number;
  steps: number;
  etaSec: number;
  etaLabel: string;
  feelLabel: string;
  floorHint: string;
} {
  const safeM = Number.isFinite(meters) && meters > 0 ? meters : 0;
  const metersRounded = Math.round(safeM);
  const steps = estimateWalkSteps(safeM);
  const etaSec = safeM > 0 ? Math.max(5, Math.round(safeM / 1.3)) : 0;
  const etaLabel = safeM === 0 ? 'Here' : formatEta(etaSec);

  let feelLabel = 'You are here';
  if (safeM > 0 && safeM <= 15) feelLabel = 'Right nearby';
  else if (safeM <= 50) feelLabel = 'Short walk';
  else if (safeM <= 140) feelLabel = '1–2 min walk';
  else if (safeM > 140) feelLabel = 'Across wing';

  const absFloor = Math.abs(floorDiff);
  const floorHint =
    absFloor === 0
      ? ''
      : `${absFloor} floor${absFloor === 1 ? '' : 's'} ${floorDiff > 0 ? 'up' : 'down'}`;

  return { metersRounded, steps, etaSec, etaLabel, feelLabel, floorHint };
}
