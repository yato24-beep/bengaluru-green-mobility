import { useEffect, useId, useRef, useState } from 'react';
import { Crosshair } from 'lucide-react';
import type { GeocodeResult } from '@zephyr/shared';
import { api } from '../lib/api';
import type { Place } from '../lib/store';

interface Props {
  label: string;
  value: Place | null;
  placeholder: string;
  onChange: (place: Place | null) => void;
  allowLocate?: boolean;
}

/** Places wants one token for a whole keystroke burst, not one per request. */
function newSessionToken(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function locateMessage(error: GeolocationPositionError): string {
  if (error.code === error.PERMISSION_DENIED) {
    return 'Location permission was blocked. Allow it in the browser, or type a place.';
  }
  if (error.code === error.POSITION_UNAVAILABLE) {
    return 'Your location is unavailable right now. Type a place instead.';
  }
  if (error.code === error.TIMEOUT) {
    return 'Finding your location timed out. Try again, or type a place.';
  }
  return 'Could not read your location. Type a place instead.';
}

export function PlaceInput({ label, value, placeholder, onChange, allowLocate }: Props) {
  const id = useId();
  const listId = `${id}-list`;
  const [text, setText] = useState(value?.label ?? '');
  const [results, setResults] = useState<GeocodeResult[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [locating, setLocating] = useState(false);
  const session = useRef<string>(newSessionToken());

  useEffect(() => {
    setText(value?.label ?? '');
  }, [value?.label]);

  useEffect(() => {
    if (!open || text.trim().length < 2) {
      setResults([]);
      return;
    }
    const timer = setTimeout(async () => {
      setBusy(true);
      try {
        const found = await api.geocode(text.trim(), 6, session.current);
        setResults(found);
        setActive(found.length > 0 ? 0 : -1);
        setMessage(found.length === 0 ? 'No places found in Bengaluru.' : null);
      } catch {
        setMessage('Search is unavailable. Drop a pin on the map.');
      } finally {
        setBusy(false);
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [text, open]);

  function choose(result: GeocodeResult) {
    onChange({ lat: result.lat, lon: result.lon, label: result.label });
    setText(result.label);
    setOpen(false);
    setResults([]);
    setMessage(null);
    session.current = newSessionToken();
  }

  function locate() {
    setMessage(null);
    if (!navigator.geolocation) {
      setMessage('This browser cannot share a location. Type a place instead.');
      return;
    }
    if (typeof window !== 'undefined' && !window.isSecureContext) {
      setMessage('Location needs a secure page (https or localhost). Type a place instead.');
      return;
    }
    setLocating(true);
    try {
      navigator.geolocation.getCurrentPosition(
        async (position) => {
          const { latitude, longitude } = position.coords;
          let label = 'My location';
          let naming = 'ok';
          try {
            const result = await api.reverse(latitude, longitude);
            if (result?.label) label = result.label;
            else naming = 'unnamed';
          } catch {
            naming = 'unnamed';
          }
          onChange({ lat: latitude, lon: longitude, label });
          setText(label);
          setOpen(false);
          setLocating(false);
          if (naming === 'unnamed') {
            setMessage('Found your position, but could not name the area. You can still plan from here.');
          }
        },
        (error) => {
          setLocating(false);
          setMessage(locateMessage(error));
        },
        { enableHighAccuracy: true, timeout: 12_000, maximumAge: 60_000 },
      );
    } catch {
      setLocating(false);
      setMessage('Location is blocked in this browser. Type a place instead.');
    }
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setOpen(true);
      setActive((current) => Math.min(results.length - 1, current + 1));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActive((current) => Math.max(0, current - 1));
    } else if (event.key === 'Enter' && open && active >= 0 && results[active]) {
      event.preventDefault();
      choose(results[active]!);
    } else if (event.key === 'Escape') {
      setOpen(false);
    }
  }

  return (
    <div className="relative">
      <div className="flex items-center gap-2 px-3 focus-within:shadow-[inset_0_-2px_0_var(--accent)]">
        <label htmlFor={id} className="label w-9 shrink-0">
          {label}
        </label>
        <input
          id={id}
          role="combobox"
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={active >= 0 ? `${id}-option-${active}` : undefined}
          className="h-[46px] w-full min-w-0 bg-transparent pr-8 text-[14px] text-ink outline-none placeholder:text-muted"
          placeholder={placeholder}
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            setOpen(true);
            if (event.target.value === '') onChange(null);
          }}
          onFocus={() => {
            session.current = newSessionToken();
            setOpen(true);
          }}
          onBlur={() => setTimeout(() => setOpen(false), 120)}
          onKeyDown={onKeyDown}
          autoComplete="off"
        />
      </div>

      {allowLocate ? (
        <button
          type="button"
          onClick={locate}
          className="absolute right-1.5 top-1/2 grid h-8 w-8 -translate-y-1/2 place-items-center text-muted transition-colors hover:text-ink"
          aria-label="Use my location"
          title="Use my location"
          aria-busy={locating}
        >
          <Crosshair
            size={15}
            strokeWidth={1.9}
            className={locating ? 'animate-spin' : undefined}
            aria-hidden
          />
        </button>
      ) : busy ? (
        <span className="absolute right-3 top-1/2 h-1.5 w-1.5 -translate-y-1/2 animate-pulse rounded-full bg-accent" />
      ) : null}

      {open && (results.length > 0 || message) && (
        <ul
          id={listId}
          role="listbox"
          className="absolute left-0 right-0 z-30 mt-1 border border-border-strong bg-surface py-1 shadow-lift"
        >
          {results.map((result, index) => (
            <li
              key={`${result.label}-${result.lat}-${result.lon}-${index}`}
              id={`${id}-option-${index}`}
              role="option"
              aria-selected={index === active}
              className={`mx-1 flex cursor-pointer flex-col px-2 py-1.5 ${
                index === active ? 'bg-sunken' : ''
              }`}
              onMouseDown={(event) => {
                event.preventDefault();
                choose(result);
              }}
              onMouseEnter={() => setActive(index)}
            >
              <span className="truncate text-[13px] font-medium text-ink">{result.label}</span>
              {result.secondary && (
                <span className="truncate text-[10.5px] text-muted">{result.secondary}</span>
              )}
            </li>
          ))}
          {results.length === 0 && message && (
            <li className="px-3 py-2 text-[12px] text-muted">{message}</li>
          )}
        </ul>
      )}
      {message && !open && <p className="px-3 pb-2 text-[10.5px] text-muted">{message}</p>}
    </div>
  );
}
