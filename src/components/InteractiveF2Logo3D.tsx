import React, { useEffect, useId, useRef, useState } from 'react';

interface OrbitParticle {
  angle: number;
  radiusX: number;
  radiusY: number;
  tilt: number;
  speed: number;
  size: number;
  alpha: number;
}

const ORBIT_PARTICLES: OrbitParticle[] = Array.from({ length: 28 }, (_, i) => ({
  angle: (i / 28) * Math.PI * 2,
  radiusX: 0.94 + (i % 4) * 0.11,
  radiusY: 0.42 + (i % 3) * 0.16,
  tilt: i % 2 === 0 ? 0.34 : -0.38,
  speed: (i % 2 === 0 ? 1 : -1) * (0.006 + (i % 5) * 0.0018),
  size: 1.05 + (i % 3) * 0.55,
  alpha: 0.38 + (i % 4) * 0.14,
}));

// Exact vector paths for the F2 monogram mark
const F_MARK_PATH =
  'M 54 75 L 54 41 C 54 26 60 19 73 14.5 L 103 4 Q 105 3.4 105 6 L 105 11.5 Q 105 13.5 102.5 14.4 L 74.5 24 C 65.5 27 62.5 31 62.5 39 L 62.5 69 Z';

const TWO_MARK_PATH =
  'M 69.5 31 L 101.5 20 Q 105 18.8 105 22.2 L 105 37.5 Q 105 40.5 101.5 41.7 L 77.5 49.9 L 77.5 59.5 L 105 50.1 L 105 58.2 L 71.5 69.7 Q 69.5 70.4 69.5 68.2 L 69.5 46.8 Q 69.5 43.8 72.5 42.8 L 96.5 34.5 L 96.5 29.8 L 69.5 39 Z';

const EXTRUSION_SLICES = [
  { z: 2, color: '#0b4f4a' },
  { z: 3.5, color: '#0f6b63' },
  { z: 5, color: '#118075' },
  { z: 6.5, color: '#149688' },
  { z: 8, color: '#20b2a2' },
  { z: 9.5, color: '#5eead4' },
  { z: 11, color: '#99f6e4' },
  { z: 12.5, color: '#cbd5e1' },
];

const F2SvgMark: React.FC<{
  fill: string;
  filter?: string;
  stroke?: string;
  strokeWidth?: number;
}> = ({ fill, filter, stroke, strokeWidth }) => (
  <svg viewBox="0 0 160 120" className="w-full h-full overflow-visible" aria-hidden="true">
    <g filter={filter}>
      <path d={F_MARK_PATH} fill={fill} stroke={stroke} strokeWidth={strokeWidth} />
      <path d={TWO_MARK_PATH} fill={fill} stroke={stroke} strokeWidth={strokeWidth} />
      <text
        x="80"
        y="100"
        textAnchor="middle"
        fill={fill}
        stroke={stroke}
        strokeWidth={strokeWidth}
        style={{
          fontFamily: "'Plus Jakarta Sans', 'DM Sans', system-ui, sans-serif",
          fontWeight: 700,
          fontSize: '18.5px',
          letterSpacing: '4.4px',
        }}
      >
        FINTECH
      </text>
    </g>
  </svg>
);

