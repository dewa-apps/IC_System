import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import { BeritaAcara, BeritaAcaraTableBlock } from '../types';
import {
  formatIndonesianDate,
  formatIndonesianFullDate,
  getPeriodLabel,
  isNegativeOrWarningCell,
  isNumericLikeCell,
} from './beritaAcara';

export type BeritaAcaraPdfInput = Omit<BeritaAcara, 'id' | 'authorId' | 'created_by'> & {
  id?: string;
};

interface LoadedImageInfo {
  dataUrl: string;
  format: 'PNG' | 'JPEG';
  width: number;
  height: number;
}

async function loadImageForPdf(src: string): Promise<LoadedImageInfo | null> {
  if (!src) return null;
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      image.crossOrigin = 'anonymous';
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error(`Gagal memuat gambar: ${src.slice(0, 64)}`));
      image.src = src;
    });

    const width = img.naturalWidth || img.width || 1;
    const height = img.naturalHeight || img.height || 1;

    // Normalize into a clean PNG/JPEG dataUrl so jsPDF handles local URLs, PNGs, JPEGs, and WebPs uniformly
    const isJpegData = /^data:image\/jpe?g/i.test(src);
    if (/^data:image\/(png|jpe?g)/i.test(src)) {
      return {
        dataUrl: src,
        format: isJpegData ? 'JPEG' : 'PNG',
        width,
        height,
      };
    }

    const maxDim = 1600;
    const scale = Math.min(1, maxDim / Math.max(width, height));
    const targetWidth = Math.max(1, Math.round(width * scale));
    const targetHeight = Math.max(1, Math.round(height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetWidth;
    canvas.height = targetHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, targetWidth, targetHeight);
    return {
      dataUrl: canvas.toDataURL('image/png'),
      format: 'PNG',
      width: targetWidth,
      height: targetHeight,
    };
  } catch (err) {
    console.warn('Skipping PDF image due to load error:', err);
    return null;
  }
}

function drawUnderlinedCenteredText(
  doc: jsPDF,
  text: string,
  centerX: number,
  startY: number,
  maxWidth: number,
  lineHeight: number
): number {
  const lines = doc.splitTextToSize(text, maxWidth) as string[];
  let y = startY;
  for (const line of lines) {
    doc.text(line, centerX, y, { align: 'center' });
    const w = doc.getTextWidth(line);
    doc.setLineWidth(0.3);
    doc.setDrawColor(17, 24, 39);
    doc.line(centerX - w / 2, y + 0.85, centerX + w / 2, y + 0.85);
    y += lineHeight;
  }
  return y;
}

