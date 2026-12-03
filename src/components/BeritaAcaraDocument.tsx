import React from 'react';
import { BeritaAcara, BeritaAcaraTableBlock } from '../types';
import {
  formatIndonesianDate,
  formatIndonesianFullDate,
  getPeriodLabel,
  isNegativeOrWarningCell,
  isNumericLikeCell,
} from '../utils/beritaAcara';

interface BeritaAcaraDocumentProps {
  data: Omit<BeritaAcara, 'id' | 'authorId' | 'created_by'> & { id?: string };
  estimatedNextSequence?: number;
}

const BASE_URL = (import.meta.env.BASE_URL || '/').replace(/\/?$/, '/');
const SIRCLO_LOGO_SRC = `${BASE_URL}assets/aistudio/SIRCLO_Logo_d5e210d7.png`;
const SIRCLO_LOGO_FALLBACK_SRC = '/assets/aistudio/SIRCLO_Logo_d5e210d7.png';

const SircloDocumentLogo = () => (
  <img
    src={SIRCLO_LOGO_SRC}
    alt="SIRCLO Logo"
    className="h-9 w-auto object-contain select-none"
    onError={(e) => {
      const img = e.currentTarget;
      if (!img.dataset.fallbackTried && img.getAttribute('src') !== SIRCLO_LOGO_FALLBACK_SRC) {
        img.dataset.fallbackTried = '1';
        img.src = SIRCLO_LOGO_FALLBACK_SRC;
      }
    }}
  />
);