export const InteractiveF2Logo3D: React.FC<{ size?: number }> = ({ size = 128 }) => {
  const uid = useId().replace(/:/g, '');
  const gradId = `f2FrontGrad-${uid}`;
  const glowId = `f2FrontGlow-${uid}`;

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const sheenRef = useRef<HTMLDivElement>(null);
  const frontFaceRef = useRef<HTMLDivElement>(null);
  const [hovered, setHovered] = useState(false);

  const stateRef = useRef({
    rotX: 4, // degrees
    rotY: -8, // degrees
    velX: 0,
    velY: 0,
    targetTiltX: 0,
    targetTiltY: 0,
    lightX: 35, // %
    lightY: 28, // %
    targetLightX: 35,
    targetLightY: 28,
    hovered: false,
    dragging: false,
    dragMoved: false,
    lastPointer: null as { x: number; y: number } | null,
    hoverMix: 0,
    phase: 0,
  });

  useEffect(() => {
    stateRef.current.hovered = hovered;
  }, [hovered]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const pad = 34;
    const total = size + pad * 2;
    canvas.width = total * dpr;
    canvas.height = total * dpr;
    canvas.style.width = `${total}px`;
    canvas.style.height = `${total}px`;

    let rafId = 0;

    const renderFrame = () => {
      const st = stateRef.current;

      if (!reducedMotion) {
        st.phase += 0.024;
        const idleX = Math.sin(st.phase * 0.7) * 5.5;

        if (!st.dragging) {
          st.rotX += st.velX;
          st.rotY += st.velY;

          // Damping on spin velocities
          st.velX *= 0.91;
          st.velY *= 0.93;

          if (st.hovered) {
            // Track pointer tilt toward nearest forward-facing orientation on hover
            const nearestTurnY = Math.round(st.rotY / 360) * 360;
            const desiredY = nearestTurnY + st.targetTiltY;
            const desiredX = st.targetTiltX;
            st.rotX += (desiredX - st.rotX) * 0.09;
            st.rotY += (desiredY - st.rotY) * (Math.abs(st.velY) > 1.2 ? 0.015 : 0.09);
          } else {
            // Slow continuous 360° idle spin + subtle float tilt (~20 deg/sec)
            st.rotY += 0.32;
            st.rotX += (idleX - st.rotX) * 0.06;
          }
        }

        st.lightX += (st.targetLightX - st.lightX) * 0.14;
        st.lightY += (st.targetLightY - st.lightY) * 0.14;
        st.hoverMix += ((st.hovered ? 1 : 0) - st.hoverMix) * 0.14;
      }

      // Apply hardware-accelerated 3D transform directly to stage element
      if (stageRef.current) {
        const liftScale = 1 + st.hoverMix * 0.055;
        const floatY = reducedMotion ? 0 : Math.sin(st.phase * 0.9) * 3;
        stageRef.current.style.transform = `translateY(${floatY.toFixed(2)}px) rotateX(${st.rotX.toFixed(
          2
        )}deg) rotateY(${st.rotY.toFixed(2)}deg) scale(${liftScale.toFixed(3)})`;
      }

      // Subtle Z pop-out for the foreground F2 emblem on hover
      if (frontFaceRef.current) {
        const extraZ = 14 + st.hoverMix * 5;
        frontFaceRef.current.style.transform = `translateZ(${extraZ.toFixed(2)}px)`;
      }

      // Dynamic cursor-tracking specular glass gleam
      if (sheenRef.current) {
        sheenRef.current.style.background = `radial-gradient(circle at ${st.lightX.toFixed(
          1
        )}% ${st.lightY.toFixed(
          1
        )}%, rgba(255,255,255,${(0.28 + st.hoverMix * 0.16).toFixed(
          2
        )}) 0%, rgba(153,246,228,0.12) 34%, transparent 66%)`;
      }

      // Canvas ambient aura + 3D orbiting fintech telemetry particles
      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, total, total);

      const cx = total / 2;
      const cy = total / 2;
      const r = size / 2;

      const aura = ctx.createRadialGradient(cx, cy, r * 0.25, cx, cy, r + pad);
      aura.addColorStop(0, st.hovered ? 'rgba(45, 212, 191, 0.34)' : 'rgba(20, 184, 166, 0.22)');
      aura.addColorStop(0.55, 'rgba(16, 185, 129, 0.08)');
      aura.addColorStop(1, 'rgba(7, 15, 14, 0)');
      ctx.fillStyle = aura;
      ctx.beginPath();
      ctx.arc(cx, cy, r + pad, 0, Math.PI * 2);
      ctx.fill();

      // Draw faint tilted orbital ellipse rings
      const speedMult = 1 + st.hoverMix * 1.4 + Math.min(2.5, Math.abs(st.velY) * 0.15);
      for (const tiltAngle of [0.34, -0.38]) {
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(tiltAngle + st.rotY * 0.0025);
        ctx.strokeStyle = `rgba(94, 234, 212, ${(0.12 + st.hoverMix * 0.12).toFixed(3)})`;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.ellipse(0, 0, r * 1.14, r * 0.48, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

      // Draw orbiting luminous dots
      for (const p of ORBIT_PARTICLES) {
        if (!reducedMotion) {
          p.angle += p.speed * speedMult;
        }
        const ox = Math.cos(p.angle) * r * p.radiusX;
        const oy = Math.sin(p.angle) * r * p.radiusY;
        const cosT = Math.cos(p.tilt);
        const sinT = Math.sin(p.tilt);
        const rx = ox * cosT - oy * sinT;
        const ry = ox * sinT + oy * cosT;
        const depth = (Math.sin(p.angle) + 1) * 0.5;
        ctx.fillStyle = `rgba(153, 246, 228, ${(p.alpha * (0.4 + depth * 0.65)).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(cx + rx, cy + ry, p.size * (0.7 + depth * 0.45), 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.restore();

      if (!reducedMotion) {
        rafId = requestAnimationFrame(renderFrame);
      }
    };

    rafId = requestAnimationFrame(renderFrame);
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [size]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture?.(e.pointerId);
    const st = stateRef.current;
    st.dragging = true;
    st.dragMoved = false;
    st.lastPointer = { x: e.clientX, y: e.clientY };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const nx = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    const ny = ((e.clientY - rect.top) / rect.height) * 2 - 1;
    const st = stateRef.current;

    st.targetTiltY = Math.max(-28, Math.min(28, nx * 26));
    st.targetTiltX = Math.max(-22, Math.min(22, -ny * 20));
    st.targetLightX = Math.max(12, Math.min(88, ((nx + 1) * 0.5) * 100));
    st.targetLightY = Math.max(12, Math.min(88, ((ny + 1) * 0.5) * 100));

    if (st.dragging && st.lastPointer) {
      const dx = e.clientX - st.lastPointer.x;
      const dy = e.clientY - st.lastPointer.y;
      if (Math.abs(dx) + Math.abs(dy) > 2) {
        st.dragMoved = true;
      }
      st.rotY += dx * 0.85;
      st.rotX = Math.max(-55, Math.min(55, st.rotX - dy * 0.65));
      st.velY = dx * 0.38;
      st.velX = -dy * 0.28;
      st.lastPointer = { x: e.clientX, y: e.clientY };
    }
  };

  const endDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    const st = stateRef.current;
    if (st.dragging && !st.dragMoved) {
      // Quick click triggers a crisp 360-degree 3D spin
      st.velY += 16.5;
      st.velX += 2.2;
    }
    st.dragging = false;
    st.lastPointer = null;
    if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const handlePointerLeave = () => {
    setHovered(false);
    const st = stateRef.current;
    st.dragging = false;
    st.lastPointer = null;
    st.targetTiltX = 0;
    st.targetTiltY = 0;
    st.targetLightX = 35;
    st.targetLightY = 28;
  };

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    const st = stateRef.current;
    st.velY = Math.max(-24, Math.min(24, st.velY + (e.deltaX || e.deltaY) * 0.09));
    st.velX = Math.max(-14, Math.min(14, st.velX - e.deltaY * 0.04));
  };

  const pad = 34;
  const total = size + pad * 2;
  const bezelDepths = [-8, -6, -4, -2];

  return (
    <div
      onPointerEnter={() => setHovered(true)}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onPointerLeave={handlePointerLeave}
      onWheel={handleWheel}
      title="Move cursor, drag, scroll, or click to spin the 3D F2 Fintech logo"
      style={{ width: total, height: total, perspective: '920px' }}
      className="relative inline-flex items-center justify-center cursor-grab active:cursor-grabbing select-none touch-none"
      aria-label="Interactive 3D F2 Fintech Logo"
    >
      {/* Ambient aura & 3D orbital dots */}
      <canvas ref={canvasRef} className="absolute inset-0 block pointer-events-none" />

      {/* SVG gradient & filter definitions for extruded front crest */}
      <svg className="absolute w-0 h-0 pointer-events-none" aria-hidden="true">
        <defs>
          <linearGradient id={gradId} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#ffffff" />
            <stop offset="52%" stopColor="#f0fdfa" />
            <stop offset="100%" stopColor="#99f6e4" />
          </linearGradient>
          <filter id={glowId} x="-25%" y="-25%" width="150%" height="150%">
            <feDropShadow dx="0" dy="2" stdDeviation="2.4" floodColor="rgba(45,212,191,0.45)" />
          </filter>
        </defs>
      </svg>

      {/* 3D Extruded Medallion & F2 Emblem Stage */}
      <div
        ref={stageRef}
        style={{
          width: size,
          height: size,
          transformStyle: 'preserve-3d',
        }}
        className="relative pointer-events-none"
      >
        {/* Reverse side of coin visible during 360-degree spin */}
        <div
          style={{ transform: 'translateZ(-10px) rotateY(180deg)', backfaceVisibility: 'hidden' }}
          className="absolute inset-0 rounded-full border border-teal-300/40 bg-gradient-to-br from-[#0d3330] via-[#071918] to-[#040d0c] flex items-center justify-center shadow-[0_0_24px_rgba(20,184,166,0.3)]"
        >
          <div className="w-[78%] h-[78%] rounded-full border border-teal-400/25 flex items-center justify-center p-2">
            <F2SvgMark fill="rgba(153, 246, 228, 0.72)" />
          </div>
        </div>

        {/* Metallic coin rim thickness slices */}
        {bezelDepths.map((z, idx) => (
          <div
            key={z}
            style={{
              transform: `translateZ(${z}px)`,
              borderColor: idx % 2 === 0 ? 'rgba(45, 212, 191, 0.42)' : 'rgba(15, 118, 110, 0.65)',
            }}
            className="absolute inset-0 rounded-full border-[2px] bg-[#061817]/95"
          />
        ))}

        {/* Obsidian-emerald brushed glass coin face */}
        <div
          style={{
            transform: 'translateZ(0px)',
            backfaceVisibility: 'hidden',
            background:
              'radial-gradient(circle at 30% 25%, rgba(20, 184, 166, 0.34) 0%, rgba(10, 46, 44, 0.92) 48%, rgba(4, 18, 17, 0.98) 100%)',
          }}
          className="absolute inset-0 rounded-full border border-teal-300/45 shadow-[0_14px_38px_rgba(0,0,0,0.6),inset_0_0_24px_rgba(45,212,191,0.22)] overflow-hidden"
        >
          {/* Inner precision dial ring */}
          <div className="absolute inset-[7px] rounded-full border border-dashed border-teal-300/20" />
          {/* Dynamic specular glare tracked by pointer */}
          <div ref={sheenRef} className="absolute inset-0 rounded-full pointer-events-none" />
        </div>

        {/* Extruded 3D thickness layers for the F2 monogram + FINTECH wordmark */}
        {EXTRUSION_SLICES.map((slice) => (
          <div
            key={slice.z}
            style={{ transform: `translateZ(${slice.z}px)`, backfaceVisibility: 'hidden' }}
            className="absolute inset-[13%] flex items-center justify-center"
          >
            <F2SvgMark fill={slice.color} />
          </div>
        ))}

        {/* Radiant front face popping forward in 3D */}
        <div
          ref={frontFaceRef}
          style={{ transform: 'translateZ(14px)', backfaceVisibility: 'hidden' }}
          className="absolute inset-[13%] flex items-center justify-center"
        >
          <F2SvgMark
            fill={`url(#${gradId})`}
            filter={`url(#${glowId})`}
            stroke="rgba(255,255,255,0.35)"
            strokeWidth={0.45}
          />
        </div>
      </div>
    </div>
  );
};