function renderPdfTable(
  doc: jsPDF,
  table: BeritaAcaraTableBlock,
  startY: number,
  variant: 'summary' | 'attachment',
  margins: { left: number; right: number; top: number; bottom: number },
  contentWidth: number
): number {
  let y = startY;
  const pageHeight = doc.internal.pageSize.getHeight();
  const maxY = pageHeight - margins.bottom;

  if (table.title) {
    if (y + 12 > maxY) {
      doc.addPage();
      y = margins.top;
    }
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(variant === 'summary' ? 8.5 : 9);
    doc.setTextColor(variant === 'summary' ? 55 : 31, variant === 'summary' ? 65 : 41, variant === 'summary' ? 81 : 55);
    doc.text(table.title, margins.left, y);
    y += 4;
  }

  const head = [table.headers.map((h) => h ?? '')];
  const body = table.rows.map((r) => r.map((c) => c ?? ''));

  autoTable(doc, {
    startY: y,
    head,
    body,
    margin: margins,
    tableWidth: contentWidth,
    theme: 'grid',
    styles: {
      font: 'helvetica',
      fontSize: variant === 'summary' ? 8 : 7.5,
      cellPadding: variant === 'summary' ? 1.6 : 1.4,
      textColor: [17, 24, 39],
      lineColor: variant === 'summary' ? [203, 213, 225] : [107, 114, 128],
      lineWidth: 0.2,
      overflow: 'linebreak',
      valign: 'middle',
    },
    headStyles:
      variant === 'summary'
        ? {
            fillColor: [220, 230, 241],
            textColor: [17, 24, 39],
            fontStyle: 'bold',
            halign: 'center',
            lineColor: [149, 179, 215],
            lineWidth: 0.25,
          }
        : {
            fillColor: [243, 244, 246],
            textColor: [17, 24, 39],
            fontStyle: 'bold',
            halign: 'center',
            lineColor: [107, 114, 128],
            lineWidth: 0.25,
          },
    didParseCell: (hookData) => {
      if (hookData.section !== 'body') return;
      const rawRow = table.rows[hookData.row.index] || [];
      const rawCell = String(hookData.cell.raw ?? '');

      const isTotalRow =
        variant === 'summary' &&
        Boolean(table.highlight_total_row) &&
        hookData.row.index === table.rows.length - 1 &&
        rawRow.some((c) => /total/i.test(c));

      if (isTotalRow) {
        hookData.cell.styles.fillColor = [243, 246, 250];
        hookData.cell.styles.fontStyle = 'bold';
        hookData.cell.styles.lineColor = [122, 148, 184];
        hookData.cell.styles.lineWidth = 0.3;
      } else if (
        variant === 'summary' &&
        hookData.column.index === 0 &&
        table.headers.length >= 3
      ) {
        hookData.cell.styles.fontStyle = 'bold';
      }

      if (isNumericLikeCell(rawCell)) {
        hookData.cell.styles.halign = 'right';
      } else {
        hookData.cell.styles.halign = 'left';
      }

      if (isNegativeOrWarningCell(rawCell)) {
        hookData.cell.styles.textColor = [220, 38, 38];
        if (variant === 'attachment') {
          hookData.cell.styles.fontStyle = 'bold';
        }
      }
    },
  });

  const finalY = (doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY;
  return (finalY ?? y) + 4;
}

export function buildBaPdfFilename(
  data: BeritaAcaraPdfInput,
  estimatedNextSequence?: number
): string {
  const periodLabel = data.period_label || getPeriodLabel(data.period_month, data.period_year);
  const seqSuffix =
    data.sequence_number > 0
      ? ''
      : estimatedNextSequence
      ? `_Seq${String(estimatedNextSequence).padStart(3, '0')}`
      : '';
  const rawName = `BA_${data.process_name || 'Rekonsiliasi'}_${
    data.subject_name || 'Berita_Acara'
  }_${data.external_party_type || 'WH'}_${data.external_party_name || 'Eksternal'}_-_${periodLabel}${seqSuffix}`;

  const safeName = rawName
    .replace(/[^\w\s.-]+/g, '_')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');

  return `${safeName || 'Berita_Acara'}.pdf`;
}

export async function exportBeritaAcaraToPdf(
  data: BeritaAcaraPdfInput,
  estimatedNextSequence?: number
): Promise<string> {
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
  });

  const pageWidth = doc.internal.pageSize.getWidth(); // 210
  const pageHeight = doc.internal.pageSize.getHeight(); // 297
  const marginLeft = 18;
  const marginRight = 18;
  const marginTop = 16;
  const marginBottom = 16;
  const contentWidth = pageWidth - marginLeft - marginRight; // 174
  const maxY = pageHeight - marginBottom;
  const margins = { left: marginLeft, right: marginRight, top: marginTop, bottom: marginBottom };

  const ensureSpace = (currentY: number, neededHeight: number): number => {
    if (currentY + neededHeight > maxY) {
      doc.addPage();
      return marginTop;
    }
    return currentY;
  };

  let y = marginTop;

  // 1. SIRCLO PNG Logo
  const baseUrl = (import.meta.env.BASE_URL || '/').replace(/\/?$/, '/');
  const logoImg =
    (await loadImageForPdf(`${baseUrl}assets/aistudio/SIRCLO_Logo_d5e210d7.png`)) ||
    (await loadImageForPdf('/assets/aistudio/SIRCLO_Logo_d5e210d7.png'));
  if (logoImg) {
    const logoHeight = 9.5;
    const logoWidth = Math.min(55, logoHeight * (logoImg.width / logoImg.height));
    doc.addImage(logoImg.dataUrl, logoImg.format, marginLeft, y, logoWidth, logoHeight);
    y += logoHeight + 6;
  } else {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(16);
    doc.setTextColor(70, 137, 189);
    doc.text('SIRCLO', marginLeft, y + 6);
    y += 14;
  }

  // 2. Centered Bold Underlined Title Block
  const periodLabel = data.period_label || getPeriodLabel(data.period_month, data.period_year);
  const displayedBaNumber =
    data.sequence_number > 0
      ? data.ba_number
      : data.ba_number.replace(
          /\/DRAFT$/,
          `/${String(estimatedNextSequence || 1).padStart(3, '0')}`
        );

  const headerTitle = `${data.process_name || 'Rekonsiliasi'} ${
    data.subject_name || 'Monthly Stock Take'
  } ${data.external_party_type || 'WH'} ${data.external_party_name || '-'} - ${periodLabel}`;

  const centerX = pageWidth / 2;
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(17, 24, 39);

  doc.setFontSize(11);
  y = drawUnderlinedCenteredText(doc, 'BERITA ACARA', centerX, y, contentWidth, 5.2);

  doc.setFontSize(10.5);
  y = drawUnderlinedCenteredText(doc, headerTitle, centerX, y, contentWidth, 5.2);
  y = drawUnderlinedCenteredText(doc, `No ${displayedBaNumber}`, centerX, y, contentWidth, 5.2);

  y += 4;

  // 3. Intro Date Paragraph
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.setTextColor(17, 24, 39);

  const introDateText = `Pada hari ini, ${formatIndonesianFullDate(
    data.ba_date
  )}, Kami yang bertanda tangan di bawah ini :`;
  const introDateLines = doc.splitTextToSize(introDateText, contentWidth) as string[];
  doc.text(introDateLines, marginLeft, y);
  y += introDateLines.length * 4.3 + 2.5;

  // 4. Para Pihak
  const drawPartyGroup = (title: string, parties: { label: string; membersText: string }[]) => {
    y = ensureSpace(y, 10);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.setTextColor(17, 24, 39);
    doc.text(title, marginLeft, y);
    y += 4.3;

    doc.setFont('helvetica', 'normal');
    if (parties.length === 0) {
      doc.setTextColor(156, 163, 175);
      doc.text('-', marginLeft, y);
      doc.setTextColor(17, 24, 39);
      y += 4.5;
      return;
    }

    const labelColW = 16;
    const colonX = marginLeft + labelColW;
    const textX = colonX + 4;
    const membersMaxW = contentWidth - (textX - marginLeft);

    for (const grp of parties) {
      const memberLines = doc.splitTextToSize(grp.membersText || '-', membersMaxW) as string[];
      const rowH = Math.max(1, memberLines.length) * 4.2;
      y = ensureSpace(y, rowH);

      doc.text(grp.label || '-', marginLeft, y);
      doc.text(':', colonX, y);
      doc.text(memberLines, textX, y);
      y += rowH + 0.5;
    }
    y += 2;
  };

  drawPartyGroup('SIRCLO', data.sirclo_parties || []);
  drawPartyGroup(data.external_party_name || 'Pihak Eksternal', data.external_parties || []);

  // 5. Body & Period Paragraph
  const defaultPurpose = `Berita Acara ini dibuat sebagai bentuk dokumentasi pelaksanaan ${(
    data.process_name || 'rekonsiliasi'
  ).toLowerCase()} tahap akhir ${data.subject_name || ''} ${data.external_party_type || ''} ${
    data.external_party_name || ''
  } - ${periodLabel}.`;

  const bodyText = `Selanjutnya disebut sebagai “Para Pihak”. ${
    data.intro_purpose_text?.trim() || defaultPurpose
  } Para pihak telah melakukan proses ${(
    data.process_name || 'rekonsiliasi'
  ).toLowerCase()} sistem mulai dari ${formatIndonesianDate(
    data.reconciliation_start_date
  )} sampai dengan ${formatIndonesianDate(
    data.reconciliation_end_date
  )} dengan final summary sebagai berikut :`;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.setTextColor(17, 24, 39);
  const bodyLines = doc.splitTextToSize(bodyText, contentWidth) as string[];
  y = ensureSpace(y, bodyLines.length * 4.3 + 2);
  doc.text(bodyText, marginLeft, y, { maxWidth: contentWidth, align: 'justify' });
  y += bodyLines.length * 4.3 + 3.5;

  // 6. Summary Tables & Images
  if (data.summary_tables && data.summary_tables.length > 0) {
    for (const tbl of data.summary_tables) {
      y = renderPdfTable(doc, tbl, y, 'summary', margins, contentWidth);
    }
  }

  if (data.summary_images && data.summary_images.length > 0) {
    for (const imgItem of data.summary_images) {
      const loaded = await loadImageForPdf(imgItem.data_url);
      if (!loaded) continue;

      const maxImgW = contentWidth;
      const maxImgH = 85;
      const ratio = Math.min(maxImgW / loaded.width, maxImgH / loaded.height);
      const drawW = loaded.width * ratio;
      const drawH = loaded.height * ratio;
      const captionH = imgItem.caption ? 5 : 0;

      y = ensureSpace(y, drawH + captionH + 4);
      const drawX = marginLeft + (contentWidth - drawW) / 2;
      doc.addImage(loaded.dataUrl, loaded.format, drawX, y, drawW, drawH);
      doc.setDrawColor(229, 231, 235);
      doc.setLineWidth(0.2);
      doc.rect(drawX, y, drawW, drawH);
      y += drawH + 2;

      if (imgItem.caption) {
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(8);
        doc.setTextColor(75, 85, 99);
        doc.text(imgItem.caption, centerX, y + 2, { align: 'center', maxWidth: contentWidth });
        y += 5;
      }
      y += 3;
    }
  }

  const hasSummary =
    (data.summary_tables && data.summary_tables.length > 0) ||
    (data.summary_images && data.summary_images.length > 0);
  if (hasSummary) {
    y += 5.5;
  }

  // 7. Closing Paragraph
  const defaultClosing =
    'Dengan ditandatanganinya Berita Acara ini, Para pihak menyatakan bahwa seluruh proses rekonsiliasi dan verifikasi telah dilakukan secara menyeluruh dan transparan. Demikian Berita Acara ini dibuat dengan sebenar-benarnya untuk dipergunakan sebagai mana mestinya.';
  const closingText = data.closing_text?.trim() || defaultClosing;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.setTextColor(17, 24, 39);
  const closingLines = doc.splitTextToSize(closingText, contentWidth) as string[];
  y = ensureSpace(y, closingLines.length * 4.3 + 4);
  doc.text(closingText, marginLeft, y, { maxWidth: contentWidth, align: 'justify' });
  y += closingLines.length * 4.3 + 5;

  // 8. Location & Date + Dynamic Configurable Signers Grid
  const topSpacingMm = Math.min(40, Math.max(0, Number(data.signature_top_spacing) || 0)) * 0.26;
  y += topSpacingMm;

  const signers = data.signers || [];
  const cols = Math.min(4, Math.max(1, Number(data.signature_columns) || 3));
  const align = data.signature_align || 'left';
  const globalScale = Math.min(180, Math.max(60, Number(data.signature_scale) || 100));
  const signerColGap = cols >= 4 ? 5 : 8;
  const signerColW = (contentWidth - signerColGap * (cols - 1)) / cols;
  const totalSignerRows = Math.ceil(signers.length / cols);
  const estimatedSignBlockH = 8 + totalSignerRows * 34;

  // Keep Location/Date + first signer row together at minimum, or entire block if it fits on a fresh page
  if (y + Math.min(estimatedSignBlockH, 42) > maxY) {
    doc.addPage();
    y = marginTop;
  }

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.setTextColor(17, 24, 39);
  doc.text(
    `${data.location || 'Tangerang'}, ${formatIndonesianDate(data.ba_date)}`,
    marginLeft,
    y
  );
  y += 6;

  if (signers.length > 0) {
    for (let r = 0; r < totalSignerRows; r++) {
      const rowSigners = signers.slice(r * cols, r * cols + cols);
      const hasCertifiedInRow = rowSigners.some((s) => s.is_certified && s.signature_image);
      const maxScaleInRow = rowSigners.reduce((maxS, s) => {
        const sPct = Math.min(180, Math.max(60, Number(s.signature_scale) || globalScale));
        return Math.max(maxS, sPct / 100);
      }, 1);
      const baseBoxH = hasCertifiedInRow ? 11.5 : 14;
      const extraBoxH = Math.max(0, (maxScaleInRow - 1) * baseBoxH);
      const rowHeight = (hasCertifiedInRow ? 39 : 33) + extraBoxH;
      y = ensureSpace(y, rowHeight);

      const rowTotalW = rowSigners.length * signerColW + Math.max(0, rowSigners.length - 1) * signerColGap;
      let rowStartX = marginLeft;
      if (align === 'center') {
        rowStartX = marginLeft + (contentWidth - rowTotalW) / 2;
      } else if (align === 'right') {
        rowStartX = marginLeft + (contentWidth - rowTotalW);
      }

      for (let c = 0; c < rowSigners.length; c++) {
        const signer = rowSigners[c];
        const colLeftX = rowStartX + c * (signerColW + signerColGap);
        const colCenterX = colLeftX + signerColW / 2;
        const isCertified = Boolean(signer.is_certified && signer.signature_image);
        const scalePct = Math.min(
          180,
          Math.max(60, Number(signer.signature_scale) || globalScale)
        );
        const sFactor = scalePct / 100;
        const dxMm = Math.min(30, Math.max(-30, Number(signer.signature_offset_x) || 0)) * 0.26;
        const dyMm = Math.min(20, Math.max(-20, Number(signer.signature_offset_y) || 0)) * 0.26;

        // Role label
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(9.5);
        doc.setTextColor(17, 24, 39);
        doc.text(signer.role_label || 'Mengetahui,', colCenterX, y, {
          align: 'center',
          maxWidth: signerColW,
        });

        if (isCertified && signer.signature_image) {
          const badgeBoxW = Math.min(48, signerColW - 2);
          const badgeLeftX = colCenterX - badgeBoxW / 2;
          const badgeRightX = colCenterX + badgeBoxW / 2;
          const badgeY = y + 4.2;

          // Left watermark: green shield circle + ICSystem
          doc.setFillColor(16, 185, 129);
          doc.circle(badgeLeftX + 1.5, badgeY - 0.8, 1.4, 'F');
          doc.setFont('helvetica', 'bold');
          doc.setFontSize(6.5);
          doc.setTextColor(15, 23, 42);
          doc.text('ICSystem', badgeLeftX + 3.6, badgeY);

          // Right watermark: navy seal + CERTIFIED
          doc.setFont('helvetica', 'bold');
          doc.setFontSize(6);
          const certLabelW = doc.getTextWidth('CERTIFIED');
          doc.setFillColor(15, 23, 42);
          doc.circle(badgeRightX - certLabelW - 2.3, badgeY - 0.8, 1.3, 'F');
          doc.setTextColor(15, 23, 42);
          doc.text('CERTIFIED', badgeRightX, badgeY, { align: 'right' });

          // Signature image centered with custom scale & offset
          const certAreaH = 11.5 * Math.max(1, maxScaleInRow);
          const sigImg = await loadImageForPdf(signer.signature_image);
          if (sigImg) {
            const maxSigW = Math.min(signerColW - 2, 34 * sFactor);
            const maxSigH = 11.5 * sFactor;
            const sRatio = Math.min(maxSigW / sigImg.width, maxSigH / sigImg.height);
            const sW = sigImg.width * sRatio;
            const sH = sigImg.height * sRatio;
            const sX = colCenterX - sW / 2 + dxMm;
            const sY = y + 6.5 + (certAreaH - sH) / 2 + dyMm;
            doc.addImage(sigImg.dataUrl, sigImg.format, sX, sY, sW, sH);
          }

          // Signed timestamp below signature
          doc.setFont('helvetica', 'normal');
          doc.setFontSize(5.7);
          doc.setTextColor(107, 114, 128);
          doc.text(
            `Signed: ${signer.signed_at_display || '-'}`,
            colCenterX,
            y + 21.2 + extraBoxH,
            { align: 'center', maxWidth: signerColW + 4 }
          );
        } else if (signer.signature_image) {
          // Manual signature image box with custom scale & offset
          const manualAreaH = 14 * Math.max(1, maxScaleInRow);
          const sigImg = await loadImageForPdf(signer.signature_image);
          if (sigImg) {
            const maxSigW = Math.min(signerColW - 2, 36 * sFactor);
            const maxSigH = 14 * sFactor;
            const sRatio = Math.min(maxSigW / sigImg.width, maxSigH / sigImg.height);
            const sW = sigImg.width * sRatio;
            const sH = sigImg.height * sRatio;
            const sX = colCenterX - sW / 2 + dxMm;
            const sY = y + 2 + (manualAreaH - sH) / 2 + dyMm;
            doc.addImage(sigImg.dataUrl, sigImg.format, sX, sY, sW, sH);
          }
        }

        // Signer name (underlined)
        const nameY = (hasCertifiedInRow ? y + 26.2 : y + 20) + extraBoxH;
        const displayName = signer.name || '................................';
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(9.2);
        doc.setTextColor(17, 24, 39);
        const nameLines = doc.splitTextToSize(displayName, signerColW) as string[];
        let curNameY = nameY;
        for (const nLine of nameLines) {
          doc.text(nLine, colCenterX, curNameY, { align: 'center' });
          const nw = doc.getTextWidth(nLine);
          doc.setLineWidth(0.25);
          doc.setDrawColor(17, 24, 39);
          doc.line(colCenterX - nw / 2, curNameY + 0.7, colCenterX + nw / 2, curNameY + 0.7);
          curNameY += 3.8;
        }

        // Signer title
        const displayTitle =
          signer.title || (signer.party_side === 'EXTERNAL' ? data.external_party_name : '');
        if (displayTitle) {
          doc.setFont('helvetica', 'normal');
          doc.setFontSize(8.5);
          doc.setTextColor(31, 41, 55);
          doc.text(displayTitle, colCenterX, curNameY + 0.5, {
            align: 'center',
            maxWidth: signerColW,
          });
        }
      }

      y += rowHeight + 3;
    }
  }

  // ==================== PAGE 2 (SEPARATE PAGE): LAMPIRAN & SUBJECT EMAIL ====================
  doc.addPage();
  y = marginTop;

  if (logoImg) {
    const logoHeight = 9.5;
    const logoWidth = Math.min(55, logoHeight * (logoImg.width / logoImg.height));
    doc.addImage(logoImg.dataUrl, logoImg.format, marginLeft, y, logoWidth, logoHeight);
    y += logoHeight + 6;
  } else {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(16);
    doc.setTextColor(70, 137, 189);
    doc.text('SIRCLO', marginLeft, y + 6);
    y += 14;
  }

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  doc.setTextColor(17, 24, 39);
  doc.text('Lampiran :', marginLeft, y);
  y += 6;

  if (data.attachment_tables && data.attachment_tables.length > 0) {
    for (const tbl of data.attachment_tables) {
      y = renderPdfTable(doc, tbl, y, 'attachment', margins, contentWidth);
    }
  }

  if (data.attachment_images && data.attachment_images.length > 0) {
    for (const imgItem of data.attachment_images) {
      const loaded = await loadImageForPdf(imgItem.data_url);
      if (!loaded) continue;

      const maxImgW = contentWidth;
      const maxImgH = 165;
      const ratio = Math.min(maxImgW / loaded.width, maxImgH / loaded.height);
      const drawW = loaded.width * ratio;
      const drawH = loaded.height * ratio;
      const captionH = imgItem.caption ? 5 : 0;

      y = ensureSpace(y, drawH + captionH + 4);
      const drawX = marginLeft + (contentWidth - drawW) / 2;
      doc.addImage(loaded.dataUrl, loaded.format, drawX, y, drawW, drawH);
      doc.setDrawColor(229, 231, 235);
      doc.setLineWidth(0.2);
      doc.rect(drawX, y, drawW, drawH);
      y += drawH + 2;

      if (imgItem.caption) {
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(8);
        doc.setTextColor(75, 85, 99);
        doc.text(imgItem.caption, centerX, y + 2, { align: 'center', maxWidth: contentWidth });
        y += 5;
      }
      y += 3;
    }
  }

  y = ensureSpace(y, 10);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.setTextColor(17, 24, 39);
  const subjLines = doc.splitTextToSize(
    `Subject Email: ${data.email_subject || '-'}`,
    contentWidth
  ) as string[];
  doc.text(subjLines, marginLeft, y + 2);

  if (data.status === 'VOID') {
    const totalPages = doc.getNumberOfPages();
    for (let p = 1; p <= totalPages; p++) {
      doc.setPage(p);
      doc.setDrawColor(220, 38, 38);
      doc.setFillColor(254, 242, 242);
      doc.setLineWidth(0.5);
      const stampW = 66;
      const stampH = data.void_reason && p === 1 ? 12 : 8;
      const stampX = pageWidth - marginRight - stampW;
      const stampY = marginTop - 2;
      doc.roundedRect(stampX, stampY, stampW, stampH, 1.2, 1.2, 'FD');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8);
      doc.setTextColor(185, 28, 28);
      doc.text('VOID / DIBATALKAN', stampX + stampW / 2, stampY + 5, { align: 'center' });
      if (data.void_reason && p === 1) {
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(6.3);
        const reasonPreview = `Alasan: ${data.void_reason}`.slice(0, 48);
        doc.text(reasonPreview, stampX + stampW / 2, stampY + 9.3, {
          align: 'center',
          maxWidth: stampW - 4,
        });
      }
    }
  }

  const filename = buildBaPdfFilename(data, estimatedNextSequence);
  doc.save(filename);
  return filename;
}
