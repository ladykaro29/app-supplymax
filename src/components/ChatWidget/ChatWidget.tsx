'use client';

import React, { useState, useEffect, useRef } from 'react';
import Link from 'next/link';
import { useAppContext } from '@/context/AppContext';
import { animate } from 'animejs';
import styles from './ChatWidget.module.css';

interface ChatMessage {
  text: string;
  sender: 'bot' | 'user';
}

const QUICK_PROMPTS = [
  '💪 Recomiéndame un suplemento',
  '🚚 ¿Cómo funcionan los envíos?',
  '💰 Ver precios en Bolívares BCV',
];

function renderInlineFormatting(line: string, keyPrefix: string) {
  // Safely render **bold** and relative product links like /producto/foo without dangerouslySetInnerHTML
  const tokenRegex = /(\*\*[^*]+\*\*|\/(?:producto|catalog|suplementos|ropa)\/[a-zA-Z0-9_-]+)/g;
  const parts = line.split(tokenRegex);

  return parts.map((part, idx) => {
    const key = `${keyPrefix}-${idx}`;
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return <strong key={key}>{part.slice(2, -2)}</strong>;
    }
    if (/^\/(?:producto|catalog|suplementos|ropa)\/[a-zA-Z0-9_-]+$/.test(part)) {
      return (
        <Link key={key} href={part} className={styles.chatLink}>
          {part}
        </Link>
      );
    }
    return <React.Fragment key={key}>{part}</React.Fragment>;
  });
}

function renderFormattedMessage(text: string) {
  const lines = text.split('\n');
  return lines.map((line, i) => (
    <React.Fragment key={i}>
      {renderInlineFormatting(line, `l-${i}`)}
      {i < lines.length - 1 && <br />}
    </React.Fragment>
  ));
}

export default function ChatWidget() {
  const { isChatOpen, setChatOpen } = useAppContext();
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      text: '¡Hola! Soy el **Asesor IA de SupplyMax**. Puedo recomendarte suplementos, darte precios en **USD y Bolívares (tasa BCV en vivo)** y resolver dudas de envíos. ¿En qué te ayudo hoy?',
      sender: 'bot',
    },
  ]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const messagesContainerRef = useRef<HTMLDivElement>(null);

  // Animate newest message with Anime.js and keep scroll pinned to bottom
  useEffect(() => {
    if (messagesContainerRef.current) {
      const msgElements = messagesContainerRef.current.querySelectorAll(`.${styles.msg}`);
      if (msgElements.length > 0) {
        const lastMsg = msgElements[msgElements.length - 1];
        animate(lastMsg, {
          opacity: [0, 1],
          translateY: [20, 0],
          scale: [0.92, 1],
          duration: 380,
          ease: 'outElastic(1, 0.8)',
        });
      }
    }
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, loading]);

  const sendMessage = async (rawText: string) => {
    const trimmed = rawText.trim();
    if (!trimmed || loading) return;

    const updatedHistory: ChatMessage[] = [...messages, { text: trimmed, sender: 'user' }];
    setMessages(updatedHistory);
    setInput('');
    setLoading(true);

    try {
      const res = await fetch('/api/ai/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: updatedHistory }),
      });

      const data = await res.json().catch(() => null);
      const replyText =
        typeof data?.reply === 'string' && data.reply.trim()
          ? data.reply.trim()
          : data?.error ||
            'Lo siento, no pude obtener respuesta en este momento. Intenta de nuevo en unos segundos.';

      setMessages((prev) => [...prev, { text: replyText, sender: 'bot' }]);
    } catch {
      setMessages((prev) => [
        ...prev,
        {
          text: 'Hubo un problema de conexión con el Asesor IA. Verifica tu internet e intenta nuevamente.',
          sender: 'bot',
        },
      ]);
    } finally {
      setLoading(false);
    }
  };

  const handleSend = (e: React.FormEvent) => {
    e.preventDefault();
    sendMessage(input);
  };

  return (
    <div className={`${styles.wrapper} ${isChatOpen ? styles.active : ''}`}>
      {!isChatOpen ? (
        <button className={styles.trigger} onClick={() => setChatOpen(true)} type="button">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path>
          </svg>
          <span className={styles.triggerLabel}>ASESOR IA</span>
        </button>
      ) : (
        <div className={`${styles.chatCard} glass neon-glow`}>
          <div className={styles.header}>
            <div>
              <h3>Soporte &amp; Asesor IA</h3>
              <span className={styles.headerSub}>Asesor IA • Catálogo &amp; BCV en vivo</span>
            </div>
            <button
              className={styles.closeBtn}
              onClick={() => setChatOpen(false)}
              type="button"
              aria-label="Cerrar chat"
            >
              ×
            </button>
          </div>

          <div className={styles.messages} ref={messagesContainerRef}>
            {messages.map((m, i) => (
              <div key={i} className={`${styles.msg} ${styles[m.sender]}`}>
                {m.sender === 'bot' ? renderFormattedMessage(m.text) : m.text}
              </div>
            ))}

            {messages.length === 1 && !loading && (
              <div className={styles.quickPrompts}>
                {QUICK_PROMPTS.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    className={styles.quickChip}
                    onClick={() => sendMessage(prompt)}
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            )}

            {loading && (
              <div className={`${styles.msg} ${styles.bot} ${styles.typingMsg}`}>
                <span className={styles.typingDots}>
                  <span></span>
                  <span></span>
                  <span></span>
                </span>
                <span>Pensando...</span>
              </div>
            )}

            <div ref={messagesEndRef} />
          </div>

          <form className={styles.inputArea} onSubmit={handleSend}>
            <input
              type="text"
              placeholder="Pregunta sobre suplementos, precios o envíos..."
              value={input}
              onChange={(e) => setInput(e.target.value)}
              disabled={loading}
            />
            <button type="submit" disabled={loading || !input.trim()} aria-label="Enviar mensaje">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <line x1="22" y1="2" x2="11" y2="13"></line>
                <polygon points="22 2 15 22 11 13 2 9 22 2"></polygon>
              </svg>
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
