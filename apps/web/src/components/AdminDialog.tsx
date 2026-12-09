import { useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { useNavigate } from 'react-router-dom';
import { X } from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { writeAdminToken } from '../lib/store';

const PREFILL_USERNAME = (import.meta.env.VITE_ADMIN_PREFILL_USERNAME as string | undefined) ?? '';
const PREFILL_PASSWORD = (import.meta.env.VITE_ADMIN_PREFILL_PASSWORD as string | undefined) ?? '';

export function AdminDialog({ trigger }: { trigger: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const [username, setUsername] = useState(PREFILL_USERNAME || 'admin');
  const [password, setPassword] = useState(PREFILL_PASSWORD);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const token = await api.login(username, password);
      writeAdminToken(token.token);
      setOpen(false);
      navigate('/admin');
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : 'Sign-in failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger asChild>{trigger}</Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/30 backdrop-blur-[1px]" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 w-[min(92vw,360px)] -translate-x-1/2 -translate-y-1/2 rounded-card border border-border bg-surface p-5 shadow-float">
          <div className="mb-4 flex items-start justify-between">
            <div>
              <Dialog.Title className="font-display text-xl">Admin sign-in</Dialog.Title>
              <Dialog.Description className="mt-1 text-sm text-muted">
                Read-only access to aggregated, anonymised journey data.
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <button className="btn h-9 min-h-0 w-9 border-transparent p-0" aria-label="Close">
                <X size={16} strokeWidth={1.5} aria-hidden />
              </button>
            </Dialog.Close>
          </div>
          <form onSubmit={submit} className="space-y-3">
            <div>
              <label htmlFor="admin-username" className="label">
                Username
              </label>
              <input
                id="admin-username"
                className="mt-1 w-full rounded-input border border-border bg-surface-raised px-3 py-2"
                value={username}
                onChange={(event) => setUsername(event.target.value)}
                autoComplete="username"
                required
              />
            </div>
            <div>
              <label htmlFor="admin-password" className="label">
                Password
              </label>
              <input
                id="admin-password"
                type="password"
                className="mt-1 w-full rounded-input border border-border bg-surface-raised px-3 py-2"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                autoComplete="current-password"
                required
              />
            </div>
            {error && (
              <p role="alert" className="text-sm" style={{ color: 'var(--danger)' }}>
                {error}
              </p>
            )}
            <button type="submit" className="btn btn-primary w-full" disabled={busy}>
              {busy ? 'Signing in…' : 'Sign in'}
            </button>
            {PREFILL_PASSWORD && (
              <p className="text-xs leading-relaxed text-muted">
                Credentials are pre-filled from the public browser bundle. The admin account is a read-only
                viewer of aggregated data; use a unique password.
              </p>
            )}
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
