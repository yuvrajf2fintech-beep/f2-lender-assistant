import React, { useCallback, useEffect, useRef, useState } from 'react';
import { motion } from 'motion/react';
import { INTRO_AUDIO_DATA_URI } from '../assets/introAudio';

interface IntroSplashProps {
  logoUrl: string;
  onComplete: () => void;
}

type CardVariant = 'oceanic' | 'frosted' | 'emerald';

interface FintechCardProps {
  variant: CardVariant;
  number: string;
  label: string;
  expiry: string;
  logoUrl?: string;
  className?: string;
}

const AUDIO_DURATION_SEC = 3.553;

const ChipSvg: React.FC = () => (
  <svg width="30" height="24" viewBox="0 0 34 26" fill="none" aria-hidden="true">
    <rect
      x="0.75"
      y="0.75"
      width="32.5"
      height="24.5"
      rx="4.5"
      fill="url(#chipGrad)"
      stroke="rgba(255,255,255,0.45)"
      strokeWidth="1"
    />
    <path
      d="M11.5 1V25M22.5 1V25M1 9H11.5M1 17H11.5M22.5 9H33M22.5 17H33M11.5 13H22.5"
      stroke="rgba(15,23,42,0.35)"
      strokeWidth="1"
    />
    <defs>
      <linearGradient id="chipGrad" x1="0" y1="0" x2="34" y2="26" gradientUnits="userSpaceOnUse">
        <stop stopColor="#E2E8F0" />
        <stop offset="0.5" stopColor="#CBD5E1" />
        <stop offset="1" stopColor="#94A3B8" />
      </linearGradient>
    </defs>
  </svg>
);

const WifiIcon: React.FC = () => (
  <svg width="16" height="12" viewBox="0 0 18 14" fill="none" aria-hidden="true" className="opacity-80">
    <path d="M2 5.2C5.8 1.8 12.2 1.8 16 5.2" stroke="white" strokeWidth="1.5" strokeLinecap="round" />
    <path d="M4.8 8.2C7.2 6 10.8 6 13.2 8.2" stroke="white" strokeWidth="1.5" strokeLinecap="round" />
    <path d="M7.6 11.2C8.4 10.5 9.6 10.5 10.4 11.2" stroke="white" strokeWidth="1.6" strokeLinecap="round" />
  </svg>
);

const DualCircles: React.FC = () => (
  <div className="flex items-center" aria-hidden="true">
    <span className="w-5 h-5 rounded-full border border-white/65 bg-white/10" />
    <span className="w-5 h-5 -ml-2 rounded-full border border-white/65 bg-white/10" />
  </div>
);

const CARD_BACKGROUNDS: Record<CardVariant, string> = {
  oceanic:
    'radial-gradient(circle at 72% 48%, rgba(167, 243, 208, 0.92) 0%, rgba(45, 212, 191, 0.72) 28%, rgba(14, 116, 144, 0.92) 64%, rgba(7, 48, 82, 0.98) 100%)',
  frosted:
    'linear-gradient(155deg, rgba(145, 168, 168, 0.72) 0%, rgba(74, 114, 116, 0.72) 48%, rgba(28, 58, 62, 0.86) 100%)',
  emerald:
    'radial-gradient(circle at 30% 35%, rgba(110, 231, 183, 0.75) 0%, rgba(13, 148, 136, 0.82) 42%, rgba(6, 78, 59, 0.94) 80%, rgba(4, 32, 34, 0.98) 100%)',
};

