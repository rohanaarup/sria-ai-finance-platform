import React, { useEffect, useRef, useState } from 'react';
import { Pause, Play, Volume2, VolumeX } from 'lucide-react';
import { SriaBotAvatar, type SriaBotMood } from './SriaBotAvatar';
import { SriaVideoFrame, useAmbientGlow } from './SriaVideoFrame';
import {
  SRIA_POSTER_TIME,
  SRIA_VIDEO_CHAPTERS,
  SRIA_VIDEO_POSTER,
  SRIA_VIDEO_SRC,
  chapterIndexAt,
  formatTimestamp,
} from './sria-video-chapters';

export interface SriaHoloVideoStageProps {
  mood?: SriaBotMood;
  /** Compact welcome-stage variant: fixed 16:9, no chapter tabs. */
  compact?: boolean;
  label?: string;
}

const prefersReducedMotion = () =>
  typeof window !== 'undefined' && !!window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * AGENT SRIA motion showcase.
 *
 * - Glassmorphic floating device frame with ambient glow that follows the video.
 * - Player chrome stripped to two icon controls that fade in on hover/focus; the video itself
 *   is autoplay + loop + muted + playsInline with no native controls.
 * - Bottom edge of the picture fades into the frame, where interactive timestamp tabs
 *   (Ask / Plan / Verify) seek the video and show chapter progress.
 * - Pauses when scrolled out of view; with reduced motion it rests on a poster frame.
 * - Falls back to the animated vector SriaBotAvatar if the media cannot load.
 */
export const SriaHoloVideoStage: React.FC<SriaHoloVideoStageProps> = ({
  mood = 'idle',
  compact = false,
  label = 'AGENT SRIA 3D Core',
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const frameRef = useRef<HTMLDivElement | null>(null);
  const chaptersRef = useRef<HTMLDivElement | null>(null);
  const reducedMotion = useRef(prefersReducedMotion());
  const userPaused = useRef(reducedMotion.current);

  const [muted, setMuted] = useState(true);
  const [paused, setPaused] = useState(reducedMotion.current);
  const [mediaFailed, setMediaFailed] = useState(false);
  const [chapter, setChapter] = useState(0);

  useAmbientGlow(videoRef, frameRef, !mediaFailed);

  // Don't burn CPU/GPU (or play audio) while the stage is off-screen.
  useEffect(() => {
    const video = videoRef.current;
    const frame = frameRef.current;
    if (!video || !frame || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          if (!userPaused.current) void video.play().catch(() => {});
        } else {
          video.pause();
        }
      },
      { threshold: 0.2 },
    );
    io.observe(frame);
    return () => io.disconnect();
  }, [mediaFailed]);

  const syncChapter = () => {
    const video = videoRef.current;
    if (!video) return;
    const t = video.currentTime;
    const idx = chapterIndexAt(t);
    const c = SRIA_VIDEO_CHAPTERS[idx];
    const progress = Math.min(1, Math.max(0, (t - c.start) / (c.end - c.start)));
    chaptersRef.current?.style.setProperty('--chapter-progress', String(progress));
    setChapter((prev) => (prev === idx ? prev : idx));
  };

  const handleLoadedMetadata = () => {
    // Reduced motion: rest on the expressive poster frame instead of the empty first frame.
    if (reducedMotion.current && videoRef.current) videoRef.current.currentTime = SRIA_POSTER_TIME;
  };

  const togglePlay = () => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      userPaused.current = false;
      void video.play().catch(() => {});
      setPaused(false);
    } else {
      userPaused.current = true;
      video.pause();
      setPaused(true);
    }
  };

  const toggleMute = () => {
    const video = videoRef.current;
    const nextMuted = !muted;
    if (video) {
      video.muted = nextMuted;
      if (!nextMuted && video.paused) {
        userPaused.current = false;
        void video.play().catch(() => {});
        setPaused(false);
      }
    }
    setMuted(nextMuted);
  };

  const seekToChapter = (index: number) => {
    const video = videoRef.current;
    if (!video) return;
    video.currentTime = SRIA_VIDEO_CHAPTERS[index].start + 0.05;
    setChapter(index);
    // Reduced motion: show the frame but don't start playback on the user's behalf.
    if (!reducedMotion.current) {
      userPaused.current = false;
      void video.play().catch(() => {});
      setPaused(false);
    }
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
    <SriaVideoFrame
      frameRef={frameRef}
      className={compact ? 'sria-vframe--compact' : 'sria-vframe--hero'}
      testId="sria-holo-video-stage"
    >
      <video
        ref={videoRef}
        src={SRIA_VIDEO_SRC}
        poster={SRIA_VIDEO_POSTER}
        className="sria-vframe__media"
        autoPlay={!reducedMotion.current}
        loop
        muted={muted}
        playsInline
        preload={reducedMotion.current ? 'metadata' : 'auto'}
        aria-label="Animated 3D AGENT SRIA finance companion"
        onError={() => setMediaFailed(true)}
        onLoadedMetadata={handleLoadedMetadata}
        onTimeUpdate={syncChapter}
        onSeeked={syncChapter}
      />

      {/* Edge fade: the picture dissolves into the frame instead of ending on a hard line. */}
      <div className="sria-vframe__fade" aria-hidden="true" />

      <div className="sria-vframe__top">
        <span className="sria-vframe__label font-mono">
          <span className={`sria-vframe__dot ${paused ? 'sria-vframe__dot--paused' : ''}`} aria-hidden="true" />
          {label}
        </span>

        <div className="sria-vframe__controls">
          <button
            type="button"
            onClick={toggleMute}
            className="sria-vbtn"
            aria-label={muted ? 'Enable AGENT SRIA voice audio' : 'Mute AGENT SRIA voice audio'}
            aria-pressed={!muted}
            title={muted ? 'Hear AGENT SRIA speak' : 'Mute voice'}
          >
            {muted ? <VolumeX size={14} /> : <Volume2 size={14} />}
            <span className="sria-vbtn__text">{muted ? 'Unmute Voice' : 'Voice On'}</span>
          </button>

          <button
            type="button"
            onClick={togglePlay}
            className={`sria-vbtn sria-vbtn--ghost ${paused ? 'is-shown' : ''}`}
            aria-label={paused ? 'Play AGENT SRIA animation' : 'Pause AGENT SRIA animation'}
            aria-pressed={paused}
            title={paused ? 'Play animation' : 'Pause animation'}
          >
            {paused ? <Play size={14} /> : <Pause size={14} />}
          </button>
        </div>
      </div>

      {!compact && (
        <div ref={chaptersRef} className="sria-vchapters" role="group" aria-label="AGENT SRIA video chapters">
          {SRIA_VIDEO_CHAPTERS.map((c, i) => {
            const state = i < chapter ? 'done' : i === chapter ? 'active' : 'todo';
            return (
              <button
                key={c.id}
                type="button"
                className="sria-vchapter"
                data-state={state}
                aria-current={state === 'active' ? 'step' : undefined}
                onClick={() => seekToChapter(i)}
              >
                <span className="sria-vchapter__meta">
                  <span className="sria-vchapter__time">{formatTimestamp(c.start)}</span>
                  <span className="sria-vchapter__label">{c.label}</span>
                </span>
                <span className="sria-vchapter__bar" aria-hidden="true">
                  <i />
                </span>
              </button>
            );
          })}
        </div>
      )}
    </SriaVideoFrame>
  );
};
