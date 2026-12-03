import React, { useEffect, useRef, useState } from 'react';
import { deleteDoc, doc, serverTimestamp, setDoc } from 'firebase/firestore';
import { db } from '../firebase';
import { handleFirestoreError, OperationType } from '../utils/firestoreError';
import { compressImageFile, formatCertifiedTimestamp } from '../utils/beritaAcara';
import toast from 'react-hot-toast';
import { Check, Eraser, Loader2, PenTool, ShieldCheck, Trash2, Upload, X } from 'lucide-react';

interface DigitalSignatureModalProps {
  isOpen: boolean;
  onClose: () => void;
  userUid: string;
  userEmail: string;
  userName: string;
  currentSignature: string | null;
  onSaved?: (signatureDataUrl: string | null) => void;
  onApplyAndSign?: (signatureDataUrl: string) => Promise<void>;
  applyButtonLabel?: string;
}

async function removeLightBackgroundToPng(file: File): Promise<string> {
  const rawUrl = await compressImageFile(file, {
    maxWidth: 600,
    quality: 0.92,
    preserveTransparency: true,
  });

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Gagal memproses gambar tanda tangan.'));
    image.src = rawUrl;
  });

  const canvas = document.createElement('canvas');
  canvas.width = img.width;
  canvas.height = img.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return rawUrl;

  ctx.drawImage(img, 0, 0);
  const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const data = imageData.data;

  // Convert near-white background pixels to transparent while preserving ink anti-aliasing
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const a = data[i + 3];
    if (a === 0) continue;
    const minChannel = Math.min(r, g, b);
    const maxChannel = Math.max(r, g, b);
    if (minChannel > 235 && maxChannel - minChannel < 22) {
      data[i + 3] = 0;
    } else if (minChannel > 205 && maxChannel - minChannel < 22) {
      const fade = Math.max(0, Math.min(1, (235 - minChannel) / 30));
      data[i + 3] = Math.round(a * fade);
    }
  }

  ctx.putImageData(imageData, 0, 0);
  return canvas.toDataURL('image/png');
}

function trimCanvasToPng(sourceCanvas: HTMLCanvasElement): string | null {
  const ctx = sourceCanvas.getContext('2d');
  if (!ctx) return null;

  const { width, height } = sourceCanvas;
  const pixels = ctx.getImageData(0, 0, width, height).data;

  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const alpha = pixels[(y * width + x) * 4 + 3];
      if (alpha > 8) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) return null;

  const pad = 12;
  const sx = Math.max(0, minX - pad);
  const sy = Math.max(0, minY - pad);
  const sw = Math.min(width - sx, maxX - minX + 1 + pad * 2);
  const sh = Math.min(height - sy, maxY - minY + 1 + pad * 2);

  const outCanvas = document.createElement('canvas');
  const scale = sw > 520 ? 520 / sw : 1;
  outCanvas.width = Math.max(1, Math.round(sw * scale));
  outCanvas.height = Math.max(1, Math.round(sh * scale));

  const outCtx = outCanvas.getContext('2d');
  if (!outCtx) return null;
  outCtx.drawImage(sourceCanvas, sx, sy, sw, sh, 0, 0, outCanvas.width, outCanvas.height);
  return outCanvas.toDataURL('image/png');
}

async function renderAdjustedSignatureToPng(
  rawDataUrl: string,
  scalePct: number,
  offsetX: number,
  offsetY: number
): Promise<string> {
  if (scalePct === 100 && offsetX === 0 && offsetY === 0) {
    return rawDataUrl;
  }

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Gagal memproses posisi gambar tanda tangan.'));
    image.src = rawDataUrl;
  });

  // 3x resolution of the 140x42 preview stamp box
  const frameW = 420;
  const frameH = 126;
  const outCanvas = document.createElement('canvas');
  outCanvas.width = frameW;
  outCanvas.height = frameH;
  const ctx = outCanvas.getContext('2d');
  if (!ctx) return rawDataUrl;

  const fitScale = Math.min(frameW / Math.max(1, img.width), frameH / Math.max(1, img.height));
  const factor = Math.min(1.6, Math.max(0.5, scalePct / 100));
  const drawW = img.width * fitScale * factor;
  const drawH = img.height * fitScale * factor;
  const drawX = (frameW - drawW) / 2 + offsetX * 3;
  const drawY = (frameH - drawH) / 2 + offsetY * 3;

  ctx.drawImage(img, drawX, drawY, drawW, drawH);
  return outCanvas.toDataURL('image/png');
}

