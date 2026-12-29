"use client";

import { useEffect, useRef, useState } from "react";

/**
 * The hero clip plays automatically for regular motion preferences. When the
 * visitor prefers reduced motion it stays on the poster and starts only after
 * an explicit play action through the native video controls.
 */
export function HeroVideo() {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [reducedMotion, setReducedMotion] = useState<boolean | null>(null);

  useEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReducedMotion(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || reducedMotion === null) return;
    if (reducedMotion) {
      video.pause();
      video.currentTime = 0;
      return;
    }
    void video.play().catch(() => undefined);
  }, [reducedMotion]);

  return (
    <div className="frame frame--hero">
      <video
        ref={videoRef}
        autoPlay={reducedMotion === false}
        loop={reducedMotion !== true}
        muted
        playsInline
        preload={reducedMotion === true ? "none" : "auto"}
        poster="/media/hero-poster.webp"
        controls={reducedMotion === true}
        width={1920}
        height={1200}
        aria-label="An agent in pi-gui fixing a bug, running the tests, then the change open in the review tab"
      >
        <source src="/media/hero.webm" type="video/webm" />
        <source src="/media/hero.mp4" type="video/mp4" />
      </video>
    </div>
  );
}
