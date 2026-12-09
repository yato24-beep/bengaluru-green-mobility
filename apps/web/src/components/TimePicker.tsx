import { useEffect, useMemo, useRef, useState } from 'react';
import { CalendarClock, Check, ChevronDown } from 'lucide-react';

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

function slotLabel(date: Date, now: Date): string {
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  if (date.toDateString() === now.toDateString()) return `Today ${time}`;
  return `${new Intl.DateTimeFormat('en-IN', { weekday: 'short' }).format(date)} ${time}`;
}

export function TimePicker({
  value,
  onChange,
}: {
  value: string | null;
  onChange: (value: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const now = useMemo(() => new Date(), [open]);

  const slots = useMemo(() => {
    const start = new Date();
    start.setSeconds(0, 0);
    start.setMinutes(Math.ceil((start.getMinutes() + 1) / 15) * 15);
    return Array.from({ length: 96 }, (_, index) => new Date(start.getTime() + index * 15 * 60_000));
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const label = value
    ? `Leave ${new Intl.DateTimeFormat('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false }).format(
        new Date(value),
      )}`
    : 'Leave now';

  function choose(date: Date | null) {
    onChange(date ? date.toISOString() : null);
    setOpen(false);
  }

  return (
    <div className="relative" ref={rootRef}>
      <button
        type="button"
        className="chip min-h-[36px] gap-1.5 text-muted data-[active=true]:text-ink"
        data-active={value !== null}
        onClick={() => setOpen((current) => !current)}
        aria-expanded={open}
        aria-haspopup="dialog"
      >
        <CalendarClock size={14} strokeWidth={1.8} aria-hidden />
        {label}
        <ChevronDown size={13} strokeWidth={2} aria-hidden className="opacity-60" />
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Departure time"
          className="absolute bottom-full left-0 z-40 mb-2 w-[248px] overflow-hidden border border-border-strong bg-surface shadow-lift"
        >
          <div className="p-1.5">
            {[
              { text: 'Leave now', date: null as Date | null },
              { text: 'Leave in 30 min', date: new Date(Date.now() + 30 * 60_000) },
              { text: 'Leave in 1 hour', date: new Date(Date.now() + 60 * 60_000) },
            ].map((option) => {
              const active = option.date === null ? value === null : false;
              return (
                <button
                  key={option.text}
                  type="button"
                  onClick={() => choose(option.date)}
                  className="flex w-full items-center justify-between px-2.5 py-2 text-left text-[13px] hover:bg-sunken"
                >
                  {option.text}
                  {active && <Check size={14} strokeWidth={2.4} className="text-primary" aria-hidden />}
                </button>
              );
            })}
          </div>
          <div className="border-t border-border px-3 py-2 text-[9px] uppercase tracking-[0.16em] text-muted">Next 24 hours</div>
          <ul className="max-h-[212px] overflow-y-auto pb-1">
            {slots.map((slot) => {
              const active = value !== null && new Date(value).getTime() === slot.getTime();
              return (
                <li key={slot.toISOString()}>
                  <button
                    type="button"
                    onClick={() => choose(slot)}
                    className={`flex w-full items-center justify-between px-3 py-1.5 text-left text-[13px] tabular hover:bg-sunken ${
                      active ? 'text-primary' : ''
                    }`}
                  >
                    {slotLabel(slot, now)}
                    {active && <Check size={13} strokeWidth={2.4} aria-hidden />}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}
