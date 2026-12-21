'use client';

import React, { useState, useEffect, Suspense } from 'react';
import Header from '@/components/Header/Header';
import { useAppContext } from '@/context/AppContext';
import { getDefaultRedirectForRole } from '@/lib/rbac';
import { useRouter, useSearchParams } from 'next/navigation';
import styles from './Login.module.css';
import Image from 'next/image';
import Link from 'next/link';

function LoginContent() {
  const { login } = useAppContext();
  const router = useRouter();
  const searchParams = useSearchParams();
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [loading, setLoading] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  // Password reset state
  const [mode, setMode] = useState<'login' | 'reset-request' | 'reset-confirm'>('login');
  const [resetEmail, setResetEmail] = useState('');
  const [resetToken, setResetToken] = useState('');
  const [newPassword, setNewPassword] = useState('');

  useEffect(() => {
    const tokenParam = searchParams.get('resetToken');
    if (tokenParam) {
      setResetToken(tokenParam);
      setMode('reset-confirm');
    }
  }, [searchParams]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccess('');
    setLoading(true);

    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });

      const data = await res.json();

      if (!res.ok) {
        throw new Error(data.error || 'Error al iniciar sesión');
      }

      login(data);

      const nextParam = searchParams.get('next');
      const safeNext =
        nextParam && nextParam.startsWith('/') && !nextParam.startsWith('//')
          ? nextParam
          : null;

      router.push(safeNext || getDefaultRedirectForRole(data.role_id));
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleResetRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccess('');
    setLoading(true);
    try {
      const res = await fetch('/api/auth/password-reset/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: resetEmail }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'No se pudo solicitar el restablecimiento.');
      setSuccess(data.message);
      setMode('reset-confirm');
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleResetConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccess('');
    setLoading(true);
    try {
      const res = await fetch('/api/auth/password-reset/confirm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: resetToken, newPassword }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'No se pudo cambiar la contraseña.');
      setSuccess(data.message);
      setResetToken('');
      setNewPassword('');
      setMode('login');
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className={styles.container}>
      <Header />

      <div className={styles.loginCardOuter}>
        <div className={styles.loginCard}>
          <div className={styles.logoGlow}>
            <Image src="/logo.jpg" alt="Logo" width={60} height={60} />
          </div>
          {error && <div className={styles.errorAlert}>{error}</div>}
          {success && (
            <div
              className={styles.errorAlert}
              style={{
                background: 'rgba(34, 197, 94, 0.12)',
                borderColor: 'rgba(34, 197, 94, 0.35)',
                color: '#86efac',
              }}
            >
              {success}
            </div>
          )}

          {mode === 'login' && (
            <form className={styles.form} onSubmit={handleSubmit}>
              <div className={styles.inputGroup}>
                <label>Usuario o Email</label>
                <input
                  type="text"
                  placeholder="Ingresa tu correo electrónico o usuario"
                  className={styles.input}
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                />
              </div>

              <div className={styles.inputGroup}>
                <label>Contraseña</label>
                <div className={styles.passwordWrapper}>
                  <input
                    type={showPassword ? 'text' : 'password'}
                    placeholder="Ingresa tu contraseña"
                    className={styles.input}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    required
                  />
                  <button
                    type="button"
                    className={styles.eyeBtn}
                    onClick={() => setShowPassword(!showPassword)}
                  >
                    {showPassword ? '👁️' : '👁️‍🗨️'}
                  </button>
                </div>
              </div>

              <button
                type="button"
                className={styles.forgot}
                style={{ background: 'none', border: 'none', cursor: 'pointer', textAlign: 'right', padding: 0 }}
                onClick={() => {
                  setError('');
                  setSuccess('');
                  setResetEmail(email);
                  setMode('reset-request');
                }}
              >
                ¿Olvidaste tu contraseña?
              </button>

              <button className={styles.submitBtn} type="submit" disabled={loading}>
                {loading ? 'CARGANDO...' : 'INICIAR SESIÓN'}
              </button>
            </form>
          )}

          {mode === 'reset-request' && (
            <form className={styles.form} onSubmit={handleResetRequest}>
              <div className={styles.inputGroup}>
                <label>Correo de tu cuenta</label>
                <input
                  type="email"
                  placeholder="tu@correo.com"
                  className={styles.input}
                  value={resetEmail}
                  onChange={(e) => setResetEmail(e.target.value)}
                  required
                />
              </div>
              <button className={styles.submitBtn} type="submit" disabled={loading}>
                {loading ? 'ENVIANDO...' : 'SOLICITAR CÓDIGO'}
              </button>
              <button
                type="button"
                className={styles.forgot}
                style={{ background: 'none', border: 'none', cursor: 'pointer', marginTop: '8px' }}
                onClick={() => setMode('login')}
              >
                ← Volver a iniciar sesión
              </button>
            </form>
          )}

          {mode === 'reset-confirm' && (
            <form className={styles.form} onSubmit={handleResetConfirm}>
              <div className={styles.inputGroup}>
                <label>Código o Token recibido</label>
                <input
                  type="text"
                  placeholder="Pega el código recibido por correo"
                  className={styles.input}
                  value={resetToken}
                  onChange={(e) => setResetToken(e.target.value)}
                  required
                />
              </div>
              <div className={styles.inputGroup}>
                <label>Nueva Contraseña (mín. 8 caracteres, letras y números)</label>
                <input
                  type="password"
                  placeholder="Nueva contraseña segura"
                  className={styles.input}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  minLength={8}
                  required
                />
              </div>
              <button className={styles.submitBtn} type="submit" disabled={loading}>
                {loading ? 'ACTUALIZANDO...' : 'ACTUALIZAR CONTRASEÑA'}
              </button>
              <button
                type="button"
                className={styles.forgot}
                style={{ background: 'none', border: 'none', cursor: 'pointer', marginTop: '8px' }}
                onClick={() => setMode('login')}
              >
                ← Volver a iniciar sesión
              </button>
            </form>
          )}

          <div className={styles.roleSection}>
            <h4>¿Quieres ser parte del equipo?</h4>
            <div className={styles.roleButtons}>
              <Link href="/join-team" className={styles.roleBtn}>
                🏆 Ser Coach Supply
              </Link>
              <Link href="/join-team" className={styles.roleBtn}>
                💰 Ser Afiliado Supply
              </Link>
            </div>
          </div>

          <div className={styles.register}>
            ¿No tienes cuenta?{' '}
            <Link href="/register">
              <span>Crear Cuenta</span>
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense fallback={<div className={styles.container} />}>
      <LoginContent />
    </Suspense>
  );
}
