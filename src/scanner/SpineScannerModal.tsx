import React, { useState, useRef, useEffect, useCallback } from 'react';
import { audioManager } from '../audio/SoundSystem';

export interface SpineCropBounds {
  x: number; // 0..1
  y: number; // 0..1
  w: number; // 0..1
  h: number; // 0..1
}

// Auto-estimates the vertical spine strip bounds inside a photo using horizontal luminance-gradient energy
function detectAutoSpineStrip(canvas: HTMLCanvasElement): SpineCropBounds {
  const w = canvas.width;
  const h = canvas.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx || w < 40 || h < 40) {
    return { x: 0.34, y: 0.06, w: 0.32, h: 0.88 };
  }

  const data = ctx.getImageData(0, 0, w, h).data;
  const colGrad = new Float32Array(w);
  const yStart = Math.floor(h * 0.15);
  const yEnd = Math.floor(h * 0.85);

  for (let y = yStart; y < yEnd; y += 3) {
    const row = y * w * 4;
    for (let x = 2; x < w - 2; x++) {
      const iL = row + (x - 1) * 4;
      const iR = row + (x + 1) * 4;
      const dr = Math.abs(data[iR] - data[iL]);
      const dg = Math.abs(data[iR + 1] - data[iL + 1]);
      const db = Math.abs(data[iR + 2] - data[iL + 2]);
      colGrad[x] += dr + dg + db;
    }
  }

  // Smooth column gradient profile
  const smooth = new Float32Array(w);
  const rad = Math.max(2, Math.round(w * 0.012));
  for (let x = rad; x < w - rad; x++) {
    let s = 0;
    for (let k = -rad; k <= rad; k++) s += colGrad[x + k];
    smooth[x] = s / (rad * 2 + 1);
  }

  // Search strongest left spine edge in [12%..46%] and strongest right spine edge in [54%..88%]
  const leftMin = Math.floor(w * 0.12);
  const leftMax = Math.floor(w * 0.46);
  let bestL = Math.floor(w * 0.35);
  let bestLVal = -1;
  for (let x = leftMin; x <= leftMax; x++) {
    if (smooth[x] > bestLVal) {
      bestLVal = smooth[x];
      bestL = x;
    }
  }

  const rightMin = Math.floor(w * 0.54);
  const rightMax = Math.floor(w * 0.88);
  let bestR = Math.floor(w * 0.65);
  let bestRVal = -1;
  for (let x = rightMin; x <= rightMax; x++) {
    if (smooth[x] > bestRVal) {
      bestRVal = smooth[x];
      bestR = x;
    }
  }

  const normX = Math.max(0.05, Math.min(0.46, bestL / w));
  const normRight = Math.max(normX + 0.08, Math.min(0.95, bestR / w));

  // Also detect vertical top/bottom bounds inside the detected horizontal spine strip so full-height spines aren't cut off
  const xMid0 = Math.max(2, Math.floor(normX * w));
  const xMid1 = Math.min(w - 2, Math.ceil(normRight * w));
  const rowEnergy = new Float32Array(h);
  for (let y = 2; y < h - 2; y++) {
    const rAbove = (y - 1) * w * 4;
    const rBelow = (y + 1) * w * 4;
    let sum = 0;
    for (let x = xMid0; x <= xMid1; x += 2) {
      const o = x * 4;
      sum +=
        Math.abs(data[rBelow + o] - data[rAbove + o]) +
        Math.abs(data[rBelow + o + 1] - data[rAbove + o + 1]) +
        Math.abs(data[rBelow + o + 2] - data[rAbove + o + 2]);
    }
    rowEnergy[y] = sum;
  }

  let bestTop = Math.floor(h * 0.015);
  let bestTopVal = 0;
  for (let y = 2; y < Math.floor(h * 0.16); y++) {
    if (rowEnergy[y] > bestTopVal) {
      bestTopVal = rowEnergy[y];
      bestTop = y;
    }
  }
  let bestBot = Math.floor(h * 0.985);
  let bestBotVal = 0;
  for (let y = Math.floor(h * 0.84); y < h - 2; y++) {
    if (rowEnergy[y] > bestBotVal) {
      bestBotVal = rowEnergy[y];
      bestBot = y;
    }
  }

  const meanMidEnergy =
    rowEnergy.slice(Math.floor(h * 0.25), Math.floor(h * 0.75)).reduce((a, b) => a + b, 0) /
    Math.max(1, Math.floor(h * 0.5));
  const normTop = bestTopVal > meanMidEnergy * 2.1 ? Math.max(0.005, bestTop / h) : 0.012;
  const normBot = bestBotVal > meanMidEnergy * 2.1 ? Math.min(0.995, bestBot / h) : 0.988;

  return {
    x: normX,
    y: normTop,
    w: normRight - normX,
    h: Math.max(0.5, normBot - normTop)
  };
}

