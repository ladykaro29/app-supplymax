'use client';

import React, { useState, useEffect } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useAppContext } from '@/context/AppContext';
import { canAccessAdminPath, hasPermission } from '@/lib/rbac';
import AdminSidebar from '@/components/AdminSidebar/AdminSidebar';
import AdminHeader from '@/components/AdminHeader/AdminHeader';
import styles from './AdminLayoutWrapper.module.css';

export default function AdminLayoutWrapper({
  children,
}: {
  children: React.ReactNode;
}) {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const { user, authLoading } = useAppContext();
  const router = useRouter();
  const pathname = usePathname();

  useEffect(() => {
    if (!authLoading && !user) {
      router.replace(`/login?next=${encodeURIComponent(pathname || '/admin')}`);
    }
  }, [user, authLoading, router, pathname]);

  if (authLoading) {
    return (
      <div
        style={{
          minHeight: '100vh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: '#08090d',
          color: '#e5e7eb',
        }}
      >
        Verificando sesión...
      </div>
    );
  }

  if (!user) {
    return null;
  }

  const isStaff = hasPermission(user.role_id, 'admin:access');
  const allowedPath = canAccessAdminPath(user.role_id, pathname || '/admin');

  if (!isStaff || !allowedPath) {
    return (
      <div
        style={{
          minHeight: '100vh',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          gap: '12px',
          background: '#08090d',
          color: '#f3f4f6',
          padding: '24px',
          textAlign: 'center',
        }}
      >
        <div style={{ fontSize: '2.5rem' }}>🔒</div>
        <h1 style={{ margin: 0 }}>Acceso Restringido</h1>
        <p style={{ color: '#9ca3af', maxWidth: '420px', margin: 0 }}>
          Tu rol ({user.role_id}) no cuenta con permisos para acceder a este módulo administrativo.
        </p>
        <Link
          href={isStaff ? '/admin' : '/'}
          style={{
            marginTop: '8px',
            padding: '10px 20px',
            borderRadius: '10px',
            background: '#00d1ff',
            color: '#05070c',
            fontWeight: 700,
            textDecoration: 'none',
          }}
        >
          {isStaff ? 'Volver al Panel' : 'Volver a la Tienda'}
        </Link>
      </div>
    );
  }

  return (
    <div className={styles.layoutContainer}>
      <AdminSidebar
        isOpen={sidebarOpen}
        onClose={() => setSidebarOpen(false)}
      />

      <div className={styles.mainContent}>
        <AdminHeader
          onToggleSidebar={() => setSidebarOpen((prev) => !prev)}
        />
        <main className={styles.pageBody}>
          {children}
        </main>
      </div>
    </div>
  );
}