function renderSummaryTable(table: BeritaAcaraTableBlock) {
  return (
    <div key={table.id} className="mb-3 last:mb-0 ba-avoid-break">
      {table.title && (
        <p className="text-[10px] font-semibold text-gray-700 mb-1">{table.title}</p>
      )}
      <div className="w-full overflow-x-auto">
        <table className="w-full border-collapse text-[9.5px] leading-snug text-gray-900">
          <thead>
            <tr style={{ backgroundColor: '#DCE6F1' }}>
              {table.headers.map((header, hIdx) => (
                <th
                  key={hIdx}
                  className="border border-[#95B3D7] px-2 py-1 font-bold text-center text-[#111827]"
                >
                  {header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {table.rows.map((row, rIdx) => {
              const isTotalRow =
                table.highlight_total_row &&
                rIdx === table.rows.length - 1 &&
                row.some((c) => /total/i.test(c));

              return (
                <tr
                  key={rIdx}
                  style={
                    isTotalRow
                      ? { backgroundColor: '#F3F6FA', fontWeight: 700 }
                      : { backgroundColor: '#FFFFFF' }
                  }
                >
                  {row.map((cell, cIdx) => {
                    const isNeg = isNegativeOrWarningCell(cell);
                    const isNum = isNumericLikeCell(cell);
                    const isBoldLabel = cIdx === 0 && !isTotalRow && table.headers.length >= 3;
                    return (
                      <td
                        key={cIdx}
                        className={`border px-2 py-1 tabular-nums ${
                          isTotalRow
                            ? 'border-[#7A94B8] font-bold border-t-2 border-b-2'
                            : 'border-[#CBD5E1]'
                        } ${isNum ? 'text-right whitespace-nowrap' : 'text-left'} ${
                          isNeg ? 'text-red-600' : 'text-gray-900'
                        } ${isBoldLabel ? 'font-semibold' : ''}`}
                      >
                        {cell}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function renderAttachmentTable(table: BeritaAcaraTableBlock) {
  return (
    <div key={table.id} className="mb-4 last:mb-0">
      {table.title && (
        <p className="text-[10.5px] font-semibold text-gray-800 mb-1.5">{table.title}</p>
      )}
      <div className="w-full overflow-x-auto">
        <table className="w-full border-collapse text-[8.8px] leading-snug text-gray-900">
          <thead>
            <tr className="bg-gray-100">
              {table.headers.map((header, hIdx) => (
                <th
                  key={hIdx}
                  className="border border-gray-500 px-1.5 py-1 font-bold text-center text-gray-900"
                >
                  {header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {table.rows.map((row, rIdx) => (
              <tr key={rIdx} className="bg-white">
                {row.map((cell, cIdx) => {
                  const isNeg = isNegativeOrWarningCell(cell);
                  const isNum = isNumericLikeCell(cell);
                  return (
                    <td
                      key={cIdx}
                      className={`border border-gray-500 px-1.5 py-1 tabular-nums ${
                        isNum ? 'text-right whitespace-nowrap' : 'text-left'
                      } ${isNeg ? 'text-red-600 font-medium' : 'text-gray-900'}`}
                    >
                      {cell}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export default function BeritaAcaraDocument({
  data,
  estimatedNextSequence,
}: BeritaAcaraDocumentProps) {
  const periodLabel =
    data.period_label || getPeriodLabel(data.period_month, data.period_year);

  const displayedBaNumber =
    data.sequence_number > 0
      ? data.ba_number
      : data.ba_number.replace(
          /\/DRAFT$/,
          `/${String(estimatedNextSequence || 1).padStart(3, '0')}`
        );

  const headerTitle = `${data.process_name || 'Rekonsiliasi'} ${
    data.subject_name || 'Monthly Stock Take'
  } ${data.external_party_type || 'WH'} ${
    data.external_party_name || '-'
  } - ${periodLabel}`;

  const defaultPurpose = `Berita Acara ini dibuat sebagai bentuk dokumentasi pelaksanaan ${(
    data.process_name || 'rekonsiliasi'
  ).toLowerCase()} tahap akhir ${data.subject_name || ''} ${
    data.external_party_type || ''
  } ${data.external_party_name || ''} - ${periodLabel}.`;

  const defaultClosing =
    'Dengan ditandatanganinya Berita Acara ini, Para pihak menyatakan bahwa seluruh proses rekonsiliasi dan verifikasi telah dilakukan secara menyeluruh dan transparan. Demikian Berita Acara ini dibuat dengan sebenar-benarnya untuk dipergunakan sebagai mana mestinya.';

  const hasSummaryContent =
    (data.summary_tables && data.summary_tables.length > 0) ||
    (data.summary_images && data.summary_images.length > 0);

  const hasAttachmentContent =
    (data.attachment_tables && data.attachment_tables.length > 0) ||
    (data.attachment_images && data.attachment_images.length > 0);

  const isVoid = data.status === 'VOID';

  return (
    <div
      id="ba-print-document"
      className="flex flex-col gap-6 print:block print:gap-0 font-sans"
      style={{ color: '#111827' }}
    >
      {/* PAGE 1: HEADER, ISI, SUMMARY, TANDA TANGAN */}
      <div>
        <div className="no-print flex items-center justify-between w-[794px] max-w-full mx-auto mb-1.5 px-1 text-[11px] font-semibold text-[var(--text-muted)]">
          <span>Halaman 1 — Berita Acara</span>
        </div>
        <div className="ba-a4-sheet relative overflow-hidden bg-white text-gray-900 w-[794px] max-w-full mx-auto px-12 py-10 shadow-sm border border-gray-200 min-h-[1080px] print:min-h-0">
          {isVoid && (
            <div className="pointer-events-none select-none absolute inset-0 flex items-center justify-center z-20">
              <div className="-rotate-24 border-4 border-red-600/35 text-red-600/30 font-black text-5xl tracking-[0.2em] px-8 py-3 uppercase">
                VOID / DIBATALKAN
              </div>
            </div>
          )}
          {/* SIRCLO Logo */}
          <div className="mb-5 flex items-start justify-between gap-4">
            <SircloDocumentLogo />
            {isVoid && (
              <div className="border-2 border-red-600 text-red-700 bg-red-50 px-3 py-1 rounded text-right">
                <p className="text-[11px] font-extrabold tracking-wider uppercase">
                  DOKUMEN VOID / DIBATALKAN
                </p>
                {data.void_reason && (
                  <p className="text-[9.5px] font-medium text-red-700 max-w-[260px]">
                    Alasan: {data.void_reason}
                  </p>
                )}
              </div>
            )}
          </div>

          {/* Centered Bold Underlined Title Block */}
          <div className="text-center mb-6">
            <h1 className="text-[14px] font-bold underline tracking-wide text-gray-900">
              BERITA ACARA
            </h1>
            <p className="text-[13px] font-bold underline mt-0.5 text-gray-900">
              {headerTitle}
            </p>
            <p className="text-[13px] font-bold underline mt-0.5 text-gray-900 tabular-nums">
              No {displayedBaNumber}
            </p>
          </div>

          {/* Intro Date Paragraph */}
          <p className="text-[11px] leading-relaxed mb-4">
            Pada hari ini, {formatIndonesianFullDate(data.ba_date)}, Kami yang bertanda tangan di
            bawah ini :
          </p>

          {/* Para Pihak */}
          <div className="space-y-3 mb-4 text-[11px] leading-relaxed">
            <div>
              <p className="font-bold text-gray-900">SIRCLO</p>
              {data.sirclo_parties && data.sirclo_parties.length > 0 ? (
                <div className="mt-0.5 space-y-0.5">
                  {data.sirclo_parties.map((grp) => (
                    <div key={grp.id} className="flex items-start">
                      <span className="w-14 shrink-0">{grp.label}</span>
                      <span className="mr-2">:</span>
                      <span>{grp.membersText || '-'}</span>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-gray-400 italic text-[10px]">Belum ada PIC SIRCLO diisi</p>
              )}
            </div>

            <div>
              <p className="font-bold text-gray-900">
                {data.external_party_name || 'Pihak Eksternal'}
              </p>
              {data.external_parties && data.external_parties.length > 0 ? (
                <div className="mt-0.5 space-y-0.5">
                  {data.external_parties.map((grp) => (
                    <div key={grp.id} className="flex items-start">
                      <span className="w-14 shrink-0">{grp.label}</span>
                      <span className="mr-2">:</span>
                      <span>{grp.membersText || '-'}</span>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-gray-400 italic text-[10px]">
                  Belum ada PIC Pihak Eksternal diisi
                </p>
              )}
            </div>
          </div>

          {/* Body & Period Paragraph */}
          <p className="text-[11px] leading-relaxed mb-3 text-justify">
            Selanjutnya disebut sebagai “Para Pihak”.{' '}
            {data.intro_purpose_text?.trim() || defaultPurpose} Para pihak telah melakukan
            proses {(data.process_name || 'rekonsiliasi').toLowerCase()} sistem mulai dari{' '}
            {formatIndonesianDate(data.reconciliation_start_date)} sampai dengan{' '}
            {formatIndonesianDate(data.reconciliation_end_date)} dengan final summary sebagai berikut :
          </p>

          {/* Summary Section (Tables and/or Images) */}
          <div className="my-3">
            {!hasSummaryContent && (
              <div className="border border-dashed border-gray-300 rounded py-5 px-4 text-center text-[11px] text-gray-400 no-print">
                Summary belum diunggah — unggah file Excel/CSV atau Gambar/Screenshot pada panel
                formulir.
              </div>
            )}

            {data.summary_tables &&
              data.summary_tables.length > 0 &&
              data.summary_tables.map((tbl) => renderSummaryTable(tbl))}

            {data.summary_images && data.summary_images.length > 0 && (
              <div className="space-y-3 mt-2">
                {data.summary_images.map((img) => (
                  <div key={img.id} className="ba-avoid-break">
                    <img
                      src={img.data_url}
                      alt={img.name}
                      className="w-full max-h-[340px] object-contain border border-gray-200"
                    />
                    {img.caption && (
                      <p className="text-[9.5px] text-gray-600 mt-1 text-center">{img.caption}</p>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Closing Legal Paragraph */}
          <p className="text-[11px] leading-relaxed mt-6 mb-5 text-justify ba-avoid-break">
            {data.closing_text?.trim() || defaultClosing}
          </p>

          {/* Location & Date */}
          <p
            className="text-[11px] mb-2 ba-avoid-break"
            style={{
              marginTop: `${Math.min(40, Math.max(0, Number(data.signature_top_spacing) || 0))}px`,
            }}
          >
            {data.location || 'Tangerang'}, {formatIndonesianDate(data.ba_date)}
          </p>

          {/* Dynamic Signers Grid (Configurable columns, alignment, size & offset) */}
          <div className="ba-avoid-break mt-1">
            {data.signers && data.signers.length > 0 ? (
              (() => {
                const cols = Math.min(4, Math.max(1, Number(data.signature_columns) || 3));
                const gapPx = cols >= 4 ? 16 : 24;
                const align = data.signature_align || 'left';
                const justifyClass =
                  align === 'center'
                    ? 'justify-center'
                    : align === 'right'
                    ? 'justify-end'
                    : 'justify-start';
                const globalScale = Math.min(
                  180,
                  Math.max(60, Number(data.signature_scale) || 100)
                );

                const rows: typeof data.signers[] = [];
                for (let i = 0; i < data.signers.length; i += cols) {
                  rows.push(data.signers.slice(i, i + cols));
                }

                return (
                  <div className="space-y-7 text-center text-[11px]">
                    {rows.map((rowSigners, rIdx) => {
                      const rowHasCertified = rowSigners.some(
                        (s) => Boolean(s.is_certified && s.signature_image)
                      );
                      const rowMaxScaleFactor = rowSigners.reduce((maxF, s) => {
                        const pct = Math.min(
                          180,
                          Math.max(60, Number(s.signature_scale) || globalScale)
                        );
                        return Math.max(maxF, pct / 100);
                      }, 1);
                      const rowImgAreaH = rowHasCertified
                        ? Math.max(44, Math.round(44 * rowMaxScaleFactor))
                        : Math.max(62, Math.round(62 * rowMaxScaleFactor));
                      const rowMiddleH = rowHasCertified ? rowImgAreaH + 34 : rowImgAreaH;

                      return (
                        <div
                          key={rIdx}
                          className={`flex items-start ${justifyClass}`}
                          style={{ columnGap: `${gapPx}px` }}
                        >
                          {rowSigners.map((signer) => {
                            const scalePct = Math.min(
                              180,
                              Math.max(60, Number(signer.signature_scale) || globalScale)
                            );
                            const sFactor = scalePct / 100;
                            const offsetX = Math.min(
                              30,
                              Math.max(-30, Number(signer.signature_offset_x) || 0)
                            );
                            const offsetY = Math.min(
                              20,
                              Math.max(-20, Number(signer.signature_offset_y) || 0)
                            );

                            const certImgMaxH = Math.round(42 * sFactor);
                            const manualImgMaxH = Math.round(58 * sFactor);
                            const imgMaxW = Math.round(140 * sFactor);

                            return (
                              <div
                                key={signer.id}
                                className="flex flex-col items-center shrink-0"
                                style={{
                                  width: `calc((100% - ${(cols - 1) * gapPx}px) / ${cols})`,
                                }}
                              >
                                <p className="text-gray-900 mb-1">
                                  {signer.role_label || 'Mengetahui,'}
                                </p>
                                <div
                                  className="w-full flex flex-col items-center justify-center my-0.5"
                                  style={{ height: `${rowMiddleH}px` }}
                                >
                                  {signer.is_certified && signer.signature_image ? (
                                    <div className="w-full max-w-[205px] flex flex-col items-center">
                                      <div className="w-full flex items-center justify-between gap-2 px-1 mb-0.5">
                                        <span className="inline-flex items-center gap-1">
                                          <svg
                                            width="11"
                                            height="11"
                                            viewBox="0 0 24 24"
                                            fill="none"
                                            aria-hidden="true"
                                          >
                                            <path
                                              d="M12 2L4 5.5V11.5C4 16.8 7.4 21.6 12 23C16.6 21.6 20 16.8 20 11.5V5.5L12 2Z"
                                              fill="#10B981"
                                            />
                                            <path
                                              d="M8.8 12.2L11 14.4L15.4 9.7"
                                              stroke="#FFFFFF"
                                              strokeWidth="2.3"
                                              strokeLinecap="round"
                                              strokeLinejoin="round"
                                            />
                                          </svg>
                                          <span className="text-[8.5px] font-extrabold tracking-tight text-[#0F172A]">
                                            ICSystem
                                          </span>
                                        </span>
                                        <span className="inline-flex items-center gap-1">
                                          <svg
                                            width="10"
                                            height="10"
                                            viewBox="0 0 24 24"
                                            fill="none"
                                            aria-hidden="true"
                                          >
                                            <circle cx="12" cy="12" r="10" fill="#0F172A" />
                                            <path
                                              d="M8.5 12.3L10.8 14.6L15.6 9.6"
                                              stroke="#FFFFFF"
                                              strokeWidth="2.3"
                                              strokeLinecap="round"
                                              strokeLinejoin="round"
                                            />
                                          </svg>
                                          <span className="text-[8px] font-bold tracking-wider text-[#0F172A]">
                                            CERTIFIED
                                          </span>
                                        </span>
                                      </div>
                                      <div
                                        className="w-full flex items-center justify-center overflow-visible"
                                        style={{ height: `${rowImgAreaH}px` }}
                                      >
                                        <img
                                          src={signer.signature_image}
                                          alt={`Tanda tangan ${signer.name}`}
                                          className="object-contain"
                                          style={{
                                            maxHeight: `${certImgMaxH}px`,
                                            maxWidth: `min(100%, ${imgMaxW}px)`,
                                            transform:
                                              offsetX !== 0 || offsetY !== 0
                                                ? `translate(${offsetX}px, ${offsetY}px)`
                                                : undefined,
                                          }}
                                        />
                                      </div>
                                      <p className="text-[7.5px] text-gray-500 leading-tight whitespace-nowrap mt-0.5">
                                        Signed: {signer.signed_at_display || '-'}
                                      </p>
                                    </div>
                                  ) : (
                                    <div
                                      className="w-full flex items-center justify-center overflow-visible"
                                      style={{ height: `${rowMiddleH}px` }}
                                    >
                                      {signer.signature_image ? (
                                        <img
                                          src={signer.signature_image}
                                          alt={`Tanda tangan ${signer.name}`}
                                          className="object-contain"
                                          style={{
                                            maxHeight: `${manualImgMaxH}px`,
                                            maxWidth: `min(100%, ${imgMaxW}px)`,
                                            transform:
                                              offsetX !== 0 || offsetY !== 0
                                                ? `translate(${offsetX}px, ${offsetY}px)`
                                                : undefined,
                                          }}
                                        />
                                      ) : null}
                                    </div>
                                  )}
                                </div>
                                <p className="underline text-gray-900 font-medium leading-tight">
                                  {signer.name || '................................'}
                                </p>
                                <p className="text-[10.5px] text-gray-800 leading-tight mt-0.5">
                                  {signer.title ||
                                    (signer.party_side === 'EXTERNAL'
                                      ? data.external_party_name
                                      : '')}
                                </p>
                              </div>
                            );
                          })}
                        </div>
                      );
                    })}
                  </div>
                );
              })()
            ) : (
              <p className="text-gray-400 italic text-[10px] no-print">
                Tambahkan penandatangan PIC SIRCLO dan Pihak Eksternal pada panel kiri.
              </p>
            )}
          </div>
        </div>
      </div>

      {/* PAGE 2 (SEPARATE SHEET): LAMPIRAN & SUBJECT EMAIL */}
      <div className="ba-page-break">
        <div className="no-print flex items-center justify-between w-[794px] max-w-full mx-auto mb-1.5 px-1 text-[11px] font-semibold text-[var(--text-muted)]">
          <span>Halaman 2 — Lampiran (Halaman Terpisah)</span>
        </div>
        <div className="ba-a4-sheet relative overflow-hidden bg-white text-gray-900 w-[794px] max-w-full mx-auto px-12 py-10 shadow-sm border border-gray-200 min-h-[1080px] print:min-h-0">
          {isVoid && (
            <div className="pointer-events-none select-none absolute inset-0 flex items-center justify-center z-20">
              <div className="-rotate-24 border-4 border-red-600/35 text-red-600/30 font-black text-5xl tracking-[0.2em] px-8 py-3 uppercase">
                VOID / DIBATALKAN
              </div>
            </div>
          )}
          {/* SIRCLO Logo */}
          <div className="mb-5 flex items-start justify-between gap-4">
            <SircloDocumentLogo />
            {isVoid && (
              <div className="border-2 border-red-600 text-red-700 bg-red-50 px-3 py-1 rounded text-right">
                <p className="text-[11px] font-extrabold tracking-wider uppercase">
                  DOKUMEN VOID / DIBATALKAN
                </p>
              </div>
            )}
          </div>

          <h2 className="text-[12px] font-bold text-gray-900 mb-3">Lampiran :</h2>

          {!hasAttachmentContent && (
            <div className="border border-dashed border-gray-300 rounded py-6 px-4 text-center text-[11px] text-gray-400 mb-4 no-print">
              Lampiran belum diunggah — unggah file Excel/CSV atau Gambar/Screenshot pada panel
              formulir.
            </div>
          )}

          {data.attachment_tables &&
            data.attachment_tables.length > 0 &&
            data.attachment_tables.map((tbl) => renderAttachmentTable(tbl))}

          {data.attachment_images && data.attachment_images.length > 0 && (
            <div className="space-y-4 mb-4">
              {data.attachment_images.map((img) => (
                <div key={img.id} className="ba-avoid-break">
                  <img
                    src={img.data_url}
                    alt={img.name}
                    className="w-full max-h-[680px] object-contain border border-gray-200"
                  />
                  {img.caption && (
                    <p className="text-[9.5px] text-gray-600 mt-1 text-center">{img.caption}</p>
                  )}
                </div>
              ))}
            </div>
          )}

          <div className="mt-4 text-[12px] font-bold text-gray-900 ba-avoid-break">
            Subject Email: {data.email_subject || '-'}
          </div>
        </div>
      </div>
    </div>
  );
}