export function SpineScannerModal({
  isOpen,
  initialPhotoFile,
  onCancel,
  onConfirmSpine
}: {
  isOpen: boolean;
  initialPhotoFile?: File | null;
  onCancel: () => void;
  onConfirmSpine: (spineDataUrl: string, dominantColor: string) => void;
}) {
  const [rotatedPreviewUrl, setRotatedPreviewUrl] = useState<string | null>(null);
  const [quarterTurns, setQuarterTurns] = useState(0);
  const [rawDataUrl, setRawDataUrl] = useState<string | null>(null);
  const [crop, setCrop] = useState<SpineCropBounds>({ x: 0.35, y: 0.05, w: 0.30, h: 0.90 });

  const fileInputRef = useRef<HTMLInputElement>(null!);
  const sourceCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement>(null!);
  const dragModeRef = useRef<'left' | 'right' | 'top' | 'bottom' | 'move' | null>(null);
  const dragStartRef = useRef<{ x: number; y: number; crop: SpineCropBounds }>({
    x: 0,
    y: 0,
    crop: { x: 0.35, y: 0.05, w: 0.30, h: 0.90 }
  });

  const buildOrientedCanvas = useCallback((srcUrl: string, turns: number) => {
    const img = new Image();
    img.onload = () => {
      const natW = img.naturalWidth || img.width;
      const natH = img.naturalHeight || img.height;
      const maxDim = 2200;
      const scale = Math.min(1, maxDim / Math.max(natW, natH));
      const dw = Math.max(40, Math.round(natW * scale));
      const dh = Math.max(40, Math.round(natH * scale));

      const cv = document.createElement('canvas');
      const odd = turns % 2 !== 0;
      cv.width = odd ? dh : dw;
      cv.height = odd ? dw : dh;

      const ctx = cv.getContext('2d', { willReadFrequently: true })!;
      if (turns % 4 === 0) {
        ctx.drawImage(img, 0, 0, dw, dh);
      } else {
        ctx.save();
        ctx.translate(cv.width / 2, cv.height / 2);
        ctx.rotate(((turns % 4) * Math.PI) / 2);
        ctx.drawImage(img, -dw / 2, -dh / 2, dw, dh);
        ctx.restore();
      }

      sourceCanvasRef.current = cv;
      setRotatedPreviewUrl(cv.toDataURL('image/jpeg', 0.88));
      setCrop(detectAutoSpineStrip(cv));
    };
    img.src = srcUrl;
  }, []);

  // Load initialPhotoFile if passed directly
  useEffect(() => {
    if (!isOpen || !initialPhotoFile) return;
    const fr = new FileReader();
    fr.onload = () => {
      const url = String(fr.result);
      // Auto-rotate 90° if photo is wide landscape (user photographed horizontal book spine!)
      const probe = new Image();
      probe.onload = () => {
        const autoTurns = (probe.naturalWidth || probe.width) > (probe.naturalHeight || probe.height) * 1.15 ? 1 : 0;
        setRawDataUrl(url);
        setQuarterTurns(autoTurns);
        buildOrientedCanvas(url, autoTurns);
      };
      probe.src = url;
    };
    fr.readAsDataURL(initialPhotoFile);
  }, [isOpen, initialPhotoFile, buildOrientedCanvas]);

  const handleFileChosen = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const fr = new FileReader();
    fr.onload = () => {
      const url = String(fr.result);
      const probe = new Image();
      probe.onload = () => {
        const autoTurns = (probe.naturalWidth || probe.width) > (probe.naturalHeight || probe.height) * 1.15 ? 1 : 0;
        setRawDataUrl(url);
        setQuarterTurns(autoTurns);
        buildOrientedCanvas(url, autoTurns);
      };
      probe.src = url;
    };
    fr.readAsDataURL(file);
  };

  const handleRotate = () => {
    if (!rawDataUrl) return;
    audioManager.playButtonHum();
    const nextTurns = (quarterTurns + 1) % 4;
    setQuarterTurns(nextTurns);
    buildOrientedCanvas(rawDataUrl, nextTurns);
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!dragModeRef.current || !containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    if (rect.width < 20 || rect.height < 20) return;

    const dx = (e.clientX - dragStartRef.current.x) / rect.width;
    const dy = (e.clientY - dragStartRef.current.y) / rect.height;
    const c0 = dragStartRef.current.crop;

    if (dragModeRef.current === 'move') {
      setCrop({
        ...c0,
        x: Math.max(0, Math.min(1 - c0.w, c0.x + dx)),
        y: Math.max(0, Math.min(1 - c0.h, c0.y + dy))
      });
    } else if (dragModeRef.current === 'left') {
      const nx = Math.max(0, Math.min(c0.x + c0.w - 0.05, c0.x + dx));
      setCrop({ ...c0, x: nx, w: c0.x + c0.w - nx });
    } else if (dragModeRef.current === 'right') {
      const nw = Math.max(0.05, Math.min(1 - c0.x, c0.w + dx));
      setCrop({ ...c0, w: nw });
    } else if (dragModeRef.current === 'top') {
      const ny = Math.max(0, Math.min(c0.y + c0.h - 0.15, c0.y + dy));
      setCrop({ ...c0, y: ny, h: c0.y + c0.h - ny });
    } else if (dragModeRef.current === 'bottom') {
      const nh = Math.max(0.15, Math.min(1 - c0.y, c0.h + dy));
      setCrop({ ...c0, h: nh });
    }
  };

  const handleSaveSpine = () => {
    const srcCv = sourceCanvasRef.current;
    if (!srcCv) return;
    audioManager.playScanSuccess();

    const sx = Math.round(crop.x * srcCv.width);
    const sy = Math.round(crop.y * srcCv.height);
    const sw = Math.max(16, Math.round(crop.w * srcCv.width));
    const sh = Math.max(32, Math.round(crop.h * srcCv.height));

    // Output high-DPI vertical spine texture (384 x 1536) for razor-sharp Retina 3D shelf rendering
    const outW = 384;
    const outH = 1536;
    const outCv = document.createElement('canvas');
    outCv.width = outW;
    outCv.height = outH;
    const ctx = outCv.getContext('2d', { willReadFrequently: true })!;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(srcCv, sx, sy, sw, sh, 0, 0, outW, outH);

    // Extract average spine color so top/bottom board trim matches seamlessly
    const sample = ctx.getImageData(32, 90, outW - 64, outH - 180).data;
    let rS = 0, gS = 0, bS = 0, cnt = 0;
    for (let i = 0; i < sample.length; i += 48) {
      rS += sample[i];
      gS += sample[i + 1];
      bS += sample[i + 2];
      cnt++;
    }
    const rAvg = cnt > 0 ? Math.round(rS / cnt) : 61;
    const gAvg = cnt > 0 ? Math.round(gS / cnt) : 48;
    const bAvg = cnt > 0 ? Math.round(bS / cnt) : 40;
    const domHex = `#${((1 << 24) + (rAvg << 16) + (gAvg << 8) + bAvg).toString(16).slice(1)}`;

    // Add subtle 3D spine edge shading so the photographed spine blends physically into the 3D mesh
    const edgeGrad = ctx.createLinearGradient(0, 0, outW, 0);
    edgeGrad.addColorStop(0, 'rgba(0,0,0,0.26)');
    edgeGrad.addColorStop(0.09, 'rgba(0,0,0,0.0)');
    edgeGrad.addColorStop(0.91, 'rgba(0,0,0,0.0)');
    edgeGrad.addColorStop(1, 'rgba(0,0,0,0.28)');
    ctx.fillStyle = edgeGrad;
    ctx.fillRect(0, 0, outW, outH);

    const dataUrl = outCv.toDataURL('image/jpeg', 0.92);
    onConfirmSpine(dataUrl, domHex);
  };

  if (!isOpen) return null;

  return (
    <div
      onPointerDown={(e) => e.stopPropagation()}
      style={{
        position: 'fixed',
        top: 0,
        left: 0,
        right: 0,
        height: 'var(--app-height, 100dvh)',
        background: 'rgba(8, 6, 5, 0.82)',
        backdropFilter: 'blur(16px)',
        display: 'flex',
        justifyContent: 'center',
        alignItems: 'center',
        zIndex: 1150,
        padding: 16
      }}
    >
      <div
        style={{
          background: 'rgba(22, 19, 17, 0.97)',
          border: '1px solid rgba(255, 248, 240, 0.16)',
          borderRadius: 24,
          padding: '18px 20px',
          width: '100%',
          maxWidth: 400,
          color: '#f5f0e8',
          boxShadow: '0 28px 64px rgba(0,0,0,0.85)',
          display: 'flex',
          flexDirection: 'column',
          gap: 12
        }}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          capture="environment"
          onChange={handleFileChosen}
          style={{ display: 'none' }}
        />

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span style={{ fontSize: 16, fontWeight: 700 }}>Scan Book Spine</span>
          <button
            onClick={onCancel}
            style={{
              background: 'rgba(255, 248, 240, 0.08)',
              border: '1px solid rgba(255, 248, 240, 0.15)',
              color: '#bfb6ab',
              width: 30,
              height: 30,
              borderRadius: '50%',
              cursor: 'pointer'
            }}
          >
            ✕
          </button>
        </div>

        {!rotatedPreviewUrl ? (
          <div
            style={{
              padding: '28px 16px',
              textAlign: 'center',
              background: 'rgba(255, 248, 240, 0.03)',
              border: '1px dashed rgba(255, 248, 240, 0.16)',
              borderRadius: 16,
              display: 'flex',
              flexDirection: 'column',
              gap: 12,
              alignItems: 'center'
            }}
          >
            <div style={{ fontSize: 13, color: '#a89f94', lineHeight: 1.45 }}>
              Take a vertical photo of the book’s spine so its real texture appears on your 3D shelf.
            </div>
            <button
              onClick={() => fileInputRef.current?.click()}
              style={{
                padding: '10px 18px',
                borderRadius: 12,
                background: 'rgba(132, 169, 140, 0.24)',
                border: '1px solid rgba(132, 169, 140, 0.48)',
                color: '#e2f0e5',
                fontWeight: 600,
                fontSize: 13.5,
                cursor: 'pointer'
              }}
            >
              📷 Take / Choose Spine Photo
            </button>
          </div>
        ) : (
          <>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontSize: 11.5, color: '#a89f94' }}>
                Align frame tightly around the spine
              </span>
              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  type="button"
                  onClick={handleRotate}
                  style={{
                    padding: '4px 10px',
                    borderRadius: 8,
                    background: 'rgba(255, 248, 240, 0.08)',
                    border: '1px solid rgba(255, 248, 240, 0.16)',
                    color: '#f5f0e8',
                    fontSize: 11.5,
                    cursor: 'pointer'
                  }}
                >
                  ↻ Rotate
                </button>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  style={{
                    padding: '4px 10px',
                    borderRadius: 8,
                    background: 'rgba(255, 248, 240, 0.08)',
                    border: '1px solid rgba(255, 248, 240, 0.16)',
                    color: '#bfb6ab',
                    fontSize: 11.5,
                    cursor: 'pointer'
                  }}
                >
                  Retake
                </button>
              </div>
            </div>

            {/* Interactive Spine Strip Cropper */}
            <div
              style={{
                background: '#0b0908',
                borderRadius: 14,
                padding: 8,
                display: 'flex',
                justifyContent: 'center',
                alignItems: 'center'
              }}
            >
              <div
                ref={containerRef}
                onPointerMove={handlePointerMove}
                onPointerUp={() => {
                  dragModeRef.current = null;
                }}
                onPointerLeave={() => {
                  dragModeRef.current = null;
                }}
                style={{
                  position: 'relative',
                  display: 'inline-block',
                  maxHeight: 310,
                  overflow: 'hidden',
                  borderRadius: 8,
                  touchAction: 'none',
                  userSelect: 'none'
                }}
              >
                <img
                  src={rotatedPreviewUrl}
                  alt="Spine Preview"
                  style={{
                    display: 'block',
                    maxWidth: '100%',
                    maxHeight: 310,
                    pointerEvents: 'none'
                  }}
                />

                {/* Crop Window */}
                <div
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    dragModeRef.current = 'move';
                    dragStartRef.current = { x: e.clientX, y: e.clientY, crop: { ...crop } };
                  }}
                  style={{
                    position: 'absolute',
                    left: `${crop.x * 100}%`,
                    top: `${crop.y * 100}%`,
                    width: `${crop.w * 100}%`,
                    height: `${crop.h * 100}%`,
                    border: '2px solid #9ec7a7',
                    boxShadow: '0 0 0 9999px rgba(0, 0, 0, 0.62)',
                    cursor: 'move',
                    boxSizing: 'border-box'
                  }}
                >
                  {/* Left Edge Handle */}
                  <div
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      dragModeRef.current = 'left';
                      dragStartRef.current = { x: e.clientX, y: e.clientY, crop: { ...crop } };
                    }}
                    style={{
                      position: 'absolute',
                      left: -10,
                      top: '50%',
                      transform: 'translateY(-50%)',
                      width: 18,
                      height: 44,
                      borderRadius: 99,
                      background: '#9ec7a7',
                      border: '2px solid #161311',
                      cursor: 'ew-resize'
                    }}
                  />
                  {/* Right Edge Handle */}
                  <div
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      dragModeRef.current = 'right';
                      dragStartRef.current = { x: e.clientX, y: e.clientY, crop: { ...crop } };
                    }}
                    style={{
                      position: 'absolute',
                      right: -10,
                      top: '50%',
                      transform: 'translateY(-50%)',
                      width: 18,
                      height: 44,
                      borderRadius: 99,
                      background: '#9ec7a7',
                      border: '2px solid #161311',
                      cursor: 'ew-resize'
                    }}
                  />
                  {/* Top Edge Handle */}
                  <div
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      dragModeRef.current = 'top';
                      dragStartRef.current = { x: e.clientX, y: e.clientY, crop: { ...crop } };
                    }}
                    style={{
                      position: 'absolute',
                      top: -9,
                      left: '50%',
                      transform: 'translateX(-50%)',
                      width: 34,
                      height: 16,
                      borderRadius: 99,
                      background: '#9ec7a7',
                      border: '2px solid #161311',
                      cursor: 'ns-resize'
                    }}
                  />
                  {/* Bottom Edge Handle */}
                  <div
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      dragModeRef.current = 'bottom';
                      dragStartRef.current = { x: e.clientX, y: e.clientY, crop: { ...crop } };
                    }}
                    style={{
                      position: 'absolute',
                      bottom: -9,
                      left: '50%',
                      transform: 'translateX(-50%)',
                      width: 34,
                      height: 16,
                      borderRadius: 99,
                      background: '#9ec7a7',
                      border: '2px solid #161311',
                      cursor: 'ns-resize'
                    }}
                  />
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={handleSaveSpine}
              style={{
                width: '100%',
                padding: '11px 14px',
                borderRadius: 13,
                background: 'rgba(132, 169, 140, 0.28)',
                border: '1px solid rgba(132, 169, 140, 0.55)',
                color: '#eaf4ec',
                fontWeight: 600,
                fontSize: 13.5,
                cursor: 'pointer'
              }}
            >
              ✓ Apply Spine to Book
            </button>
          </>
        )}
      </div>
    </div>
  );
}