const FintechCard: React.FC<FintechCardProps> = ({ variant, number, label, expiry, logoUrl, className = '' }) => (
  <div
    className={`rounded-[20px] border border-white/25 p-5 flex flex-col justify-between overflow-hidden backdrop-blur-xl ${className}`}
    style={{ background: CARD_BACKGROUNDS[variant] }}
  >
    {variant !== 'frosted' && (
      <>
        <div
          className="pointer-events-none absolute -top-10 -left-10 w-44 h-44 rounded-full opacity-55"
          style={{
            background: 'radial-gradient(circle at 60% 60%, rgba(153, 246, 228, 0.85), rgba(14, 116, 144, 0.1) 70%)',
          }}
        />
        <div
          className="pointer-events-none absolute -bottom-12 -right-8 w-44 h-44 rounded-full opacity-55"
          style={{
            background: 'radial-gradient(circle at 35% 35%, rgba(110, 231, 183, 0.75), rgba(3, 105, 161, 0.15) 72%)',
          }}
        />
      </>
    )}

    <div className="relative z-10 flex flex-col items-center gap-2.5 pt-1">
      <WifiIcon />
      <ChipSvg />
    </div>

    {/* Centered F2 Logo inside the main hero cards only */}
    {logoUrl && (
      <div className="relative z-10 flex items-center justify-center my-0.5">
        <div className="rounded-2xl border border-white/40 bg-white/95 p-1.5 shadow-[0_8px_24px_rgba(0,0,0,0.38)]">
          <img
            src={logoUrl}
            alt="F2 logo"
            className="w-14 h-14 sm:w-16 sm:h-16 rounded-xl object-contain"
          />
        </div>
      </div>
    )}

    <div className="relative z-10 space-y-3">
      <div className="space-y-1">
        <div className="font-mono text-[11.5px] sm:text-[12.5px] tracking-wider text-white/95 font-medium drop-shadow-sm">
          {number}
        </div>
        <div className="text-[10.5px] text-white/75">{label}</div>
      </div>
      <div className="flex items-end justify-between">
        <span className="font-mono text-[11px] text-white/90">{expiry}</span>
        <DualCircles />
      </div>
    </div>
  </div>
);

interface FallingCardSpec {
  left: string;
  delay: number;
  duration: number;
  rotZStart: number;
  rotZEnd: number;
  rotXStart: number;
  rotYStart: number;
  scale: number;
  opacity: number;
  variant: CardVariant;
  number: string;
  label: string;
  expiry: string;
  driftX: number;
  foreground?: boolean;
}

// Timed to cascade smoothly across the 3.553s "Welcome to F2 Lender Assistant, your trusted partner" voiceover
const CASCADE_CARDS: FallingCardSpec[] = [
  { left: '4%', delay: 0.0, duration: 2.45, rotZStart: -34, rotZEnd: 14, rotXStart: 42, rotYStart: -24, scale: 0.56, opacity: 0.52, variant: 'oceanic', number: '4532 •••• •••• 1920', label: 'F2 Policy Engine', expiry: '09/27', driftX: 28 },
  { left: '15%', delay: 0.22, duration: 2.65, rotZStart: 28, rotZEnd: -18, rotXStart: -32, rotYStart: 26, scale: 0.68, opacity: 0.65, variant: 'frosted', number: '6011 •••• •••• 8408', label: 'Credit Matrix', expiry: '11/25', driftX: -22 },
  { left: '26%', delay: 0.08, duration: 2.3, rotZStart: -22, rotZEnd: 20, rotXStart: 36, rotYStart: 18, scale: 0.48, opacity: 0.42, variant: 'emerald', number: '5189 •••• •••• 3314', label: 'SEP Eligibility', expiry: '04/28', driftX: 16 },
  { left: '38%', delay: 0.52, duration: 2.5, rotZStart: 20, rotZEnd: -12, rotXStart: 48, rotYStart: -18, scale: 0.54, opacity: 0.46, variant: 'frosted', number: '4916 •••• •••• 7742', label: 'CIBIL Screening', expiry: '06/27', driftX: -14 },
  { left: '52%', delay: 0.14, duration: 2.35, rotZStart: -28, rotZEnd: 16, rotXStart: -38, rotYStart: 24, scale: 0.50, opacity: 0.44, variant: 'oceanic', number: '5449 •••• •••• 4598', label: 'Lender Match', expiry: '11/27', driftX: 20 },
  { left: '64%', delay: 0.4, duration: 2.6, rotZStart: 32, rotZEnd: -22, rotXStart: 44, rotYStart: -28, scale: 0.64, opacity: 0.6, variant: 'emerald', number: '4024 •••• •••• 9103', label: 'MIS Tracker', expiry: '08/26', driftX: -26 },
  { left: '76%', delay: 0.06, duration: 2.5, rotZStart: -18, rotZEnd: 24, rotXStart: 34, rotYStart: 20, scale: 0.62, opacity: 0.58, variant: 'frosted', number: '6221 •••• •••• 5081', label: 'F2 Audit Pro', expiry: '12/27', driftX: 24 },
  { left: '87%', delay: 0.3, duration: 2.45, rotZStart: 26, rotZEnd: -15, rotXStart: -40, rotYStart: -22, scale: 0.55, opacity: 0.5, variant: 'oceanic', number: '5290 •••• •••• 6640', label: 'Policy Digest', expiry: '03/28', driftX: -18 },
  { left: '9%', delay: 0.78, duration: 2.35, rotZStart: 18, rotZEnd: -24, rotXStart: 45, rotYStart: 16, scale: 0.72, opacity: 0.72, variant: 'emerald', number: '4111 •••• •••• 2409', label: 'F2 Underwriting', expiry: '10/27', driftX: 18, foreground: true },
  { left: '82%', delay: 0.72, duration: 2.4, rotZStart: -24, rotZEnd: 18, rotXStart: 40, rotYStart: -20, scale: 0.70, opacity: 0.7, variant: 'oceanic', number: '5500 •••• •••• 8821', label: 'Sanction Guard', expiry: '07/28', driftX: -24, foreground: true },
  { left: '31%', delay: 0.96, duration: 2.2, rotZStart: -16, rotZEnd: 14, rotXStart: 30, rotYStart: 22, scale: 0.45, opacity: 0.36, variant: 'frosted', number: '4761 •••• •••• 1154', label: 'MIS Pipeline', expiry: '02/27', driftX: 12 },
  { left: '58%', delay: 0.9, duration: 2.25, rotZStart: 22, rotZEnd: -16, rotXStart: -35, rotYStart: -16, scale: 0.46, opacity: 0.38, variant: 'oceanic', number: '5399 •••• •••• 7310', label: 'FOIR Check', expiry: '05/28', driftX: -14 },
];

