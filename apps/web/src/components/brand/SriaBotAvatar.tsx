import React, { useId } from 'react';
import {
  deriveBotMood,
  getBotMoodLabel,
  type SriaBotMood,
} from '../agent/workspace-format';

export { deriveBotMood, getBotMoodLabel, type SriaBotMood };

export interface SriaBotAvatarProps {
  mood?: SriaBotMood;
  size?: 'sm' | 'md' | 'hero' | 'stage';
  showBadge?: boolean;
  speaking?: boolean;
}

const SIZE_PX: Record<NonNullable<SriaBotAvatarProps['size']>, number> = {
  sm: 32,
  md: 46,
  hero: 84,
  stage: 112,
};

const EQ_BAR_HEIGHTS = [4.2, 7.6, 10.4, 6.2, 10.8, 8.0, 4.6];

/**
 * Engineered Holographic AGENT SRIA AI Companion Avatar.
 * Features scoped multi-stop metallic/smoked-glass gradients, counter-rotating
 * gyroscopic HUD telemetry rings, sonar beacon waves, blinking optical irises,
 * and a live multi-bar speech waveform equalizer inside the curved visor.
 */
export const SriaBotAvatar: React.FC<SriaBotAvatarProps> = ({
  mood = 'idle',
  size = 'md',
  showBadge = false,
  speaking,
}) => {
  const uid = useId().replace(/:/g, '');
  const px = SIZE_PX[size];
  const isActiveVoice = speaking ?? (mood === 'thinking' || mood === 'acting');
  const isLargeStage = size === 'hero' || size === 'stage';

  const statusColor =
    mood === 'verified'
      ? 'var(--positive)'
      : mood === 'awaiting'
        ? 'var(--warning)'
        : mood === 'error'
          ? 'var(--negative)'
          : 'var(--sunflower)';

  const ringAccent =
    mood === 'verified'
      ? '#34D399'
      : mood === 'error'
        ? '#F87171'
        : mood === 'awaiting'
          ? '#FBBF24'
          : '#38BDF8';

  const primaryGold = '#F5B700';

  const bodyGradId = `sriaBody-${uid}`;
  const goldGradId = `sriaGold-${uid}`;
  const visorGradId = `sriaVisor-${uid}`;
  const glassSheenId = `sriaSheen-${uid}`;
  const irisGradId = `sriaIris-${uid}`;

  return (
    <span
      className={[
        'sria-bot',
        `sria-bot--${size}`,
        `sria-bot--${mood}`,
        isActiveVoice ? 'sria-bot--speaking' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      data-testid="sria-bot-avatar"
      data-mood={mood}
      data-speaking={isActiveVoice ? 'true' : 'false'}
      aria-hidden="true"
      style={{
        width: px,
        height: px,
      }}
    >
      <span className="sria-bot__halo" />
      <span className="sria-bot__orbit" />

      <svg
        viewBox="-14 -14 92 92"
        width={px}
        height={px}
        className="sria-bot__svg"
        focusable="false"
      >
        <defs>
          <linearGradient id={bodyGradId} x1="15%" y1="0%" x2="85%" y2="100%">
            <stop offset="0%" stopColor="#35281C" />
            <stop offset="52%" stopColor="#1B140E" />
            <stop offset="100%" stopColor="#0C0906" />
          </linearGradient>

          <linearGradient id={goldGradId} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#FFE169" />
            <stop offset="50%" stopColor="#F5B700" />
            <stop offset="100%" stopColor="#D95F02" />
          </linearGradient>

          <radialGradient id={visorGradId} cx="50%" cy="38%" r="65%">
            <stop offset="0%" stopColor="#18130D" />
            <stop offset="70%" stopColor="#090705" />
            <stop offset="100%" stopColor="#040302" />
          </radialGradient>

          <linearGradient id={glassSheenId} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="rgba(255, 255, 255, 0.24)" />
            <stop offset="38%" stopColor="rgba(255, 210, 63, 0.06)" />
            <stop offset="100%" stopColor="rgba(255, 255, 255, 0)" />
          </linearGradient>

          <radialGradient id={irisGradId} cx="42%" cy="35%" r="65%">
            <stop offset="0%" stopColor="#FFF6C3" />
            <stop offset="55%" stopColor="#F5B700" />
            <stop offset="100%" stopColor="#C96A04" />
          </radialGradient>
        </defs>

        {/* Outer Calibrated Gyroscopic HUD Ring */}
        <g className="sria-bot__gyro-outer">
          <circle
            cx="32"
            cy="32"
            r="41"
            fill="none"
            stroke="rgba(245, 183, 0, 0.28)"
            strokeWidth="0.9"
            strokeDasharray="1.1 4.2"
          />
          <path
            d="M 5 11 A 39 39 0 0 1 56 8"
            fill="none"
            stroke={primaryGold}
            strokeWidth="1.5"
            strokeLinecap="round"
            opacity="0.88"
          />
          <path
            d="M 58 52 A 39 39 0 0 1 9 54"
            fill="none"
            stroke={ringAccent}
            strokeWidth="1.35"
            strokeLinecap="round"
            opacity="0.8"
          />
        </g>

        {/* Counter-Rotating Inner Scanner Arc */}
        {isLargeStage && (
          <g className="sria-bot__gyro-inner">
            <path
              d="M 62 21 A 33 33 0 0 1 54 55"
              fill="none"
              stroke="rgba(56, 189, 248, 0.55)"
              strokeWidth="1.2"
              strokeLinecap="round"
            />
            <path
              d="M 2 43 A 33 33 0 0 1 11 9"
              fill="none"
              stroke="rgba(245, 183, 0, 0.52)"
              strokeWidth="1.2"
              strokeLinecap="round"
            />
          </g>
        )}

        {/* Orbital Telemetry Particle Sparks on Hero & Stage Sizes */}
        {isLargeStage && (
          <g className="sria-bot__particles">
            <circle cx="-4" cy="18" r="1.4" fill="#FFD23F" className="sria-bot__mote sria-bot__mote--a" />
            <circle cx="69" cy="14" r="1.2" fill={ringAccent} className="sria-bot__mote sria-bot__mote--b" />
            <circle cx="67" cy="52" r="1.5" fill="#FFD23F" className="sria-bot__mote sria-bot__mote--c" />
            <circle cx="-2" cy="50" r="1.1" fill={ringAccent} className="sria-bot__mote sria-bot__mote--b" />
          </g>
        )}

        {/* Antenna Sonar Waves + Glowing Beacon */}
        {isActiveVoice && (
          <>
            <circle
              cx="32"
              cy="4.5"
              r="5.5"
              fill="none"
              stroke={ringAccent}
              strokeWidth="1.1"
              className="sria-bot__sonar"
            />
            <circle
              cx="32"
              cy="4.5"
              r="9"
              fill="none"
              stroke={primaryGold}
              strokeWidth="0.9"
              className="sria-bot__sonar sria-bot__sonar--delay"
            />
          </>
        )}
        <line x1="32" y1="6.5" x2="32" y2="14" stroke={primaryGold} strokeWidth="2.3" strokeLinecap="round" />
        <circle
          cx="32"
          cy="4.8"
          r="3.3"
          fill={mood === 'verified' ? '#34D399' : mood === 'error' ? '#F87171' : '#FFE169'}
          stroke="#B45309"
          strokeWidth="0.7"
          className="sria-bot__beacon"
        />

        {/* Acoustic Side Ear Nodes with Micro LED Slits */}
        <rect x="6.5" y="25.5" width="5.5" height="14" rx="2.75" fill={`url(#${goldGradId})`} />
        <rect x="8.3" y="29.5" width="1.6" height="6" rx="0.8" fill="#0B0805" opacity="0.75" />
        <rect x="52" y="25.5" width="5.5" height="14" rx="2.75" fill={`url(#${goldGradId})`} />
        <rect x="54.1" y="29.5" width="1.6" height="6" rx="0.8" fill="#0B0805" opacity="0.75" />

        {/* Brushed Metallic Head Chassis */}
        <rect
          x="11.5"
          y="13.5"
          width="41"
          height="37"
          rx="14.5"
          fill={`url(#${bodyGradId})`}
          stroke={`url(#${goldGradId})`}
          strokeWidth="2.1"
        />
        <rect
          x="13.2"
          y="15.2"
          width="37.6"
          height="33.6"
          rx="12.8"
          fill="none"
          stroke="rgba(255, 255, 255, 0.1)"
          strokeWidth="0.7"
        />

        {/* Smoked-Glass Visor */}
        <rect
          x="16.5"
          y="20.5"
          width="31"
          height="22"
          rx="9"
          fill={`url(#${visorGradId})`}
          stroke="rgba(245, 183, 0, 0.42)"
          strokeWidth="1.05"
        />
        {/* Specular Curved Glass Reflection */}
        <path
          d="M 18 27 C 18 22.5 21 21 26 21 L 41 21 C 36 25 27 28.5 18 30 Z"
          fill={`url(#${glassSheenId})`}
        />

        {/* Micro Visor Corner Calibration Ticks */}
        <path d="M 19 24.5 L 19 23 L 21 23" stroke="rgba(56,189,248,0.45)" strokeWidth="0.75" fill="none" />
        <path d="M 45 24.5 L 45 23 L 43 23" stroke="rgba(56,189,248,0.45)" strokeWidth="0.75" fill="none" />

        {/* Expressive Optics + Live Multi-Bar Voice Waveform */}
        {mood === 'verified' ? (
          <>
            <path d="M 21.5 29.5 Q 25 25 28.5 29.5" stroke="#FFE169" strokeWidth="2.5" strokeLinecap="round" fill="none" />
            <path d="M 35.5 29.5 Q 39 25 42.5 29.5" stroke="#FFE169" strokeWidth="2.5" strokeLinecap="round" fill="none" />
            <path d="M 25.5 35.8 Q 32 40.5 38.5 35.8" stroke="#34D399" strokeWidth="2.2" strokeLinecap="round" fill="none" />
          </>
        ) : mood === 'error' ? (
          <>
            <line x1="22.5" y1="26.5" x2="27.5" y2="31.5" stroke="#F87171" strokeWidth="2.2" strokeLinecap="round" />
            <line x1="27.5" y1="26.5" x2="22.5" y2="31.5" stroke="#F87171" strokeWidth="2.2" strokeLinecap="round" />
            <line x1="36.5" y1="26.5" x2="41.5" y2="31.5" stroke="#F87171" strokeWidth="2.2" strokeLinecap="round" />
            <line x1="41.5" y1="26.5" x2="36.5" y2="31.5" stroke="#F87171" strokeWidth="2.2" strokeLinecap="round" />
            <rect x="26" y="36.5" width="12" height="1.8" rx="0.9" fill="#F87171" opacity="0.85" />
          </>
        ) : (
          <>
            <g className="sria-bot__eyes-group">
              <rect x="21.5" y="25.5" width="6.2" height="6.8" rx="3.1" fill={`url(#${irisGradId})`} className="sria-bot__eye" />
              <circle cx="23.4" cy="27.4" r="1.05" fill="#FFFBEB" opacity="0.92" />
              <rect x="36.3" y="25.5" width="6.2" height="6.8" rx="3.1" fill={`url(#${irisGradId})`} className="sria-bot__eye" />
              <circle cx="38.2" cy="27.4" r="1.05" fill="#FFFBEB" opacity="0.92" />
            </g>

            {/* 7-Bar Futuristic Voice & Telemetry Equalizer */}
            <g className="sria-bot__eq">
              {EQ_BAR_HEIGHTS.map((maxH, idx) => {
                const bx = 22.4 + idx * 2.9;
                const restH = mood === 'awaiting' ? 2.2 : isActiveVoice ? maxH : idx === 3 ? 2.8 : 1.7;
                const by = 37.2 - restH / 2;
                const barFill =
                  mood === 'awaiting'
                    ? '#FBBF24'
                    : idx % 2 === 0
                      ? '#38BDF8'
                      : '#FFD23F';
                return (
                  <rect
                    key={idx}
                    x={bx}
                    y={by}
                    width="1.9"
                    height={restH}
                    rx="0.95"
                    fill={barFill}
                    className={
                      isActiveVoice
                        ? `sria-bot__eq-bar sria-bot__eq-bar--active sria-bot__eq-bar--d${(idx % 4) + 1}`
                        : 'sria-bot__eq-bar'
                    }
                  />
                );
              })}
            </g>
          </>
        )}

        {/* Holographic Chest Reactor Collar */}
        <path
          d="M 20.5 54.5 C 24 51.5 40 51.5 43.5 54.5"
          stroke={`url(#${goldGradId})`}
          strokeWidth="2.3"
          strokeLinecap="round"
          fill="none"
          opacity="0.9"
        />
        <circle cx="32" cy="57.2" r="2.1" fill={ringAccent} opacity="0.92" className="sria-bot__core-node" />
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
