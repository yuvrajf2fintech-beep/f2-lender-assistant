import React, { useEffect, useRef, useState } from 'react';

interface Vec3 {
  x: number;
  y: number;
  z: number;
}

function buildFibonacciSphere(count: number): Vec3[] {
  const pts: Vec3[] = [];
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < count; i++) {
    const y = 1 - (i / (count - 1)) * 2;
    const radius = Math.sqrt(Math.max(0, 1 - y * y));
    const theta = goldenAngle * i;
    pts.push({
      x: Math.cos(theta) * radius,
      y,
      z: Math.sin(theta) * radius,
    });
  }
  return pts;
}

function rotatePoint(p: Vec3, ax: number, ay: number): Vec3 {
  // Rotate around Y (horizontal spin)
  const cosY = Math.cos(ay);
  const sinY = Math.sin(ay);
  const x1 = p.x * cosY + p.z * sinY;
  const z1 = -p.x * sinY + p.z * cosY;

  // Rotate around X (vertical tilt/spin)
  const cosX = Math.cos(ax);
  const sinX = Math.sin(ax);
  const y2 = p.y * cosX - z1 * sinX;
  const z2 = p.y * sinX + z1 * cosX;

  return { x: x1, y: y2, z: z2 };
}

const SPHERE_NODES = buildFibonacciSphere(96);

