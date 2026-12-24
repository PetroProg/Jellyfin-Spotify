import { create } from 'zustand';

export type AppTheme = 'liquid-glass' | 'catppuccin';

const STORAGE_KEY = 'jellyfy_theme';

const THEME_META_COLOR: Record<AppTheme, string> = {
  'liquid-glass': '#24232c',
  catppuccin: '#1e1e2e',
};

function readInitialTheme(): AppTheme {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === 'catppuccin' || saved === 'liquid-glass') {
      return saved;
    }
  } catch {
    // ignore storage errors
  }
  return 'liquid-glass';
}

export function applyThemeToDom(theme: AppTheme): void {
  if (typeof document === 'undefined') return;
  document.documentElement.dataset.theme = theme;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute('content', THEME_META_COLOR[theme]);
  }
}

interface ThemeState {
  theme: AppTheme;
  setTheme: (theme: AppTheme) => void;
  toggleTheme: () => void;
}

const initialTheme = readInitialTheme();
applyThemeToDom(initialTheme);

export const useThemeStore = create<ThemeState>((set, get) => ({
  theme: initialTheme,
  setTheme: (theme) => {
    try {
      localStorage.setItem(STORAGE_KEY, theme);
    } catch {
      // ignore storage errors
    }
    applyThemeToDom(theme);
    set({ theme });
  },
  toggleTheme: () => {
    const next: AppTheme = get().theme === 'liquid-glass' ? 'catppuccin' : 'liquid-glass';
    get().setTheme(next);
  },
}));
