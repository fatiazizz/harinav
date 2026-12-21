import { useId, useState } from 'react';
import { ApiError, apiPost, type PrivacySettings } from '../../api/client';

interface Props {
  onDone: () => void;
  onCancel: () => void;
}

/**
 * Sign in or create an account (FR-02). Registration asks for both privacy
 * choices, and both start OFF (DEC-32). Accounts are active at once: there is
 * no email verification in this version (DEC-17).
 */
export function AuthForm({ onDone, onCancel }: Props) {
  const id = useId();
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [privacy, setPrivacy] = useState<PrivacySettings>({
    saveTripHistory: false,
    savePreferences: false,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (mode === 'login') await apiPost('/auth/login', { email, password });
      else await apiPost('/auth/register', { email, password, ...privacy });
      setPassword('');
      onDone();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="auth-form" aria-labelledby={`${id}-title`}>
      <div className="segmented" role="tablist" aria-label="Account">
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'login'}
          className={mode === 'login' ? 'on' : ''}
          onClick={() => setMode('login')}
        >
          Sign in
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'register'}
          className={mode === 'register' ? 'on' : ''}
          onClick={() => setMode('register')}
        >
          Create account
        </button>
      </div>
      <h2 id={`${id}-title`} className="sr-only">
        {mode === 'login' ? 'Sign in' : 'Create account'}
      </h2>
      <form onSubmit={submit}>
        <label>
          Email
          <input
            type="email"
            autoComplete="email"
            required
            maxLength={254}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </label>
        <label>
          Password
          <input
            type="password"
            autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
            required
            minLength={mode === 'register' ? 10 : undefined}
            maxLength={128}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
        {mode === 'register' && (
          <>
            <p className="field-hint">At least 10 characters.</p>
            <fieldset className="privacy-choices">
              <legend>Your privacy choices (you can change them later)</legend>
              <label className="check">
                <input
                  type="checkbox"
                  checked={privacy.saveTripHistory}
                  onChange={(e) => setPrivacy({ ...privacy, saveTripHistory: e.target.checked })}
                />
                <span>
                  <strong>Save my trip history</strong>
                  <span className="muted small">
                    {' '}
                    Keep your finished trips after you sign out: your own labels, times and stop
                    times. When off, a trip is removed when it ends or when you sign out. Plans you
                    save for later are kept either way, until you delete them.
                  </span>
                </span>
              </label>
              <label className="check">
                <input
                  type="checkbox"
                  checked={privacy.savePreferences}
                  onChange={(e) => setPrivacy({ ...privacy, savePreferences: e.target.checked })}
                />
                <span>
                  <strong>Remember my route preferences</strong>
                  <span className="muted small">
                    {' '}
                    Let HariNav use preferences you save yourself (such as avoiding tolls) when it
                    plans. Nothing is saved without your action.
                  </span>
                </span>
              </label>
            </fieldset>
          </>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <div className="button-row">
          <button type="submit" className="primary" disabled={busy}>
            {busy ? 'Please wait…' : mode === 'login' ? 'Sign in' : 'Create account'}
          </button>
          <button type="button" className="link" onClick={onCancel}>
            Cancel
          </button>
        </div>
        {mode === 'register' && (
          <p className="muted small">
            Your account is active straight away; this version does not verify email addresses.
          </p>
        )}
      </form>
    </section>
  );
}