export const InteractiveOrb3D: React.FC<{ size?: number }> = ({ size = 96 }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [hovered, setHovered] = useState(false);

  const stateRef = useRef({
    rotX: 0.35,
    rotY: 0.4,
    velX: 0.0035,
    velY: 0.009,
    lightX: -0.35,
    lightY: -0.35,
    targetLightX: -0.35,
    targetLightY: -0.35,
    lastPointer: null as { x: number; y: number } | null,
    pointerNorm: { x: 0, y: 0 },
    hoverMix: 0,
    hovered: false,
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
    const pad = 36; // space for outer glow and popped-out dots
    const total = size + pad * 2;
    canvas.width = total * dpr;
    canvas.height = total * dpr;
    canvas.style.width = `${total}px`;
    canvas.style.height = `${total}px`;

    let rafId = 0;

    const renderFrame = () => {
      const st = stateRef.current;
      const baseVelX = 0.0032;
      const baseVelY = 0.0085;

      if (!reducedMotion) {
        st.rotX += st.velX;
        st.rotY += st.velY;
        // Smooth damping back to gentle idle spin
        st.velX += (baseVelX - st.velX) * 0.045;
        st.velY += (baseVelY - st.velY) * 0.045;
        st.lightX += (st.targetLightX - st.lightX) * 0.12;
        st.lightY += (st.targetLightY - st.lightY) * 0.12;
        const targetHover = st.hovered ? 1 : 0;
        st.hoverMix += (targetHover - st.hoverMix) * 0.14;
      } else {
        st.hoverMix = st.hovered ? 1 : 0;
      }

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, total, total);

      const cx = total / 2;
      const cy = total / 2;
      const r = size / 2;
      const rotatedNodes = SPHERE_NODES.map((n) => rotatePoint(n, st.rotX, st.rotY));

      // Ambient outer emerald-teal aura
      const aura = ctx.createRadialGradient(cx, cy, r * 0.4, cx, cy, r + pad);
      aura.addColorStop(0, st.hovered ? 'rgba(45, 212, 191, 0.36)' : 'rgba(20, 184, 166, 0.25)');
      aura.addColorStop(0.55, 'rgba(16, 185, 129, 0.10)');
      aura.addColorStop(1, 'rgba(7, 15, 14, 0)');
      ctx.fillStyle = aura;
      ctx.beginPath();
      ctx.arc(cx, cy, r + pad, 0, Math.PI * 2);
      ctx.fill();

      // Back dots that pop slightly past the silhouette on hover (rendered behind sphere body)
      if (st.hoverMix > 0.03) {
        for (const p of rotatedNodes) {
          if (p.z < 0) {
            const depth = (p.z + 1) * 0.5;
            const popScale = 0.93 + st.hoverMix * 0.18;
            const px = cx + p.x * r * popScale;
            const py = cy + p.y * r * popScale;
            ctx.fillStyle = `rgba(94, 234, 212, ${(0.12 + depth * 0.18).toFixed(3)})`;
            ctx.beginPath();
            ctx.arc(px, py, 0.42 + depth * 0.35, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }

      // Clip inside sphere for body + 3D internal rings
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.clip();

      // 3D sphere shading gradient following light/cursor
      const lx = cx + st.lightX * r * 0.65;
      const ly = cy + st.lightY * r * 0.65;
      const bodyGrad = ctx.createRadialGradient(lx, ly, r * 0.08, cx, cy, r * 1.1);
      bodyGrad.addColorStop(0, 'rgba(236, 253, 245, 0.92)');
      bodyGrad.addColorStop(0.22, 'rgba(94, 234, 212, 0.72)');
      bodyGrad.addColorStop(0.55, 'rgba(13, 148, 136, 0.85)');
      bodyGrad.addColorStop(0.84, 'rgba(14, 116, 144, 0.94)');
      bodyGrad.addColorStop(1, 'rgba(4, 32, 34, 0.98)');
      ctx.fillStyle = bodyGrad;
      ctx.fillRect(cx - r, cy - r, r * 2, r * 2);

      // Subtle internal back-hemisphere dots when not hovering
      if (st.hoverMix <= 0.03) {
        for (const p of rotatedNodes) {
          if (p.z < 0) {
            const depth = (p.z + 1) * 0.5;
            ctx.fillStyle = `rgba(153, 246, 228, ${(0.08 + depth * 0.18).toFixed(3)})`;
            ctx.beginPath();
            ctx.arc(cx + p.x * r * 0.93, cy + p.y * r * 0.93, 0.42 + depth * 0.35, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }

      // Specular glass sheen & Fresnel rim shadow
      const rim = ctx.createRadialGradient(cx, cy, r * 0.68, cx, cy, r);
      rim.addColorStop(0, 'rgba(0, 0, 0, 0)');
      rim.addColorStop(0.84, 'rgba(6, 78, 59, 0.24)');
      rim.addColorStop(1, 'rgba(153, 246, 228, 0.45)');
      ctx.fillStyle = rim;
      ctx.fillRect(cx - r, cy - r, r * 2, r * 2);

      const glint = ctx.createRadialGradient(lx, ly, 1, lx, ly, r * 0.48);
      glint.addColorStop(0, 'rgba(255, 255, 255, 0.62)');
      glint.addColorStop(0.45, 'rgba(204, 251, 241, 0.16)');
      glint.addColorStop(1, 'rgba(255, 255, 255, 0)');
      ctx.fillStyle = glint;
      ctx.fillRect(cx - r, cy - r, r * 2, r * 2);

      ctx.restore();

      // Front hemisphere dots drawn AFTER sphere clip so they pop out in 3D on hover
      for (const p of rotatedNodes) {
        if (p.z >= 0) {
          const depth = p.z; // 0..1
          const dxCursor = p.x - st.pointerNorm.x;
          const dyCursor = p.y - st.pointerNorm.y;
          const distCursor = Math.sqrt(dxCursor * dxCursor + dyCursor * dyCursor);
          const proximity = Math.max(0, 1 - distCursor / 1.25);

          const baseScale = 0.93;
          const popScale = baseScale + st.hoverMix * (0.20 + proximity * 0.16);
          const px = cx + p.x * r * popScale;
          const py = cy + p.y * r * popScale;

          const dotRadius = 0.55 + depth * 0.72 + st.hoverMix * (0.18 + proximity * 0.22);
          ctx.fillStyle = `rgba(236, 253, 245, ${(0.34 + depth * 0.62).toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(px, py, dotRadius, 0, Math.PI * 2);
          ctx.fill();
        }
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

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const nx = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    const ny = ((e.clientY - rect.top) / rect.height) * 2 - 1;
    const st = stateRef.current;

    st.pointerNorm = { x: nx, y: ny };
    st.targetLightX = Math.max(-0.7, Math.min(0.7, nx * 0.65));
    st.targetLightY = Math.max(-0.7, Math.min(0.7, ny * 0.65));

    if (st.lastPointer) {
      const dx = e.clientX - st.lastPointer.x;
      const dy = e.clientY - st.lastPointer.y;
      // Impart 3D rotational torque matching cursor movement direction
      st.velY = Math.max(-0.18, Math.min(0.18, st.velY + dx * 0.0055));
      st.velX = Math.max(-0.18, Math.min(0.18, st.velX - dy * 0.0055));
    }
    st.lastPointer = { x: e.clientX, y: e.clientY };
  };

  const handlePointerLeave = () => {
    setHovered(false);
    const st = stateRef.current;
    st.lastPointer = null;
    st.pointerNorm = { x: 0, y: 0 };
    st.targetLightX = -0.35;
    st.targetLightY = -0.35;
  };

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    const st = stateRef.current;
    st.velY = Math.max(-0.22, Math.min(0.22, st.velY + (e.deltaX || e.deltaY) * 0.0008));
    st.velX = Math.max(-0.22, Math.min(0.22, st.velX + e.deltaY * 0.0005));
  };

  return (
    <div
      onPointerEnter={() => setHovered(true)}
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
      onWheel={handleWheel}
      onClick={() => {
        const st = stateRef.current;
        st.velY += 0.09;
        st.velX += 0.035;
      }}
      title="Move cursor or scroll over the orb to spin"
      className={`relative inline-flex items-center justify-center cursor-grab active:cursor-grabbing select-none transition-transform duration-300 ${
        hovered ? 'scale-105' : 'scale-100'
      }`}
      aria-hidden="true"
    >
      <canvas ref={canvasRef} className="block pointer-events-none" />
    </div>
  );
};
