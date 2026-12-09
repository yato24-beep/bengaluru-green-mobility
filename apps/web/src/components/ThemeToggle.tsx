import { Moon, Sun } from 'lucide-react';
import { useTheme } from '../lib/theme';

/** One round icon button. Toggles light and dark directly, with no system mode. */
export function ThemeToggle() {
  const { resolved, cycle } = useTheme();
  const next = resolved === 'dark' ? 'light' : 'dark';
  return (
    <button
      type="button"
      onClick={cycle}
      className="icon-btn h-10 w-10 bg-surface/90 text-ink backdrop-blur"
      aria-label={`Switch to ${next} theme`}
      aria-pressed={resolved === 'dark'}
      title={`Switch to ${next} theme`}
    >
      {resolved === 'dark' ? (
        <Moon size={17} strokeWidth={1.7} aria-hidden />
      ) : (
        <Sun size={17} strokeWidth={1.7} aria-hidden />
      )}
    </button>
  );
}
