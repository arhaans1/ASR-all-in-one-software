"use client";

import { encodeSignature, SIGNATURE_HEIGHT, SIGNATURE_WIDTH, signaturePath } from "@asr/core/form-signature";
import { useEffect, useRef } from "react";

type Point = { x: number; y: number };

/**
 * Draw-to-sign box for a form's signature field. Strokes are kept in a 600 x 200 box and sent as
 * vector data (no image or file). "Clear" starts again.
 */
export function SignaturePad({ id, value, invalid, describedBy, onChange }: { id: string; value: string; invalid: boolean; describedBy?: string; onChange: (v: string) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const strokes = useRef<Point[][]>([]);
  const drawing = useRef(false);

  const redraw = () => {
    const c = canvas.current;
    const ctx = c?.getContext("2d");
    if (!c || !ctx) return;
    const scale = c.width / SIGNATURE_WIDTH;
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.lineWidth = 2.5 * scale;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = "#111827";
    for (const s of strokes.current) {
      ctx.beginPath();
      s.forEach((p, i) => (i ? ctx.lineTo(p.x * scale, p.y * scale) : ctx.moveTo(p.x * scale, p.y * scale)));
      if (s.length === 1) ctx.lineTo(s[0]!.x * scale + 0.1, s[0]!.y * scale);
      ctx.stroke();
    }
  };

  // Sharp on high-density screens: the canvas draws at device pixels.
  useEffect(() => {
    const c = canvas.current;
    if (!c) return;
    const size = () => {
      const w = c.clientWidth || SIGNATURE_WIDTH;
      const dpr = Math.min(window.devicePixelRatio || 1, 3);
      c.width = Math.round(w * dpr);
      c.height = Math.round(w * dpr * (SIGNATURE_HEIGHT / SIGNATURE_WIDTH));
      redraw();
    };
    size();
    window.addEventListener("resize", size);
    return () => window.removeEventListener("resize", size);
  }, []);

  // Cleared from outside (the form was reset): forget the strokes.
  useEffect(() => {
    if (!value && strokes.current.length) {
      strokes.current = [];
      redraw();
    }
  }, [value]);

  const at = (e: React.PointerEvent<HTMLCanvasElement>): Point => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * SIGNATURE_WIDTH, y: ((e.clientY - r.top) / r.height) * SIGNATURE_HEIGHT };
  };
  const finish = () => {
    if (!drawing.current) return;
    drawing.current = false;
    onChange(encodeSignature(strokes.current) ?? "");
  };

  return (
    <div>
      <canvas
        ref={canvas}
        id={id}
        role="img"
        aria-label="Signature box: draw your signature with your finger or mouse"
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        tabIndex={0}
        className={`block w-full touch-none rounded-xl border bg-white ${invalid ? "border-red-500" : "border-black/15"}`}
        style={{ aspectRatio: `${SIGNATURE_WIDTH} / ${SIGNATURE_HEIGHT}` }}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          drawing.current = true;
          strokes.current.push([at(e)]);
          redraw();
        }}
        onPointerMove={(e) => {
          if (!drawing.current) return;
          strokes.current[strokes.current.length - 1]!.push(at(e));
          redraw();
        }}
        onPointerUp={finish}
        onPointerCancel={finish}
      />
      <div className="mt-1 flex items-center justify-between text-xs opacity-70">
        <span>{signaturePath(value) ? "Signed" : "Sign above with your finger or mouse"}</span>
        <button
          type="button"
          className="rounded-md px-2 py-0.5 font-medium underline-offset-2 hover:underline"
          onClick={() => {
            strokes.current = [];
            redraw();
            onChange("");
          }}
        >
          Clear
        </button>
      </div>
    </div>
  );
}
