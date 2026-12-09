import { BRAND_NAME } from '../lib/brand';

/**
 * The mark: a Z whose three strokes bow like airflow. The top and bottom bars
 * carry the breeze; the diagonal is the route between them. One weight, round
 * caps, no fill, so it stays readable at 16 px and as a 512 px app icon.
 */
export function ZephyrMark({ className = 'h-4 w-4' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 64 64"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeWidth={6.5}
      strokeLinecap="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M12 19.5c10-4.5 30-4.5 40 0" />
      <path d="M52 19.5c-6.2 9.4-25.8 17.2-40 25.5" />
      <path d="M12 45c10 4.5 30 4.5 40 0" />
    </svg>
  );
}

/**
 * Mark plus name, in the same slot the old square-and-text lockup used. The name
 * comes from the API (model.config.json → service.name), with a local fallback.
 */
export function Wordmark({ name, className = '' }: { name?: string; className?: string }) {
  return (
    <span className={`inline-flex items-center gap-2 ${className}`}>
      <ZephyrMark className="h-[18px] w-[18px] shrink-0 text-accent" />
      <span>{name ?? BRAND_NAME}</span>
    </span>
  );
}
