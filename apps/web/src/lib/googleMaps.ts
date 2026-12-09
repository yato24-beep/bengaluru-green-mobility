/** Loads the Google Maps JavaScript API once per page. */
let loading: Promise<void> | null = null;

/**
 * True only when the constructors we use exist. `google.maps` appears as a partial
 * namespace before the main module finishes, so testing the namespace alone let the
 * map start too early and throw "loaded without maps namespace".
 */
export function googleMapsLoaded(): boolean {
  const google = (window as unknown as { google?: { maps?: { Map?: unknown } } }).google;
  return typeof google?.maps?.Map === 'function';
}

export function loadGoogleMaps(key: string): Promise<void> {
  if (googleMapsLoaded()) return Promise.resolve();
  if (loading) return loading;
  loading = new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    // loading=async lets the bootstrap stop blocking the first paint. The bootstrap
    // calls back before `Map` exists, so readiness is polled until the constructor
    // is actually installed.
    script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(key)}&v=weekly&libraries=places&loading=async`;
    script.async = true;
    script.onload = () => {
      const started = Date.now();
      const poll = () => {
        if (googleMapsLoaded()) resolve();
        else if (Date.now() - started > 8000) reject(new Error('Google Maps namespace never appeared'));
        else setTimeout(poll, 50);
      };
      poll();
    };
    script.onerror = () => reject(new Error('Google Maps JavaScript API failed to load'));
    document.head.appendChild(script);
  });
  return loading;
}
