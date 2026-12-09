import { Link, useLocation } from 'react-router-dom';
import { House } from 'lucide-react';
import { AdminDialog } from './AdminDialog';
import { ThemeToggle } from './ThemeToggle';

const CONTROL =
  'min-h-[40px] border border-border-strong bg-surface px-2.5 text-[9.5px] uppercase tracking-[0.16em] text-ink transition-colors hover:bg-sunken';

/** Same 40px row as the theme control, with the icon and label centred as one unit. */
const HOME =
  'inline-flex h-10 items-center justify-center gap-1.5 border border-border-strong bg-surface px-3 text-[9.5px] uppercase leading-none tracking-[0.16em] text-ink transition-colors hover:bg-sunken';

/**
 * The only chrome over the map: one square theme control and either the quiet
 * Admin trigger or, on the dashboard, the way back to the planner.
 */
export function Header() {
  const location = useLocation();
  const onAdmin = location.pathname.startsWith('/admin');

  return (
    <header className="pointer-events-none absolute inset-x-0 top-0 z-30 flex items-start justify-end gap-2 p-3 sm:p-4">
      <div className="pointer-events-auto flex items-center gap-2">
        <ThemeToggle />
        {onAdmin ? (
          <Link to="/" className={HOME} aria-label="Home, back to the planner" title="Back to the planner">
            <House size={14} strokeWidth={1.8} aria-hidden />
            <span>Home</span>
          </Link>
        ) : (
          <AdminDialog
            trigger={
              <button type="button" className={CONTROL}>
                Admin
              </button>
            }
          />
        )}
      </div>
    </header>
  );
}
