import { useCallback, useEffect, useState } from 'react';

export type VisualThemeMode = 'daylight' | 'cyber';

const THEME_STORAGE_KEY = 'navigator_visual_theme_v1';
const THEME_EVENT = 'navigator-visual-theme-changed';

export function getSavedVisualTheme(): VisualThemeMode {
  if (typeof window === 'undefined') return 'daylight';
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === 'cyber' || saved === 'daylight') return saved;
  } catch {
    // Ignore storage errors
  }
  return 'daylight';
}

function syncDocumentThemeClass(mode: VisualThemeMode): void {
  if (typeof document === 'undefined') return;
  if (mode === 'cyber') {
    document.documentElement.classList.add('theme-cyber');
  } else {
    document.documentElement.classList.remove('theme-cyber');
  }
}

export function setVisualTheme(mode: VisualThemeMode): void {
  try {
    localStorage.setItem(THEME_STORAGE_KEY, mode);
  } catch {
    // Ignore
  }
  syncDocumentThemeClass(mode);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(THEME_EVENT, { detail: mode }));
  }
}

export function useVisualTheme(): {
  theme: VisualThemeMode;
  isCyber: boolean;
  toggleTheme: () => void;
  setTheme: (mode: VisualThemeMode) => void;
} {
  const [theme, setThemeState] = useState<VisualThemeMode>(() => {
    const initial = getSavedVisualTheme();
    syncDocumentThemeClass(initial);
    return initial;
  });

  useEffect(() => {
    syncDocumentThemeClass(theme);
    const onChange = () => setThemeState(getSavedVisualTheme());
    window.addEventListener(THEME_EVENT, onChange);
    window.addEventListener('storage', onChange);
    return () => {
      window.removeEventListener(THEME_EVENT, onChange);
      window.removeEventListener('storage', onChange);
    };
  }, [theme]);

  const toggleTheme = useCallback(() => {
    const next: VisualThemeMode = getSavedVisualTheme() === 'cyber' ? 'daylight' : 'cyber';
    setVisualTheme(next);
    setThemeState(next);
  }, []);

  const setTheme = useCallback((mode: VisualThemeMode) => {
    setVisualTheme(mode);
    setThemeState(mode);
  }, []);

  return {
    theme,
    isCyber: theme === 'cyber',
    toggleTheme,
    setTheme,
  };
}

export function hexToRgbTriplet(hex?: string | null): string {
  const clean = (hex || '#0ea5e9').replace('#', '').trim();
  if (clean.length === 3) {
    const r = parseInt(clean[0] + clean[0], 16);
    const g = parseInt(clean[1] + clean[1], 16);
    const b = parseInt(clean[2] + clean[2], 16);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      return `${r}, ${g}, ${b}`;
    }
  }
  if (clean.length === 6) {
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      return `${r}, ${g}, ${b}`;
    }
  }
  return '14, 165, 233';
}

export function buildVenueAccentStyle(accentHex?: string | null): React.CSSProperties {
  const accent = accentHex && accentHex.startsWith('#') ? accentHex : '#0ea5e9';
  const rgb = hexToRgbTriplet(accent);
  return {
    '--venue-accent': accent,
    '--venue-accent-rgb': rgb,
  } as React.CSSProperties;
}