export default function DigitalSignatureModal({
  isOpen,
  onClose,
  userUid,
  userEmail,
  userName,
  currentSignature,
  onSaved,
  onApplyAndSign,
  applyButtonLabel,
}: DigitalSignatureModalProps) {
  const [tab, setTab] = useState<'draw' | 'upload'>('draw');
  const [penColor, setPenColor] = useState<'#0F172A' | '#1E3A8A'>('#0F172A');
  const [hasDrawn, setHasDrawn] = useState(false);
  const [drawnPreview, setDrawnPreview] = useState<string | null>(null);
  const [uploadedPreview, setUploadedPreview] = useState<string | null>(currentSignature);
  const [removeWhiteBg, setRemoveWhiteBg] = useState(true);
  const [sigScale, setSigScale] = useState(100);
  const [sigOffsetX, setSigOffsetX] = useState(0);
  const [sigOffsetY, setSigOffsetY] = useState(0);
  const [isSaving, setIsSaving] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const isDrawingRef = useRef(false);
  const lastPointRef = useRef<{ x: number; y: number } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    setUploadedPreview(currentSignature);
    setHasDrawn(false);
    setDrawnPreview(null);
    setSigScale(100);
    setSigOffsetX(0);
    setSigOffsetY(0);
    setTab('draw');
  }, [isOpen, currentSignature]);

  useEffect(() => {
    if (!isOpen || tab !== 'draw') return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  }, [isOpen, tab]);

  if (!isOpen) return null;

  const getCanvasPoint = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    return {
      x: (e.clientX - rect.left) * scaleX,
      y: (e.clientY - rect.top) * scaleY,
    };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.setPointerCapture(e.pointerId);
    const pt = getCanvasPoint(e);
    isDrawingRef.current = true;
    lastPointRef.current = pt;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.fillStyle = penColor;
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, 1.8, 0, Math.PI * 2);
    ctx.fill();
    setHasDrawn(true);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!isDrawingRef.current || !lastPointRef.current) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const pt = getCanvasPoint(e);
    ctx.strokeStyle = penColor;
    ctx.lineWidth = 3.4;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    ctx.beginPath();
    ctx.moveTo(lastPointRef.current.x, lastPointRef.current.y);
    ctx.lineTo(pt.x, pt.y);
    ctx.stroke();

    lastPointRef.current = pt;
  };

  const handlePointerUp = () => {
    if (isDrawingRef.current && canvasRef.current) {
      const liveTrimmed = trimCanvasToPng(canvasRef.current);
      if (liveTrimmed) setDrawnPreview(liveTrimmed);
    }
    isDrawingRef.current = false;
    lastPointRef.current = null;
  };

  const clearCanvas = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    setHasDrawn(false);
    setDrawnPreview(null);
    setSigScale(100);
    setSigOffsetX(0);
    setSigOffsetY(0);
  };

  const handleFileUpload = async (file: File | undefined) => {
    if (!file) return;
    try {
      const processed = removeWhiteBg
        ? await removeLightBackgroundToPng(file)
        : await compressImageFile(file, {
            maxWidth: 520,
            quality: 0.92,
            preserveTransparency: true,
          });
      setUploadedPreview(processed);
      setSigScale(100);
      setSigOffsetX(0);
      setSigOffsetY(0);
    } catch (err: any) {
      toast.error(err?.message || 'Gagal membaca gambar tanda tangan.');
    }
  };

  const getSelectedSignatureDataUrl = (): string | null => {
    if (tab === 'draw') {
      if (!hasDrawn && currentSignature) return currentSignature;
      if (!canvasRef.current || !hasDrawn) return null;
      return trimCanvasToPng(canvasRef.current);
    }
    return uploadedPreview;
  };

  const handleSave = async () => {
    const rawDataUrl = getSelectedSignatureDataUrl();
    if (!rawDataUrl) {
      toast.error('Silakan gambar atau unggah tanda tangan Anda terlebih dahulu.');
      return;
    }
    if (!userUid) {
      toast.error('Sesi login tidak ditemukan.');
      return;
    }

    setIsSaving(true);
    try {
      const dataUrl = await renderAdjustedSignatureToPng(
        rawDataUrl,
        sigScale,
        sigOffsetX,
        sigOffsetY
      );

      if (dataUrl.length > 290_000) {
        toast.error('Ukuran gambar tanda tangan terlalu besar. Gunakan gambar yang lebih sederhana.');
        setIsSaving(false);
        return;
      }
      try {
        await setDoc(doc(db, 'user_signatures', userUid), {
          uid: userUid,
          email: userEmail,
          user_name: userName,
          signature_image: dataUrl,
          updated_at: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, `user_signatures/${userUid}`);
      }

      onSaved?.(dataUrl);

      if (onApplyAndSign) {
        await onApplyAndSign(dataUrl);
      } else {
        toast.success('Tanda tangan digital berhasil disimpan.');
      }
      onClose();
    } catch (err: any) {
      console.error('Failed to save digital signature:', err);
      toast.error(err?.message || 'Gagal menyimpan tanda tangan digital.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleDeleteSaved = async () => {
    if (!userUid || !currentSignature) return;
    setIsDeleting(true);
    try {
      try {
        await deleteDoc(doc(db, 'user_signatures', userUid));
      } catch (err) {
        handleFirestoreError(err, OperationType.DELETE, `user_signatures/${userUid}`);
      }
      setUploadedPreview(null);
      clearCanvas();
      onSaved?.(null);
      toast.success('Tanda tangan digital tersimpan dihapus.');
    } catch (err: any) {
      toast.error(err?.message || 'Gagal menghapus tanda tangan digital.');
    } finally {
      setIsDeleting(false);
    }
  };

  const previewImg =
    tab === 'upload'
      ? uploadedPreview
      : hasDrawn
      ? drawnPreview
      : currentSignature;

  return (
    <div className="no-print fixed inset-0 z-[220] flex items-center justify-center bg-black/55 p-4">
      <div className="bg-[var(--bg-surface)] border border-[var(--border-color)] rounded-xl max-w-lg w-full shadow-2xl overflow-hidden flex flex-col max-h-[92vh]">
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-[var(--border-color)] flex items-center justify-between bg-[var(--bg-secondary)]">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-emerald-500/15 text-emerald-600 flex items-center justify-center">
              <ShieldCheck className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-[var(--text-primary)]">
                Tanda Tangan Digital (ICSystem Certified)
              </h3>
              <p className="text-[11px] text-[var(--text-muted)]">
                {userName} ({userEmail})
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)] rounded"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto space-y-4">
          {/* Tabs */}
          <div className="grid grid-cols-2 gap-2 p-1 rounded-lg bg-[var(--bg-secondary)] border border-[var(--border-color)]">
            <button
              type="button"
              onClick={() => setTab('draw')}
              className={`py-1.5 px-3 rounded-md text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors ${
                tab === 'draw'
                  ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-sm'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              <PenTool className="w-3.5 h-3.5" /> Gambar Langsung
            </button>
            <button
              type="button"
              onClick={() => setTab('upload')}
              className={`py-1.5 px-3 rounded-md text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors ${
                tab === 'upload'
                  ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-sm'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              <Upload className="w-3.5 h-3.5" /> Unggah Gambar TTD
            </button>
          </div>

          {tab === 'draw' ? (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between text-xs">
                <div className="flex items-center gap-2">
                  <span className="text-[var(--text-secondary)] font-medium">Warna Tinta:</span>
                  <button
                    type="button"
                    onClick={() => setPenColor('#0F172A')}
                    className={`w-5 h-5 rounded-full bg-[#0F172A] border-2 ${
                      penColor === '#0F172A' ? 'border-blue-500 scale-110' : 'border-transparent'
                    }`}
                    title="Hitam"
                  />
                  <button
                    type="button"
                    onClick={() => setPenColor('#1E3A8A')}
                    className={`w-5 h-5 rounded-full bg-[#1E3A8A] border-2 ${
                      penColor === '#1E3A8A' ? 'border-blue-500 scale-110' : 'border-transparent'
                    }`}
                    title="Biru Tua"
                  />
                </div>
                <button
                  type="button"
                  onClick={clearCanvas}
                  className="text-xs text-[var(--text-secondary)] hover:text-[var(--danger-color)] inline-flex items-center gap-1"
                >
                  <Eraser className="w-3.5 h-3.5" /> Bersihkan
                </button>
              </div>

              <div className="relative border-2 border-dashed border-[var(--border-color)] rounded-lg bg-white overflow-hidden">
                <canvas
                  ref={canvasRef}
                  width={680}
                  height={240}
                  onPointerDown={handlePointerDown}
                  onPointerMove={handlePointerMove}
                  onPointerUp={handlePointerUp}
                  onPointerCancel={handlePointerUp}
                  className="w-full h-40 cursor-crosshair touch-none block"
                />
                {!hasDrawn && (
                  <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-xs text-gray-400">
                    Tulis / gambar tanda tangan Anda di area putih ini
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <input
                ref={fileInputRef}
                type="file"
                accept=".png,.jpg,.jpeg,.webp"
                className="hidden"
                onChange={(e) => {
                  void handleFileUpload(e.target.files?.[0]);
                  e.target.value = '';
                }}
              />
              <label className="inline-flex items-center gap-2 text-xs text-[var(--text-secondary)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={removeWhiteBg}
                  onChange={(e) => setRemoveWhiteBg(e.target.checked)}
                />
                Hapus latar belakang putih otomatis agar transparan
              </label>

              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="w-full border-2 border-dashed border-[var(--border-color)] hover:border-[var(--accent-color)] rounded-lg py-5 px-4 flex flex-col items-center justify-center gap-1.5 text-center bg-[var(--bg-body)] transition-colors"
              >
                <Upload className="w-5 h-5 text-[var(--accent-color)]" />
                <span className="text-xs font-medium text-[var(--text-primary)]">
                  Klik untuk unggah gambar tanda tangan (.png, .jpg)
                </span>
              </button>
            </div>
          )}

          {/* Watermark Preview Card + Size & Position Controls */}
          <div className="border border-[var(--border-color)] rounded-lg p-3 bg-[var(--bg-body)] space-y-3">
            <p className="text-[11px] font-semibold text-[var(--text-secondary)]">
              Pratinjau Watermark Sertifikasi pada Dokumen BA:
            </p>
            <div className="bg-white border border-gray-200 rounded p-3 flex flex-col items-center text-center max-w-[240px] mx-auto text-gray-900">
              <p className="text-[11px] mb-1">Disetujui,</p>
              <div className="w-full flex items-center justify-between gap-2 px-1 mb-1">
                <span className="inline-flex items-center gap-1">
                  <span className="w-3 h-3 rounded-full bg-emerald-500 text-white inline-flex items-center justify-center text-[8px] font-bold">
                    ✓
                  </span>
                  <span className="text-[9px] font-extrabold text-[#0F172A]">ICSystem</span>
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="w-2.5 h-2.5 rounded-full bg-[#0F172A] text-white inline-flex items-center justify-center text-[7px] font-bold">
                    ✓
                  </span>
                  <span className="text-[8px] font-bold tracking-wider text-[#0F172A]">
                    CERTIFIED
                  </span>
                </span>
              </div>
              <div className="w-[140px] h-[42px] flex items-center justify-center overflow-hidden my-0.5">
                {previewImg ? (
                  <img
                    src={previewImg}
                    alt="Preview TTD"
                    className="max-h-[42px] max-w-[140px] object-contain"
                    style={{
                      transform:
                        sigScale !== 100 || sigOffsetX !== 0 || sigOffsetY !== 0
                          ? `translate(${sigOffsetX}px, ${sigOffsetY}px) scale(${sigScale / 100})`
                          : undefined,
                    }}
                  />
                ) : (
                  <span className="text-[10px] italic text-gray-400">
                    Belum ada tanda tangan
                  </span>
                )}
              </div>
              <p className="text-[8px] text-gray-500 mb-1">
                Signed: {formatCertifiedTimestamp(new Date())}
              </p>
              <p className="text-[11px] underline font-medium">{userName}</p>
            </div>

            {previewImg && (
              <div className="pt-2 border-t border-[var(--border-color)] space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold text-[var(--text-secondary)]">
                    Atur Ukuran & Posisi Sebelum Simpan
                  </span>
                  {(sigScale !== 100 || sigOffsetX !== 0 || sigOffsetY !== 0) && (
                    <button
                      type="button"
                      onClick={() => {
                        setSigScale(100);
                        setSigOffsetX(0);
                        setSigOffsetY(0);
                      }}
                      className="text-[11px] text-[var(--accent-color)] hover:underline"
                    >
                      Reset
                    </button>
                  )}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <div>
                    <div className="flex items-center justify-between text-[10.5px] text-[var(--text-muted)]">
                      <span>Ukuran</span>
                      <span className="font-mono tabular-nums text-[var(--text-primary)]">
                        {sigScale}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min={60}
                      max={150}
                      step={5}
                      value={sigScale}
                      onChange={(e) => setSigScale(Number(e.target.value))}
                      className="w-full accent-[var(--accent-color)] cursor-pointer"
                    />
                  </div>
                  <div>
                    <div className="flex items-center justify-between text-[10.5px] text-[var(--text-muted)]">
                      <span>Kiri / Kanan</span>
                      <span className="font-mono tabular-nums text-[var(--text-primary)]">
                        {sigOffsetX}px
                      </span>
                    </div>
                    <input
                      type="range"
                      min={-30}
                      max={30}
                      step={2}
                      value={sigOffsetX}
                      onChange={(e) => setSigOffsetX(Number(e.target.value))}
                      className="w-full accent-[var(--accent-color)] cursor-pointer"
                    />
                  </div>
                  <div>
                    <div className="flex items-center justify-between text-[10.5px] text-[var(--text-muted)]">
                      <span>Naik / Turun</span>
                      <span className="font-mono tabular-nums text-[var(--text-primary)]">
                        {sigOffsetY}px
                      </span>
                    </div>
                    <input
                      type="range"
                      min={-20}
                      max={20}
                      step={2}
                      value={sigOffsetY}
                      onChange={(e) => setSigOffsetY(Number(e.target.value))}
                      className="w-full accent-[var(--accent-color)] cursor-pointer"
                    />
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-[var(--border-color)] flex items-center justify-between gap-2 bg-[var(--bg-secondary)]">
          <div>
            {currentSignature && (
              <button
                type="button"
                onClick={handleDeleteSaved}
                disabled={isSaving || isDeleting}
                className="text-xs text-[var(--danger-color)] hover:underline inline-flex items-center gap-1 disabled:opacity-50"
              >
                {isDeleting ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Trash2 className="w-3.5 h-3.5" />
                )}
                Hapus TTD Tersimpan
              </button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={isSaving || isDeleting}
              className="btn-secondary text-xs py-1.5 px-3"
            >
              Batal
            </button>
            <button
              type="button"
              onClick={handleSave}
              disabled={isSaving || isDeleting}
              className="btn-primary text-xs py-1.5 px-4 inline-flex items-center gap-1.5 disabled:opacity-60"
            >
              {isSaving ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Check className="w-3.5 h-3.5" />
              )}
              {applyButtonLabel || 'Simpan Tanda Tangan'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
