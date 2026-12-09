import type { Config } from 'tailwindcss';

export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        bg: 'var(--bg)',
        surface: 'var(--surface)',
        raised: 'var(--surface-raised)',
        sunken: 'var(--surface-sunken)',
        border: 'var(--border)',
        'border-strong': 'var(--border-strong)',
        ink: 'var(--text)',
        muted: 'var(--text-muted)',
        primary: 'var(--primary)',
        'primary-hover': 'var(--primary-hover)',
        'primary-soft': 'var(--primary-soft)',
        'on-primary': 'var(--on-primary)',
        accent: 'var(--accent)',
        'accent-soft': 'var(--accent-soft)',
        success: 'var(--success)',
        warning: 'var(--warning)',
        danger: 'var(--danger)',
        focus: 'var(--focus-ring)',
      },
      fontFamily: {
        ui: ['"Archivo Variable"', 'system-ui', 'sans-serif'],
        display: ['"Fraunces Variable"', 'Georgia', 'serif'],
        mono: ['"IBM Plex Mono"', 'ui-monospace', 'monospace'],
      },
      fontSize: {
        xs: '0.75rem',
        sm: '0.8125rem',
        base: '0.875rem',
        md: '1rem',
        lg: '1.25rem',
        xl: '1.5rem',
        '2xl': '2rem',
        '3xl': '2.75rem',
      },
      borderRadius: {
        card: '0px',
        input: '0px',
        pill: '0px',
      },
      boxShadow: {
        float: '5px 5px 0 color-mix(in srgb, #14161a 9%, transparent)',
        lift: '8px 8px 0 color-mix(in srgb, #14161a 12%, transparent)',
      },
      transitionTimingFunction: {
        civic: 'cubic-bezier(.2,.8,.2,1)',
      },
      spacing: {
        4.5: '1.125rem',
        13: '3.25rem',
      },
    },
  },
  plugins: [],
} satisfies Config;
