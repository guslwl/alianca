"use client";

import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import dynamic from "next/dynamic";

const Confetti = dynamic(() => import("react-confetti"), { ssr: false });

const CONFETTI_COLORS = [
  "#D4623F",
  "#E6A73C",
  "#4C8265",
  "#D9756C",
  "#4B86A6",
  "#EBC278",
];

interface ViewportSize {
  width: number;
  height: number;
}

export function ConfettiCelebration() {
  const [viewport, setViewport] = useState<ViewportSize | null>(null);
  const [burstKey, setBurstKey] = useState(0);
  const [isActive, setIsActive] = useState(true);

  useEffect(() => {
    const updateViewport = () => {
      setViewport({
        width: window.innerWidth,
        height: window.innerHeight,
      });
    };

    updateViewport();
    window.addEventListener("resize", updateViewport);
    return () => window.removeEventListener("resize", updateViewport);
  }, []);

  const handleComplete = useCallback(() => {
    setIsActive(false);
  }, []);

  const handleReplay = useCallback(() => {
    setIsActive(true);
    setBurstKey((prev) => prev + 1);
  }, []);

  return (
    <>
      {viewport &&
        isActive &&
        createPortal(
          <Confetti
            key={burstKey}
            width={viewport.width}
            height={viewport.height}
            numberOfPieces={260}
            recycle={false}
            gravity={0.18}
            tweenDuration={5500}
            colors={CONFETTI_COLORS}
            onConfettiComplete={handleComplete}
            style={{
              position: "fixed",
              top: 0,
              left: 0,
              width: "100vw",
              height: "100vh",
              pointerEvents: "none",
              zIndex: 50,
            }}
          />,
          document.body,
        )}

      <div className="confetti-actions">
        <button
          id="replay-confetti-button"
          type="button"
          className="celebrate-button"
          onClick={handleReplay}
        >
          <svg
            className="celebrate-icon"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M5.8 11.3 2 22l10.7-3.79" />
            <path d="M4 3h.01" />
            <path d="M22 8h.01" />
            <path d="M15 2h.01" />
            <path d="M22 20h.01" />
            <path d="m22 2-2.24.75a2.9 2.9 0 0 0-1.96 3.12c.1.86-.57 1.63-1.45 1.63h-.38c-.86 0-1.6.6-1.76 1.44L14 10" />
            <path d="m22 13-.82-.33c-.86-.34-1.82.2-1.98 1.11-.11.7-.72 1.22-1.43 1.22H17" />
            <path d="m11 2 .33.82c.34.86-.2 1.82-1.11 1.98-.7.11-1.22.72-1.22 1.43V7" />
            <path d="M11 13c1.93 1.93 2.83 4.17 2 5-.83.83-3.07-.07-5-2-1.93-1.93-2.83-4.17-2-5 .83-.83 3.07.07 5 2Z" />
          </svg>
          <span>Celebrar novamente</span>
        </button>
      </div>
    </>
  );
}
