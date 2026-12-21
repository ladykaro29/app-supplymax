'use client';

import React, { useState } from 'react';
import styles from './AdminAiAssistant.module.css';

type AnalysisMode = 'executive_summary' | 'stock_alerts' | 'promo_ideas' | 'credit_audit' | 'custom';

const PRESETS: Array<{ mode: Exclude<AnalysisMode, 'custom'>; label: string }> = [
  { mode: 'executive_summary', label: '📊 Resumen Ejecutivo' },
  { mode: 'stock_alerts', label: '🚨 Stock Crítico' },
  { mode: 'promo_ideas', label: '🔥 Ideas de Promos' },
  { mode: 'credit_audit', label: '💳 Créditos y Flujo' },
];

function renderBold(text: string, prefix: string) {
  const parts = text.split(/(\*\*[^*]+\*\*)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return <strong key={`${prefix}-${idx}`}>{part.slice(2, -2)}</strong>;
    }
    return <React.Fragment key={`${prefix}-${idx}`}>{part}</React.Fragment>;
  });
}

function renderAnalysis(text: string) {
  const lines = text.split('\n');
  return lines.map((rawLine, idx) => {
    const line = rawLine.trim();
    if (!line) {
      return <div key={idx} className={styles.spacer} />;
    }
    if (/^[-*•]\s+/.test(line)) {
      return (
        <div key={idx} className={styles.bulletLine}>
          <span className={styles.bulletDot}>•</span>
          <span>{renderBold(line.replace(/^[-*•]\s+/, ''), `b-${idx}`)}</span>
        </div>
      );
    }
    return (
      <p key={idx} className={styles.analysisParagraph}>
        {renderBold(line, `p-${idx}`)}
      </p>
    );
  });
}

export default function AdminAiAssistant() {
  const [question, setQuestion] = useState('');
  const [loading, setLoading] = useState(false);
  const [activeMode, setActiveMode] = useState<AnalysisMode | null>(null);
  const [analysis, setAnalysis] = useState<string>('');
  const [modelUsed, setModelUsed] = useState<string>('');
  const [notConfigured, setNotConfigured] = useState(false);
  const [error, setError] = useState<string>('');

  const runAnalysis = async (mode: AnalysisMode, customQuestion?: string) => {
    if (loading) return;
    if (mode === 'custom' && !customQuestion?.trim()) return;

    setLoading(true);
    setActiveMode(mode);
    setError('');
    setNotConfigured(false);

    try {
      const res = await fetch('/api/ai/admin-analyst', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode,
          question: customQuestion?.trim() || undefined,
        }),
      });

      const data = await res.json().catch(() => null);

      if (!res.ok) {
        throw new Error(data?.error || 'No se pudo completar el análisis IA.');
      }

      if (data?.configured === false) {
        setNotConfigured(true);
      }

      setAnalysis(data?.analysis || '');
      setModelUsed(data?.model || '');
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Error de conexión con el analista IA.';
      setError(msg);
      setAnalysis('');
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    runAnalysis('custom', question);
  };

  return (
    <section className={styles.card}>
      <div className={styles.header}>
        <div className={styles.titleBlock}>
          <span className={styles.badge}>✨ GEMINI IA • DATOS EN VIVO</span>
          <h3>Asistente Financiero &amp; Comercial</h3>
          <p>Audita ventas, inventario crítico, créditos a proveedores y oportunidades de venta con datos reales.</p>
        </div>
        {modelUsed && !notConfigured && (
          <span className={styles.modelPill}>{modelUsed}</span>
        )}
      </div>

      <div className={styles.presetsRow}>
        {PRESETS.map((p) => (
          <button
            key={p.mode}
            type="button"
            className={`${styles.presetBtn} ${activeMode === p.mode ? styles.presetBtnActive : ''}`}
            onClick={() => runAnalysis(p.mode)}
            disabled={loading}
          >
            {p.label}
          </button>
        ))}
      </div>

      <form className={styles.queryForm} onSubmit={handleSubmit}>
        <input
          type="text"
          className={styles.queryInput}
          placeholder="Ej: ¿Qué combo me conviene lanzar esta semana para mover el stock lento?"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          disabled={loading}
        />
        <button
          type="submit"
          className={styles.analyzeBtn}
          disabled={loading || !question.trim()}
        >
          {loading ? 'Analizando...' : 'Analizar'}
        </button>
      </form>

      {error && (
        <div className={styles.errorBox}>
          ⚠️ {error}
        </div>
      )}

      {loading && (
        <div className={styles.loadingBox}>
          <span className={styles.spinner} />
          <span>Procesando inventario, órdenes y tasa BCV con Gemini IA...</span>
        </div>
      )}

      {!loading && analysis && (
        <div className={`${styles.resultBox} ${notConfigured ? styles.warningBox : ''}`}>
          {renderAnalysis(analysis)}
        </div>
      )}
    </section>
  );
}
