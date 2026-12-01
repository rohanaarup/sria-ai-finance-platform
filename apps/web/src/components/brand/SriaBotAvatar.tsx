import React from 'react';
import {
  deriveBotMood,
  getBotMoodLabel,
  type SriaBotMood,
} from '../agent/workspace-format';

export { deriveBotMood, getBotMoodLabel, type SriaBotMood };

export interface SriaBotAvatarProps {
  mood?: SriaBotMood;
  size?: 'sm' | 'md' | 'hero';
  showBadge?: boolean;
}

const SIZE_PX: Record<NonNullable<SriaBotAvatarProps['size']>, number> = {
  sm: 30,
  md: 42,
  hero: 76,
};

/**
 * Animated Agentic AI Bot identity for AGENT SRIA.
 * Expresses live orchestration states (idle, thinking, acting, awaiting, verified, error)
 * with smooth SVG/CSS orbit rings, expressive sunflower eyes, and reduced-motion support.
 */
export const SriaBotAvatar: React.FC<SriaBotAvatarProps> = ({
  mood = 'idle',
  size = 'md',
  showBadge = false,
}) => {
  const px = SIZE_PX[size];

  const statusColor =
    mood === 'verified'
      ? 'var(--positive)'
      : mood === 'awaiting'
        ? 'var(--warning)'
        : mood === 'error'
          ? 'var(--negative)'
          : 'var(--sunflower)';

  return (
    <span
      className={`sria-bot sria-bot--${size} sria-bot--${mood}`}
      data-testid="sria-bot-avatar"
      data-mood={mood}
      aria-hidden="true"
      style={{
        width: px,
        height: px,
      }}
    >
      <span className="sria-bot__halo" />
      <span className="sria-bot__orbit" />
      <svg
        viewBox="0 0 64 64"
        width={px}
        height={px}
        className="sria-bot__svg"
        focusable="false"
      >
        <defs>
          <linearGradient id="sriaBotBody" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#2B2117" />
            <stop offset="100%" stopColor="#140F0A" />
          </linearGradient>
          <linearGradient id="sriaBotGlow" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#FFD23F" />
            <stop offset="100%" stopColor="#E06D06" />
          </linearGradient>
        </defs>

        {/* Antenna stem + beacon spark */}
        <line x1="32" y1="6" x2="32" y2="14" stroke="#F5B700" strokeWidth="2.4" strokeLinecap="round" />
        <circle
          cx="32"
          cy="6"
          r="3.2"
          fill={mood === 'verified' ? '#34D399' : mood === 'error' ? '#F87171' : '#F5B700'}
          className="sria-bot__beacon"
        />

        {/* Side ear nodes */}
        <rect x="7" y="27" width="5" height="12" rx="2.5" fill="url(#sriaBotGlow)" opacity="0.9" />
        <rect x="52" y="27" width="5" height="12" rx="2.5" fill="url(#sriaBotGlow)" opacity="0.9" />

        {/* Bot head chassis */}
        <rect
          x="12"
          y="14"
          width="40"
          height="36"
          rx="14"
          fill="url(#sriaBotBody)"
          stroke="url(#sriaBotGlow)"
          strokeWidth="2.2"
        />

        {/* Dark glass visor */}
        <rect x="17" y="22" width="30" height="19" rx="8" fill="#0B0805" stroke="rgba(245,183,0,0.28)" strokeWidth="1" />

        {/* Expressive Eyes + Mouth/Waveform */}
        {mood === 'verified' ? (
          <>
            <path d="M22 30 Q25.5 26 29 30" stroke="#F5B700" strokeWidth="2.6" strokeLinecap="round" fill="none" />
            <path d="M35 30 Q38.5 26 42 30" stroke="#F5B700" strokeWidth="2.6" strokeLinecap="round" fill="none" />
            <path d="M26 35 Q32 39 38 35" stroke="#34D399" strokeWidth="2.1" strokeLinecap="round" fill="none" />
          </>
        ) : mood === 'awaiting' ? (
          <>
            <circle cx="25.5" cy="30" r="2.7" fill="#F5B700" />
            <circle cx="38.5" cy="30" r="2.7" fill="#F5B700" />
            <rect x="29" y="35.5" width="6" height="2" rx="1" fill="#FBBF24" />
          </>
        ) : mood === 'error' ? (
          <>
            <line x1="23" y1="28" x2="28" y2="33" stroke="#F87171" strokeWidth="2.2" strokeLinecap="round" />
            <line x1="28" y1="28" x2="23" y2="33" stroke="#F87171" strokeWidth="2.2" strokeLinecap="round" />
            <line x1="36" y1="28" x2="41" y2="33" stroke="#F87171" strokeWidth="2.2" strokeLinecap="round" />
            <line x1="41" y1="28" x2="36" y2="33" stroke="#F87171" strokeWidth="2.2" strokeLinecap="round" />
          </>
        ) : (
          <>
            <rect x="22" y="27" width="6" height="6.5" rx="3" fill="#F5B700" className="sria-bot__eye" />
            <rect x="36" y="27" width="6" height="6.5" rx="3" fill="#F5B700" className="sria-bot__eye" />
            <rect
              x="26"
              y="36"
              width="12"
              height="2"
              rx="1"
              fill={mood === 'acting' || mood === 'thinking' ? '#38BDF8' : 'rgba(245,183,0,0.65)'}
              className="sria-bot__mouth"
            />
          </>
        )}

        {/* Tiny chest collar */}
        <path
          d="M21 53 C24 50.5 40 50.5 43 53"
          stroke="url(#sriaBotGlow)"
          strokeWidth="2.4"
          strokeLinecap="round"
          fill="none"
          opacity="0.85"
        />
      </svg>

      {showBadge && (
        <span
          className="sria-bot__status-dot"
          style={{ background: statusColor }}
        />
      )}
    </span>
  );
};