export const IntroSplash: React.FC<IntroSplashProps> = ({ logoUrl, onComplete }) => {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const doneTimerRef = useRef<number | null>(null);
  const completedRef = useRef(false);
  const startedPlayRef = useRef(false);
  const [progress, setProgress] = useState(0);

  const stopActiveIntroAudio = useCallback(() => {
    const win = window as unknown as { __f2IntroAudio?: HTMLAudioElement | null };
    if (win.__f2IntroAudio && win.__f2IntroAudio !== audioRef.current) {
      try {
        win.__f2IntroAudio.pause();
        win.__f2IntroAudio.currentTime = 0;
      } catch {
        // ignore
      }
    }
    if (audioRef.current) {
      try {
        audioRef.current.pause();
        audioRef.current.currentTime = 0;
      } catch {
        // ignore
      }
    }
    if (win.__f2IntroAudio === audioRef.current) {
      win.__f2IntroAudio = null;
    }
  }, []);

  const finishIntro = useCallback(() => {
    if (completedRef.current) return;
    completedRef.current = true;
    if (doneTimerRef.current !== null) {
      window.clearTimeout(doneTimerRef.current);
      doneTimerRef.current = null;
    }
    stopActiveIntroAudio();
    onComplete();
  }, [onComplete, stopActiveIntroAudio]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;

    const win = window as unknown as { __f2IntroAudio?: HTMLAudioElement | null };
    if (win.__f2IntroAudio && win.__f2IntroAudio !== audio) {
      try {
        win.__f2IntroAudio.pause();
        win.__f2IntroAudio.currentTime = 0;
      } catch {
        // ignore
      }
    }
    win.__f2IntroAudio = audio;

    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    let rafId = 0;
    const startedAt = performance.now();

    const tickVisualClock = () => {
      if (completedRef.current) return;
      if (!audio.paused && !audio.ended) {
        const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : AUDIO_DURATION_SEC;
        setProgress(Math.min(1, audio.currentTime / dur));
        rafId = requestAnimationFrame(tickVisualClock);
        return;
      }
      const elapsedSec = (performance.now() - startedAt) / 1000;
      const p = Math.min(1, elapsedSec / AUDIO_DURATION_SEC);
      setProgress(p);
      if (p < 1) {
        rafId = requestAnimationFrame(tickVisualClock);
      }
    };

    const tryAutoplay = () => {
      if (completedRef.current || startedPlayRef.current || !audio.paused) return;
      startedPlayRef.current = true;
      audio.muted = false;
      audio.volume = 1;
      audio.play().catch((err: unknown) => {
        startedPlayRef.current = false;
        if (err instanceof DOMException && err.name === 'NotAllowedError') {
          console.warn(
            'Intro audio was blocked by browser autoplay policy. Allow Sound for this site in browser settings to autoplay without a click.'
          );
        }
      });
    };

    const onPlaying = () => {
      startedPlayRef.current = true;
      // Once audio actually begins playing (after first-load decoder/device warmup),
      // let `onEnded` drive completion so the tail of the audio is never cut off.
      if (doneTimerRef.current !== null) window.clearTimeout(doneTimerRef.current);
      const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : AUDIO_DURATION_SEC;
      const remainingMs = Math.max(500, (dur - audio.currentTime) * 1000);
      doneTimerRef.current = window.setTimeout(() => {
        if (!audio.paused && !audio.ended) return;
        finishIntro();
      }, remainingMs + 900);
    };

    const onEnded = () => {
      setProgress(1);
      cancelAnimationFrame(rafId);
      if (doneTimerRef.current !== null) window.clearTimeout(doneTimerRef.current);
      doneTimerRef.current = window.setTimeout(finishIntro, 320);
    };

    audio.addEventListener('canplaythrough', tryAutoplay, { once: true });
    audio.addEventListener('playing', onPlaying);
    audio.addEventListener('ended', onEnded);

    const unlockOnGesture = () => {
      if (completedRef.current || startedPlayRef.current || !audio.paused) return;
      startedPlayRef.current = true;
      audio.currentTime = 0;
      audio.muted = false;
      audio.volume = 1;
      audio.play().catch(() => {
        startedPlayRef.current = false;
      });
    };

    if (reduced) {
      doneTimerRef.current = window.setTimeout(finishIntro, 350);
    } else {
      rafId = requestAnimationFrame(tickVisualClock);
      // Fallback timer only fires if audio never started playing (e.g., autoplay blocked)
      doneTimerRef.current = window.setTimeout(() => {
        if (!audio.paused && !audio.ended) return;
        finishIntro();
      }, Math.round(AUDIO_DURATION_SEC * 1000) + 700);
      tryAutoplay();
      window.addEventListener('pointerdown', unlockOnGesture, { once: true });
      window.addEventListener('keydown', unlockOnGesture, { once: true });
    }

    const onEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') finishIntro();
    };
    window.addEventListener('keydown', onEscape);
    window.addEventListener('pagehide', stopActiveIntroAudio);

    return () => {
      cancelAnimationFrame(rafId);
      if (doneTimerRef.current !== null) window.clearTimeout(doneTimerRef.current);
      audio.removeEventListener('canplaythrough', tryAutoplay);
      audio.removeEventListener('playing', onPlaying);
      audio.removeEventListener('ended', onEnded);
      window.removeEventListener('pointerdown', unlockOnGesture);
      window.removeEventListener('keydown', unlockOnGesture);
      window.removeEventListener('keydown', onEscape);
      window.removeEventListener('pagehide', stopActiveIntroAudio);
      stopActiveIntroAudio();
    };
  }, [finishIntro, stopActiveIntroAudio]);

  return (
    <motion.div
      initial={{ opacity: 1 }}
      exit={{ opacity: 0, scale: 1.02, filter: 'blur(8px)' }}
      transition={{ duration: 0.45, ease: [0.22, 1, 0.36, 1] }}
      className="fixed inset-0 z-[100] flex flex-col items-center justify-center overflow-hidden obsidian-stage px-4 select-none"
      role="dialog"
      aria-label="F2 Lender Assistant intro"
    >
      <audio ref={audioRef} src={INTRO_AUDIO_DATA_URI} preload="auto" playsInline className="hidden" />

      {/* Ambient emerald-teal glow behind cards */}
      <motion.div
        initial={{ opacity: 0, scale: 0.7 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ duration: 0.9, ease: 'easeOut' }}
        className="pointer-events-none absolute w-[520px] h-[520px] rounded-full bg-radial from-teal-400/25 via-emerald-500/10 to-transparent blur-3xl"
      />

      {/* Cascade of multiple cards falling from top to bottom */}
      <div className="pointer-events-none absolute inset-0 overflow-hidden" style={{ perspective: '1100px' }}>
        {CASCADE_CARDS.map((c, idx) => (
          <motion.div
            key={idx}
            initial={{
              y: -340,
              x: 0,
              rotateZ: c.rotZStart,
              rotateX: c.rotXStart,
              rotateY: c.rotYStart,
              opacity: 0,
            }}
            animate={{
              y: '112vh',
              x: c.driftX,
              rotateZ: c.rotZEnd,
              rotateX: -14,
              rotateY: -c.rotYStart * 0.5,
              opacity: [0, c.opacity, c.opacity, 0],
            }}
            transition={{
              duration: c.duration,
              delay: c.delay,
              ease: [0.22, 0.61, 0.36, 1],
            }}
            style={{ left: c.left, scale: c.scale }}
            className={`absolute top-0 ${c.foreground ? 'z-20' : 'z-0'}`}
          >
            <FintechCard
              variant={c.variant}
              number={c.number}
              label={c.label}
              expiry={c.expiry}
              className="relative w-[184px] h-[272px] shadow-[0_20px_50px_rgba(0,0,0,0.45)]"
            />
          </motion.div>
        ))}
      </div>

      {/* Hero Falling Cards Settling at Center ("Welcome to" -> Back card, "F2" -> Front card) */}
      <div
        className="relative z-10 w-[320px] sm:w-[380px] h-[300px] sm:h-[330px] flex items-center justify-center"
        style={{ perspective: '1200px' }}
      >
        {/* Back / Right Frosted Slate-Teal Card (lands during "Welcome to") */}
        <motion.div
          initial={{ y: -620, x: 95, rotateZ: 34, rotateX: 46, rotateY: -22, opacity: 0, scale: 0.88 }}
          animate={{ y: -12, x: 58, rotateZ: 11, rotateX: 0, rotateY: 0, opacity: 1, scale: 1 }}
          transition={{
            type: 'spring',
            stiffness: 120,
            damping: 16,
            mass: 0.9,
            delay: 0.16,
          }}
          className="absolute"
        >
          <FintechCard
            variant="frosted"
            number="6011 3636 7329 8408"
            label="F2 Credit Matrix"
            expiry="11/25"
            logoUrl={logoUrl}
            className="relative w-[184px] sm:w-[204px] h-[272px] sm:h-[296px] shadow-[0_24px_60px_rgba(0,0,0,0.55)]"
          />
        </motion.div>

        {/* Front / Left Luminous Mint-Oceanic Gradient Card (lands right on "F2") */}
        <motion.div
          initial={{ y: -680, x: -90, rotateZ: -38, rotateX: 52, rotateY: 24, opacity: 0, scale: 0.88 }}
          animate={{ y: 20, x: -56, rotateZ: -15, rotateX: 0, rotateY: 0, opacity: 1, scale: 1 }}
          transition={{
            type: 'spring',
            stiffness: 115,
            damping: 15,
            mass: 0.95,
            delay: 0.48,
          }}
          className="relative z-10"
        >
          <FintechCard
            variant="oceanic"
            number="5449 7247 5256 4598"
            label="F2 Lender Pro"
            expiry="11/27"
            logoUrl={logoUrl}
            className="relative w-[184px] sm:w-[204px] h-[272px] sm:h-[296px] shadow-[0_28px_70px_rgba(0,0,0,0.65)] border-white/30"
          />
        </motion.div>
      </div>

      {/* Brand Reveal ("Lender Assistant" at ~1.0s, "your trusted partner" at ~2.0s) + Audio-Synced Progress Line */}
      <motion.div
        initial={{ opacity: 0, y: 18 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.55, delay: 1.0, ease: [0.22, 1, 0.36, 1] }}
        className="relative z-20 mt-6 flex flex-col items-center text-center"
      >
        <span className="font-display text-lg sm:text-xl font-bold text-white tracking-tight">
          F2 Lender Assistant
        </span>
        <motion.p
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.45, delay: 1.95, ease: 'easeOut' }}
          className="text-xs text-teal-200/85 mt-1.5"
        >
          Your trusted partner · Lender eligibility &amp; MIS audits
        </motion.p>

        <div className="mt-4 w-48 h-1 rounded-full bg-white/[0.1] overflow-hidden">
          <div
            className="h-full bg-gradient-to-r from-emerald-400 via-teal-300 to-cyan-400 transition-[width] duration-75 ease-linear"
            style={{ width: `${Math.round(progress * 100)}%` }}
          />
        </div>
      </motion.div>
    </motion.div>
  );
};
