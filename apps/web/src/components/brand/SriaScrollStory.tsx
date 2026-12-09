import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { SriaVideoFrame, useAmbientGlow } from './SriaVideoFrame';
import { SRIA_VIDEO_CHAPTERS, SRIA_VIDEO_DURATION, SRIA_VIDEO_POSTER, SRIA_VIDEO_SRC } from './sria-video-chapters';

/**
 * Scroll-scrubbed storytelling ("scrollytelling").
 *
 * A pinned glass frame shows the AGENT SRIA video while three steps scroll past. The video's
 * playhead is driven by scroll position: as a step crosses the middle of the viewport its
 * chapter plays through. Scrolling back rewinds.
 *
 * Implementation notes
 * - Progress is derived from the steps' own bounding boxes, so it works with any scroll container.
 * - A seek is only issued when the previous one has finished (`seeking` guard), so fast scrolling
 *   can never queue up work; the picture simply catches up to the latest target.
 * - The video is not downloaded until the section is within ~800px of the viewport.
 */
export const SriaScrollStory: React.FC = () => {
  const sectionRef = useRef<HTMLElement | null>(null);
  const frameRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const stepRefs = useRef<Array<HTMLLIElement | null>>([]);

  const [active, setActive] = useState(0);
  const [shouldLoad, setShouldLoad] = useState(false);

  useAmbientGlow(videoRef, frameRef, shouldLoad);

  // Lazy-load the media only when the section is about to matter.
  useEffect(() => {
    const section = sectionRef.current;
    if (!section || typeof IntersectionObserver === 'undefined') {
      setShouldLoad(true);
      return;
    }
    const io = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setShouldLoad(true);
          io.disconnect();
        }
      },
      { rootMargin: '800px 0px' },
    );
    io.observe(section);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    const section = sectionRef.current;
    const video = videoRef.current;
    if (!section || !video) return;

    let target = 0;
    let frame = 0;
    let lastActive = -1;

    const pump = () => {
      if (video.seeking || video.readyState < 1) return;
      if (Math.abs(video.currentTime - target) > 0.03) video.currentTime = target;
    };

    const compute = () => {
      frame = 0;
      const steps = stepRefs.current.filter((el): el is HTMLLIElement => !!el);
      if (steps.length === 0) return;

      const anchorY = window.innerHeight * 0.5;
      let index = 0;
      let local = 0;
      const first = steps[0].getBoundingClientRect();
      const last = steps[steps.length - 1].getBoundingClientRect();

      if (anchorY <= first.top) {
        index = 0;
        local = 0;
      } else if (anchorY >= last.bottom) {
        index = steps.length - 1;
        local = 1;
      } else {
        for (let i = 0; i < steps.length; i += 1) {
          const r = steps[i].getBoundingClientRect();
          if (anchorY < r.bottom) {
            index = i;
            local = (anchorY - r.top) / r.height;
            break;
          }
        }
      }

      const chapter = SRIA_VIDEO_CHAPTERS[index];
      target = Math.min(SRIA_VIDEO_DURATION - 0.05, chapter.start + local * (chapter.end - chapter.start));
      section.style.setProperty('--story-progress', String((index + local) / steps.length));

      if (index !== lastActive) {
        lastActive = index;
        setActive(index);
      }
      pump();
    };

    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(compute);
    };

    video.pause();
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    video.addEventListener('seeked', pump);
    video.addEventListener('loadedmetadata', schedule);
    schedule();

    return () => {
      if (frame) cancelAnimationFrame(frame);
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      video.removeEventListener('seeked', pump);
      video.removeEventListener('loadedmetadata', schedule);
    };
  }, [shouldLoad]);

  return (
    <section ref={sectionRef} className="sria-story" aria-labelledby="sria-story-title" data-testid="sria-scroll-story">
      <div className="sria-story__intro">
        <h2 id="sria-story-title">How SRIA works</h2>
        <p>Scroll to follow a question from first prompt to verified figure.</p>
      </div>

      <div className="sria-story__layout">
        <div className="sria-story__media" aria-hidden="true">
          <SriaVideoFrame frameRef={frameRef} className="sria-vframe--scrub" floating={false}>
            <video
              ref={videoRef}
              src={shouldLoad ? SRIA_VIDEO_SRC : undefined}
              poster={SRIA_VIDEO_POSTER}
              className="sria-vframe__media"
              muted
              playsInline
              preload="auto"
              tabIndex={-1}
            />
            <div className="sria-vframe__fade" aria-hidden="true" />
          </SriaVideoFrame>
        </div>

        <div className="sria-story__track">
          <span className="sria-story__rail" aria-hidden="true">
            <i />
          </span>
          <ol className="sria-story__steps">
            {SRIA_VIDEO_CHAPTERS.map((c, i) => (
              <li
                key={c.id}
                ref={(el) => {
                  stepRefs.current[i] = el;
                }}
                className="sria-story__step"
                data-active={i === active}
              >
                <span className="sria-step-num">{i + 1}</span>
                <h3>{c.title}</h3>
                <p>{c.summary}</p>
                <details className="sria-story__more">
                  <summary>
                    <span>What happens here</span>
                    <ChevronDown size={14} aria-hidden="true" />
                  </summary>
                  <ul>
                    {c.details.map((d) => (
                      <li key={d}>{d}</li>
                    ))}
                  </ul>
                </details>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </section>
  );
};
