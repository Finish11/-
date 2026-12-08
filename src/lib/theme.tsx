import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';

export type ThemeMode = 'dark' | 'light';
export type Accent = 'cyan' | 'violet' | 'emerald' | 'amber' | 'rose';

export const ACCENTS: Array<{ id: Accent; label: string; swatch: string }> = [
  { id: 'cyan', label: 'Циан', swatch: '#22d3ee' },
  { id: 'violet', label: 'Фиолет', swatch: '#a78bfa' },
  { id: 'emerald', label: 'Изумруд', swatch: '#34d399' },
  { id: 'amber', label: 'Янтарь', swatch: '#fbbf24' },
  { id: 'rose', label: 'Роза', swatch: '#fb7185' },
];

const THEME_KEY = 'pulsenet.theme';
const ACCENT_KEY = 'pulsenet.accent';

function readStored(key: string, fallback: string): string {
  try {
    return window.localStorage.getItem(key) || fallback;
  } catch {
    return fallback;
  }
}

interface ThemeContextValue {
  theme: ThemeMode;
  accent: Accent;
  setTheme: (t: ThemeMode) => void;
  setAccent: (a: Accent) => void;
  toggleTheme: () => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setThemeState] = useState<ThemeMode>(
    () => (typeof window === 'undefined' ? 'dark' : (readStored(THEME_KEY, 'dark') as ThemeMode))
  );
  const [accent, setAccentState] = useState<Accent>(
    () => (typeof window === 'undefined' ? 'cyan' : (readStored(ACCENT_KEY, 'cyan') as Accent))
  );

  useEffect(() => {
    const root = document.documentElement;
    root.setAttribute('data-theme', theme);
    root.setAttribute('data-accent', accent);
    root.style.colorScheme = theme;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', theme === 'dark' ? '#070b14' : '#f4f6fb');
    try {
      window.localStorage.setItem(THEME_KEY, theme);
      window.localStorage.setItem(ACCENT_KEY, accent);
    } catch {
      /* ignore */
    }
  }, [theme, accent]);

  const setTheme = useCallback((t: ThemeMode) => setThemeState(t), []);
  const setAccent = useCallback((a: Accent) => setAccentState(a), []);
  const toggleTheme = useCallback(() => setThemeState((t) => (t === 'dark' ? 'light' : 'dark')), []);

  const value = useMemo(
    () => ({ theme, accent, setTheme, setAccent, toggleTheme }),
    [theme, accent, setTheme, setAccent, toggleTheme]
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) {
    // Безопасное значение по умолчанию: компоненты не должны падать вне провайдера.
    return {
      theme: 'dark',
      accent: 'cyan',
      setTheme: () => undefined,
      setAccent: () => undefined,
      toggleTheme: () => undefined,
    };
  }
  return ctx;
}
