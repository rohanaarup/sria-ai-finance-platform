import React, { useEffect, type RefObject } from 'react';

/**
 * Ambient lighting: samples a tiny downscaled copy of the playing video a few times a
 * second and publishes its dominant vivid colour as `--glow` on the frame, so the soft
 * halo behind the glass bezel follows what is on screen (gold during flight, teal on settle).
 *
 * Costs one 24x14 canvas draw per tick, only while the video is visible. If the canvas is
 * tainted (cross-origin media) or unavailable it silently keeps the default amber glow.
 */
export function useAmbientGlow(
  videoRef: RefObject<HTMLVideoElement | null>,
  frameRef: RefObject<HTMLElement | null>,
  enabled = true,
) {
  useEffect(() => {
    const video = videoRef.current;
    const frame = frameRef.current;
    if (!enabled || !video || !frame) return;

    const canvas = document.createElement('canvas');
    canvas.width = 24;
    canvas.height = 14;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;

    let visible = true;
    let broken = false;

    const sample = () => {
      if (broken || !visible || video.readyState < 2) return;
      try {
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
        let r = 0;
        let g = 0;
        let b = 0;
        let weight = 0;
        for (let i = 0; i < data.length; i += 4) {
          const max = Math.max(data[i], data[i + 1], data[i + 2]);
          const min = Math.min(data[i], data[i + 1], data[i + 2]);
          // Favour saturated, lit pixels so the dark scene doesn't average to mud.
          const w = (max - min) * (max / 255) + 1;
          r += data[i] * w;
          g += data[i + 1] * w;
          b += data[i + 2] * w;
          weight += w;
        }
        r /= weight;
        g /= weight;
        b /= weight;
        const peak = Math.max(r, g, b, 1);
        const lift = 235 / peak; // normalise to a luminous colour; darkness is handled by CSS opacity
        frame.style.setProperty(
          '--glow',
          `rgb(${Math.round(Math.min(255, r * lift))}, ${Math.round(Math.min(255, g * lift))}, ${Math.round(Math.min(255, b * lift))})`,
        );
      } catch {
        broken = true;
      }
    };

    const timer = window.setInterval(sample, 450);
    video.addEventListener('seeked', sample);
    video.addEventListener('loadeddata', sample);

    const io =
      typeof IntersectionObserver !== 'undefined'
        ? new IntersectionObserver(([entry]) => {
            visible = entry.isIntersecting;
          })
        : null;
    io?.observe(frame);

    return () => {
      window.clearInterval(timer);
      video.removeEventListener('seeked', sample);
      video.removeEventListener('loadeddata', sample);
      io?.disconnect();
    };
  }, [videoRef, frameRef, enabled]);
}

export interface SriaVideoFrameProps {
  frameRef?: React.Ref<HTMLDivElement>;
  className?: string;
  testId?: string;
  /** Slow float animation of the glass bezel. */
  floating?: boolean;
  children: React.ReactNode;
}

/**
 * Glassmorphic floating device frame: a soft ambient glow, a frosted-glass bezel and an
 * inner screen. Children render inside the screen (video, fade overlays, controls).
 */
export const SriaVideoFrame: React.FC<SriaVideoFrameProps> = ({
  frameRef,
  className = '',
  testId,
  floating = true,
  children,
}) => (
  <div ref={frameRef} className={`sria-vframe ${className}`} data-testid={testId}>
    <div className="sria-vframe__glow" aria-hidden="true" />
    <div className={`sria-vframe__bezel ${floating ? 'sria-vframe__bezel--float' : ''}`}>
      <div className="sria-vframe__screen">{children}</div>
    </div>
  </div>
);
