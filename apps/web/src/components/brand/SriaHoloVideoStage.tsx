import React, { useEffect, useRef, useState } from 'react';
import { Pause, Play, Volume2, VolumeX } from 'lucide-react';
import { SriaBotAvatar, type SriaBotMood } from './SriaBotAvatar';

export interface SriaHoloVideoStageProps {
  mood?: SriaBotMood;
  compact?: boolean;
  label?: string;
}

/**
 * 3D Holographic AGENT SRIA Motion Showcase.
 * Renders the approved futuristic 3D finance companion loop inside an Obsidian HUD frame
 * with accessible Voice Audio & Play/Pause controls, reduced-motion respect, and
 * clean fallback to the animated vector SriaBotAvatar if media fails to load.
 */
export const SriaHoloVideoStage: React.FC<SriaHoloVideoStageProps> = ({
  mood = 'idle',
  compact = false,
  label = 'AGENT SRIA 3D Core',
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [muted, setMuted] = useState(true);
  const [paused, setPaused] = useState(false);
  const [mediaFailed, setMediaFailed] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setPaused(true);
      videoRef.current?.pause();
    }
  }, []);

  const togglePlay = () => {
    const el = videoRef.current;
    if (!el) return;
    if (el.paused) {
      void el.play().catch(() => {});
      setPaused(false);
    } else {
      el.pause();
      setPaused(true);
    }
  };

  const toggleMute = () => {
    const el = videoRef.current;
    const nextMuted = !muted;
    if (el) {
      el.muted = nextMuted;
      if (!nextMuted && el.paused) {
        void el.play().catch(() => {});
        setPaused(false);
      }
    }
    setMuted(nextMuted);
  };

  if (mediaFailed) {
    return (
      <div className={`sria-holo-stage ${compact ? 'sria-holo-stage--compact' : ''}`}>
        <SriaBotAvatar mood={mood} size="stage" />
        <div className="sria-holo-stage__chip font-mono">
          <span>{label}</span>
        </div>
      </div>
    );
  }

  return (
    <div
      className={`sria-video-stage ${compact ? 'sria-video-stage--compact' : ''}`}
      data-testid="sria-holo-video-stage"
    >
      <span className="sria-holo-stage__reticle sria-holo-stage__reticle--tl" />
      <span className="sria-holo-stage__reticle sria-holo-stage__reticle--tr" />
      <span className="sria-holo-stage__reticle sria-holo-stage__reticle--bl" />
      <span className="sria-holo-stage__reticle sria-holo-stage__reticle--br" />

      <video
        ref={videoRef}
        src="/media/sria-bot-intro.mp4"
        className="sria-video-stage__media"
        autoPlay={!paused}
        loop
        muted={muted}
        playsInline
        preload="auto"
        aria-label="Animated 3D AGENT SRIA finance companion"
        onError={() => setMediaFailed(true)}
      />

      <div className="sria-video-stage__vignette" aria-hidden="true" />

      {/* Top HUD Controls: Voice Audio + Playback */}
      <div className="sria-video-stage__controls">
        <button
          type="button"
          onClick={toggleMute}
          className="sria-video-stage__btn"
          aria-label={muted ? 'Enable AGENT SRIA voice audio' : 'Mute AGENT SRIA voice audio'}
          aria-pressed={!muted}
          title={muted ? 'Hear AGENT SRIA speak' : 'Mute voice'}
        >
          {muted ? <VolumeX size={13} /> : <Volume2 size={13} />}
          <span>{muted ? 'Unmute Voice' : 'Voice On'}</span>
        </button>

        <button
          type="button"
          onClick={togglePlay}
          className="sria-video-stage__btn sria-video-stage__btn--icon"
          aria-label={paused ? 'Play AGENT SRIA animation' : 'Pause AGENT SRIA animation'}
          aria-pressed={paused}
          title={paused ? 'Play animation' : 'Pause animation'}
        >
          {paused ? <Play size={13} /> : <Pause size={13} />}
        </button>
      </div>

      {/* Bottom HUD Readout */}
      <div className="sria-video-stage__footer">
        <div className="sria-holo-stage__chip font-mono">
          <span
            style={{
              width: 6,
              height: 6,
              borderRadius: '50%',
              background: paused ? '#FBBF24' : '#38BDF8',
            }}
          />
          <span>{label}</span>
        </div>
      </div>
    </div>
  );
};

