import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';

/** Two themes, chosen by hand. There is deliberately no "follow the system" mode. */
type ThemeChoice = 'light' | 'dark';

interface ThemeContextValue {
  choice: ThemeChoice;
  resolved: 'light' | 'dark';
  setChoice: (choice: ThemeChoice) => void;
  cycle: () => void;
}

const ThemeContext = createContext<ThemeContextValue>({
  choice: 'light',
  resolved: 'light',
  setChoice: () => undefined,
  cycle: () => undefined,
});

const STORAGE_KEY = 'zephyr-theme';

function storedTheme(): ThemeChoice {
  if (typeof window === 'undefined') return 'light';
  return localStorage.getItem(STORAGE_KEY) === 'dark' ? 'dark' : 'light';
}

/** `?theme=dark` pins a theme for shared links and reproducible audits. */
function themeFromUrl(): ThemeChoice | null {
  if (typeof window === 'undefined') return null;
  const value = new URLSearchParams(window.location.search).get('theme');
  return value === 'dark' || value === 'light' ? value : null;
}

function initialTheme(): ThemeChoice {
  return themeFromUrl() ?? storedTheme();
}

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [choice, setChoiceState] = useState<ThemeChoice>(initialTheme);
  const resolved = choice;

  const setChoice = useCallback((next: ThemeChoice) => {
    setChoiceState(next);
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      /* storage can be unavailable; the theme still applies for this session */
    }
  }, []);

  const cycle = useCallback(() => {
    setChoice(resolved === 'dark' ? 'light' : 'dark');
  }, [resolved, setChoice]);

  useEffect(() => {
    document.documentElement.dataset.theme = resolved;
    document.documentElement.style.colorScheme = resolved;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', resolved === 'dark' ? '#12120f' : '#eee9db');
  }, [resolved]);

  const value = useMemo(
    () => ({ choice, resolved, setChoice, cycle }),
    [choice, resolved, setChoice, cycle],
  );
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  return useContext(ThemeContext);
}
