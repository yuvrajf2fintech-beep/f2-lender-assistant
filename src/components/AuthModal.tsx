import React, { useEffect, useState } from 'react';
import { Eye, EyeOff, Lock, LogIn, UserPlus, X } from 'lucide-react';
import { api } from '../api';
import type { AuthUser } from '../types';

interface AuthModalProps {
  open: boolean;
  initialMode?: 'login' | 'register';
  reason?: string;
  onClose: () => void;
  onAuthenticated: (user: AuthUser, mode: 'login' | 'register') => void;
}

export const AuthModal: React.FC<AuthModalProps> = ({
  open,
  initialMode = 'login',
  reason,
  onClose,
  onAuthenticated,
}) => {
  const [mode, setMode] = useState<'login' | 'register'>(initialMode);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (open) {
      setMode(initialMode);
      setError('');
      setPassword('');
      setConfirmPassword('');
      setShowPassword(false);
    }
  }, [open, initialMode]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, submitting, onClose]);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setError('');

    const cleanEmail = email.trim();
    if (!cleanEmail) {
      setError('Please enter your email address.');
      return;
    }
    if (!password) {
      setError('Please enter your password.');
      return;
    }
    if (mode === 'register') {
      if (password.length < 6) {
        setError('Password must be at least 6 characters long.');
        return;
      }
      if (password !== confirmPassword) {
        setError('Passwords do not match.');
        return;
      }
    }

    setSubmitting(true);
    try {
      const res =
        mode === 'register'
          ? await api.register({ name: name.trim(), email: cleanEmail, password })
          : await api.login({ email: cleanEmail, password });
      setName('');
      setEmail('');
      setPassword('');
      setConfirmPassword('');
      onAuthenticated(res.user, mode);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
      onClick={() => {
        if (!submitting) onClose();
      }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="auth-modal-title"
    >
      <div
        className="w-full max-w-md rounded-2xl border border-teal-500/30 bg-[#0b1817] p-5 sm:p-6 shadow-2xl text-zinc-100"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 mb-4">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl border border-teal-400/30 bg-teal-500/15 flex items-center justify-center shrink-0">
              <Lock className="w-4 h-4 text-teal-300" />
            </div>
            <div>
              <h2 id="auth-modal-title" className="text-base font-bold text-white leading-tight">
                {mode === 'login' ? 'Sign in to F2 Lender Assistant' : 'Create your account'}
              </h2>
              <p className="text-xs text-zinc-400 mt-0.5">
                {mode === 'login'
                  ? 'Access Knowledge Base management and raw file uploads.'
                  : 'Register to upload raw files and manage the Knowledge Base.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="rounded-lg p-1.5 text-zinc-400 hover:text-white hover:bg-white/[0.08] disabled:opacity-50"
            aria-label="Close authentication modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {reason && (
          <div className="mb-4 rounded-xl border border-amber-400/30 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-100">
            {reason}
          </div>
        )}

        <div className="grid grid-cols-2 gap-1 rounded-xl border border-white/[0.09] bg-black/30 p-1 mb-4">
          <button
            type="button"
            onClick={() => {
              setMode('login');
              setError('');
            }}
            className={`inline-flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-semibold transition-colors ${
              mode === 'login'
                ? 'bg-white/[0.12] text-white border border-white/[0.14]'
                : 'text-zinc-400 hover:text-zinc-100 border border-transparent'
            }`}
          >
            <LogIn className="w-3.5 h-3.5" />
            <span>Sign in</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('register');
              setError('');
            }}
            className={`inline-flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-semibold transition-colors ${
              mode === 'register'
                ? 'bg-white/[0.12] text-white border border-white/[0.14]'
                : 'text-zinc-400 hover:text-zinc-100 border border-transparent'
            }`}
          >
            <UserPlus className="w-3.5 h-3.5" />
            <span>Register</span>
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3.5">
          {mode === 'register' && (
            <div>
              <label htmlFor="auth-name" className="block text-xs font-medium text-zinc-300 mb-1">
                Full name <span className="text-zinc-500">(optional)</span>
              </label>
              <input
                id="auth-name"
                type="text"
                autoComplete="name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Jane Doe"
                className="w-full rounded-xl border border-white/[0.12] bg-black/35 px-3.5 py-2.5 text-sm text-white placeholder:text-zinc-500 focus:border-teal-400/60 focus:outline-none"
              />
            </div>
          )}

          <div>
            <label htmlFor="auth-email" className="block text-xs font-medium text-zinc-300 mb-1">
              Email address
            </label>
            <input
              id="auth-email"
              type="email"
              autoComplete="email"
              required
              autoFocus
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@company.com"
              className="w-full rounded-xl border border-white/[0.12] bg-black/35 px-3.5 py-2.5 text-sm text-white placeholder:text-zinc-500 focus:border-teal-400/60 focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="auth-password" className="block text-xs font-medium text-zinc-300 mb-1">
              Password
            </label>
            <div className="relative">
              <input
                id="auth-password"
                type={showPassword ? 'text' : 'password'}
                autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
                required
                minLength={mode === 'register' ? 6 : undefined}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={mode === 'register' ? 'At least 6 characters' : 'Enter your password'}
                className="w-full rounded-xl border border-white/[0.12] bg-black/35 pl-3.5 pr-10 py-2.5 text-sm text-white placeholder:text-zinc-500 focus:border-teal-400/60 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                className="absolute inset-y-0 right-0 px-3 flex items-center text-zinc-400 hover:text-zinc-200"
                aria-label={showPassword ? 'Hide password' : 'Show password'}
              >
                {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          {mode === 'register' && (
            <div>
              <label htmlFor="auth-confirm-password" className="block text-xs font-medium text-zinc-300 mb-1">
                Confirm password
              </label>
              <input
                id="auth-confirm-password"
                type={showPassword ? 'text' : 'password'}
                autoComplete="new-password"
                required
                minLength={6}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Re-enter your password"
                className="w-full rounded-xl border border-white/[0.12] bg-black/35 px-3.5 py-2.5 text-sm text-white placeholder:text-zinc-500 focus:border-teal-400/60 focus:outline-none"
              />
            </div>
          )}

          {error && (
            <div className="rounded-xl border border-red-500/35 bg-red-950/50 px-3.5 py-2 text-xs text-red-200">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-600 px-4 py-2.5 text-sm font-semibold text-white hover:from-teal-500 hover:to-emerald-500 disabled:opacity-50 transition-colors min-h-[42px]"
          >
            {mode === 'login' ? <LogIn className="w-4 h-4" /> : <UserPlus className="w-4 h-4" />}
            <span>
              {submitting
                ? mode === 'login'
                  ? 'Signing in…'
                  : 'Creating account…'
                : mode === 'login'
                ? 'Sign in'
                : 'Create account'}
            </span>
          </button>
        </form>

        <p className="mt-4 text-center text-[11px] text-zinc-500">
          Chat access stays open to guests. Authentication is only required to input data into the Knowledge Base or add raw files.
        </p>
      </div>
    </div>
  );
};
