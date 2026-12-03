import React, { useState, useEffect, useMemo, useRef, forwardRef, useImperativeHandle, useCallback } from 'react';
import {
  BeritaAcara,
  BeritaAcaraDropdownOption,
  BeritaAcaraImageItem,
  BeritaAcaraPartyGroup,
  BeritaAcaraSigner,
  BeritaAcaraTableBlock,
  User as AppUser,
} from '../types';
import {
  buildBaSequenceDocId,
  buildSuggestedEmailSubject,
  compressImageFile,
  EXTERNAL_PARTY_TYPES,
  formatBaNumber,
  formatCertifiedTimestamp,
  formatIndonesianDate,
  getDefaultExternalCode,
  getDefaultSubjectCode,
  getJakartaTodayDateStr,
  getPeriodLabel,
  getRomanMonth,
  INDONESIAN_MONTHS,
  parseSpreadsheetFile,
  PROCESS_PRESETS,
  SIGNER_ROLE_PRESETS,
  stripUndefinedDeep,
  SUBJECT_PRESETS,
} from '../utils/beritaAcara';
import BeritaAcaraDocument from './BeritaAcaraDocument';
import DigitalSignatureModal from './DigitalSignatureModal';
import { db, auth } from '../firebase';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  addDoc,
  writeBatch,
} from 'firebase/firestore';
import { handleFirestoreError, OperationType } from '../utils/firestoreError';
import { BeritaAcaraPdfInput, exportBeritaAcaraToPdf } from '../utils/beritaAcaraPdf';
import toast from 'react-hot-toast';
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Bell,
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Clock,
  Copy,
  Download,
  Edit2,
  Eye,
  FileDown,
  FileSpreadsheet,
  FileText,
  Filter,
  Image as ImageIcon,
  List as ListIcon,
  Loader2,
  Mail,
  PenTool,
  Plus,
  Printer,
  Save,
  Send,
  ShieldCheck,
  Sparkles,
  Table as TableIcon,
  Trash2,
  Upload,
  Users,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';

export interface BeritaAcaraViewRef {
  openAddModal: () => void;
}

interface BeritaAcaraViewProps {
  baList: BeritaAcara[];
  users?: AppUser[];
  baProcessOptions?: string[];
  baSubjectOptions?: BeritaAcaraDropdownOption[];
  baExternalPartyOptions?: BeritaAcaraDropdownOption[];
  currentUserName: string;
  currentUserEmail: string;
  currentUserUid: string;
  currentUserRole: 'admin' | 'user';
  myDigitalSignature?: string | null;
  openBaIdRequest?: string | null;
  onClearOpenBaIdRequest?: () => void;
  searchQuery?: string;
  onClearSearch?: () => void;
}

const getPageNumbers = (current: number, total: number) => {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
  if (current <= 4) return [1, 2, 3, 4, 5, '...', total];
  if (current >= total - 3) return [1, '...', total - 4, total - 3, total - 2, total - 1, total];
  return [1, '...', current - 1, current, current + 1, '...', total];
};

type EditorFormState = Omit<BeritaAcara, 'id' | 'authorId' | 'created_by'> & {
  id?: string;
  authorId?: string;
  created_by?: string;
};

function createEmptyDraft(): EditorFormState {
  const today = getJakartaTodayDateStr();
  const [yrStr, moStr] = today.split('-');
  const year = Number(yrStr) || new Date().getFullYear();
  const month = Number(moStr) || new Date().getMonth() + 1;
  const subjectName = 'Monthly Stock Take';
  const subjectCode = getDefaultSubjectCode(subjectName);
  const externalPartyName = '';
  const externalPartyCode = 'EXT';

  return {
    ba_number: formatBaNumber({
      subjectCode,
      externalPartyCode,
      month,
      year,
      sequenceNumber: 0,
      isDraft: true,
    }),
    sequence_number: 0,
    process_name: 'Rekonsiliasi',
    subject_name: subjectName,
    subject_code: subjectCode,
    external_party_type: 'WH',
    external_party_name: externalPartyName,
    external_party_code: externalPartyCode,
    period_month: month,
    period_year: year,
    period_label: getPeriodLabel(month, year),
    ba_date: today,
    location: 'Tangerang',
    reconciliation_start_date: today,
    reconciliation_end_date: today,
    intro_purpose_text: '',
    closing_text: '',
    sirclo_parties: [
      { id: 'sp_ic', label: 'IC', membersText: '' },
      { id: 'sp_ops', label: 'Ops', membersText: '' },
    ],
    external_parties: [{ id: 'ep_ops', label: 'Ops', membersText: '' }],
    signers: [
      {
        id: 'sig_1',
        role_label: 'Dibuat oleh,',
        party_side: 'SIRCLO',
        name: '',
        title: 'Inventory Control Executive',
      },
      {
        id: 'sig_2',
        role_label: 'Disetujui,',
        party_side: 'SIRCLO',
        name: '',
        title: 'Inventory Control Manager',
      },
      {
        id: 'sig_3',
        role_label: 'Mengetahui,',
        party_side: 'EXTERNAL',
        name: '',
        title: '',
      },
    ],
    signature_columns: 3,
    signature_align: 'left',
    signature_scale: 100,
    signature_top_spacing: 0,
    summary_mode: 'table',
    summary_tables: [],
    summary_images: [],
    attachment_mode: 'table',
    attachment_tables: [],
    attachment_images: [],
    email_subject: '',
    status: 'DRAFT',
  };
}

const BeritaAcaraView = forwardRef<BeritaAcaraViewRef, BeritaAcaraViewProps>(({
  baList,
  users = [],
  baProcessOptions = [],
  baSubjectOptions = [],
  baExternalPartyOptions = [],
  currentUserName,
  currentUserEmail,
  currentUserUid,
  currentUserRole,
  myDigitalSignature = null,
  openBaIdRequest = null,
  onClearOpenBaIdRequest,
  searchQuery = '',
  onClearSearch,
}, ref) => {
  const [mode, setMode] = useState<'list' | 'editor'>('list');
  const [draft, setDraft] = useState<EditorFormState>(createEmptyDraft);
  const [emailSubjectEditedManually, setEmailSubjectEditedManually] = useState(false);
  const [showAdvancedTexts, setShowAdvancedTexts] = useState(false);

  // Add dropdown option popup modal state
  const [addOptionModal, setAddOptionModal] = useState<{
    type: 'process' | 'subject' | 'external';
  } | null>(null);
  const [newOptionName, setNewOptionName] = useState('');
  const [newOptionCode, setNewOptionCode] = useState('');
  const [isSavingOption, setIsSavingOption] = useState(false);

  // List filters (matching DataListKlaimView)
  const [selectedStatuses, setSelectedStatuses] = useState<string[]>([]);
  const [selectedProcesses, setSelectedProcesses] = useState<string[]>([]);
  const [selectedSubjects, setSelectedSubjects] = useState<string[]>([]);
  const [selectedExternalParties, setSelectedExternalParties] = useState<string[]>([]);
  const [selectedSignStatuses, setSelectedSignStatuses] = useState<string[]>([]);
  const [isFilterOpen, setIsFilterOpen] = useState(false);
  const [activeFilterSubmenu, setActiveFilterSubmenu] = useState<string | null>(null);

  // Date filter
  const [dateFilter, setDateFilter] = useState<string>('all');
  const [startDate, setStartDate] = useState<string>('');
  const [endDate, setEndDate] = useState<string>('');

  // Sort & Resizable Columns
  type SortableBaField =
    | 'ba_number'
    | 'process_name'
    | 'external_party_name'
    | 'period_label'
    | 'ba_date'
    | 'status'
    | 'ttd_digital'
    | 'created_by';
  const [sortField, setSortField] = useState<SortableBaField>('ba_date');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('desc');
  const [colWidths, setColWidths] = useState<{ [key: string]: number }>({
    ba_number: 195,
    process_name: 240,
    external_party_name: 175,
    period_label: 140,
    ba_date: 125,
    status: 105,
    ttd_digital: 115,
    created_by: 150,
    actions: 135,
  });
  const [resizingCol, setResizingCol] = useState<{
    key: string;
    startX: number;
    startWidth: number;
  } | null>(null);
  const isResizingRef = useRef(false);

  // Pagination
  const [currentPage, setCurrentPage] = useState(1);
  const [rowsPerPage, setRowsPerPage] = useState(50);

  // Editor state
  const [mobilePane, setMobilePane] = useState<'form' | 'preview'>('form');
  const [previewZoom, setPreviewZoom] = useState<number>(85);
  const [estimatedNextSeq, setEstimatedNextSeq] = useState<number>(1);
  const [isSaving, setIsSaving] = useState(false);
  const [isParsingSummary, setIsParsingSummary] = useState(false);
  const [isParsingAttachment, setIsParsingAttachment] = useState(false);

  // Digital signature & signing workflow state
  const [isSignatureModalOpen, setIsSignatureModalOpen] = useState(false);
  const [signConfirmModal, setSignConfirmModal] = useState<{ signerId?: string } | null>(null);
  const [pendingSignSetupTarget, setPendingSignSetupTarget] = useState<{ signerId?: string } | null>(
    null
  );
  const [isSigningBa, setIsSigningBa] = useState(false);
  const [isSendingSignNotifs, setIsSendingSignNotifs] = useState(false);
  const [saveConfirmModal, setSaveConfirmModal] = useState<{
    targetStatus: 'DRAFT' | 'FINAL';
    signedSigners: BeritaAcaraSigner[];
  } | null>(null);

  // Print / PDF export state
  const [printingFromList, setPrintingFromList] = useState<BeritaAcara | null>(null);
  const [isExportingPdf, setIsExportingPdf] = useState(false);
  const [exportingRowId, setExportingRowId] = useState<string | null>(null);

  // Delete confirmation modal
  const [deleteTarget, setDeleteTarget] = useState<BeritaAcara | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  const summaryFileInputRef = useRef<HTMLInputElement>(null);
  const attachmentFileInputRef = useRef<HTMLInputElement>(null);

  const normalizedMyEmail = (currentUserEmail || '').trim().toLowerCase();
  const effectiveUid = auth.currentUser?.uid || currentUserUid;
  const isDraftCreator = !draft.id || Boolean(effectiveUid && draft.authorId === effectiveUid);

  const sortedUsers = useMemo(
    () =>
      [...users].sort((a, b) =>
        (a.name || a.email || '').localeCompare(b.name || b.email || '', 'id')
      ),
    [users]
  );

  // Pending BAs requiring current user's signature
  const pendingForMeList = useMemo(() => {
    if (!normalizedMyEmail) return [];
    return baList.filter((item) =>
      (item.signers || []).some(
        (s) =>
          s.user_email &&
          s.user_email.trim().toLowerCase() === normalizedMyEmail &&
          !s.signed_at
      )
    );
  }, [baList, normalizedMyEmail]);

  const myPendingSignersOnDraft = useMemo(() => {
    if (!normalizedMyEmail) return [];
    return (draft.signers || []).filter(
      (s) =>
        s.user_email &&
        s.user_email.trim().toLowerCase() === normalizedMyEmail &&
        !s.signed_at
    );
  }, [draft.signers, normalizedMyEmail]);

  const mySignedSignersOnDraft = useMemo(() => {
    if (!normalizedMyEmail) return [];
    return (draft.signers || []).filter(
      (s) =>
        s.user_email &&
        s.user_email.trim().toLowerCase() === normalizedMyEmail &&
        Boolean(s.signed_at)
    );
  }, [draft.signers, normalizedMyEmail]);

  // Keep non-creator preview synced with live Firestore updates
  useEffect(() => {
    if (mode !== 'editor' || !draft.id || isDraftCreator) return;
    const latest = baList.find((b) => b.id === draft.id);
    if (!latest) return;
    setDraft({
      ...latest,
      sirclo_parties: latest.sirclo_parties?.length ? latest.sirclo_parties : [],
      external_parties: latest.external_parties?.length ? latest.external_parties : [],
      signers: latest.signers?.length ? latest.signers : [],
      summary_tables: latest.summary_tables?.length ? latest.summary_tables : [],
      summary_images: latest.summary_images?.length ? latest.summary_images : [],
      attachment_tables: latest.attachment_tables?.length ? latest.attachment_tables : [],
      attachment_images: latest.attachment_images?.length ? latest.attachment_images : [],
    });
  }, [baList, mode, draft.id, isDraftCreator]);

  // Open a specific BA when clicked from notification bell
  useEffect(() => {
    if (!openBaIdRequest) return;
    const found = baList.find((b) => b.id === openBaIdRequest);
    if (found) {
      openEditEditor(found);
      onClearOpenBaIdRequest?.();
    }
  }, [openBaIdRequest, baList]);

  // Keep computed BA number, period_label, and optional email_subject in sync
  useEffect(() => {
    setDraft((prev) => {
      const nextPeriodLabel = getPeriodLabel(prev.period_month, prev.period_year);
      const nextBaNumber = formatBaNumber({
        subjectCode: prev.subject_code,
        externalPartyCode: prev.external_party_code,
        month: prev.period_month,
        year: prev.period_year,
        sequenceNumber: prev.sequence_number,
        isDraft: prev.sequence_number <= 0,
      });

      const suggestedEmail = buildSuggestedEmailSubject(
        prev.external_party_name,
        prev.subject_name,
        prev.period_month,
        prev.period_year
      );

      const shouldAutoEmail = !emailSubjectEditedManually && !prev.id;

      if (
        prev.period_label === nextPeriodLabel &&
        prev.ba_number === nextBaNumber &&
        (!shouldAutoEmail || prev.email_subject === suggestedEmail)
      ) {
        return prev;
      }

      return {
        ...prev,
        period_label: nextPeriodLabel,
        ba_number: nextBaNumber,
        ...(shouldAutoEmail ? { email_subject: suggestedEmail } : {}),
      };
    });
  }, [
    draft.subject_code,
    draft.external_party_code,
    draft.period_month,
    draft.period_year,
    draft.sequence_number,
    draft.external_party_name,
    draft.subject_name,
    emailSubjectEditedManually,
  ]);

  // Fetch estimated next sequence number whenever process, subject, or period changes
  useEffect(() => {
    if (mode !== 'editor') return;
    let cancelled = false;

    const loadEstimatedSeq = async () => {
      try {
        const seqId = buildBaSequenceDocId(
          draft.process_name,
          draft.subject_name,
          draft.period_year,
          draft.period_month
        );
        const snap = await getDoc(doc(db, 'metadata', seqId));
        if (cancelled) return;
        const lastSeq = snap.exists() ? Number(snap.data()?.last_sequence || 0) : 0;
        setEstimatedNextSeq(lastSeq + 1);
      } catch (err) {
        console.error('Gagal membaca estimasi nomor urut BA:', err);
        if (!cancelled) setEstimatedNextSeq(1);
      }
    };

    loadEstimatedSeq();
    return () => {
      cancelled = true;
    };
  }, [mode, draft.process_name, draft.subject_name, draft.period_year, draft.period_month]);

  const effectiveSearch = searchQuery.trim().toLowerCase();

  const subjectDropdownOptions = useMemo(() => {
    const map = new Map<string, BeritaAcaraDropdownOption>();
    const addOpt = (name: string, code: string) => {
      const cleanName = (name || '').trim();
      if (!cleanName) return;
      const key = cleanName.toLowerCase();
      if (!map.has(key)) {
        map.set(key, {
          name: cleanName,
          code: (code || getDefaultSubjectCode(cleanName)).trim().toUpperCase(),
        });
      }
    };
    SUBJECT_PRESETS.forEach((s) => addOpt(s.name, s.code));
    baSubjectOptions.forEach((s) => addOpt(s.name, s.code));
    baList.forEach((b) => addOpt(b.subject_name, b.subject_code));
    if (draft.subject_name) addOpt(draft.subject_name, draft.subject_code);
    return Array.from(map.values());
  }, [baSubjectOptions, baList, draft.subject_name, draft.subject_code]);

  const externalPartyDropdownOptions = useMemo(() => {
    const map = new Map<string, BeritaAcaraDropdownOption>();
    const addOpt = (name: string, code: string) => {
      const cleanName = (name || '').trim();
      if (!cleanName) return;
      const key = cleanName.toLowerCase();
      if (!map.has(key)) {
        map.set(key, {
          name: cleanName,
          code: (code || getDefaultExternalCode(cleanName)).trim().toUpperCase(),
        });
      }
    };
    baExternalPartyOptions.forEach((p) => addOpt(p.name, p.code));
    baList.forEach((b) => addOpt(b.external_party_name, b.external_party_code));
    if (draft.external_party_name) addOpt(draft.external_party_name, draft.external_party_code);
    return Array.from(map.values());
  }, [baExternalPartyOptions, baList, draft.external_party_name, draft.external_party_code]);

  const processDropdownOptions = useMemo(() => {
    const map = new Map<string, string>();
    const addProc = (name: string) => {
      const cleanName = (name || '').trim();
      if (!cleanName) return;
      const key = cleanName.toLowerCase();
      if (!map.has(key)) {
        map.set(key, cleanName);
      }
    };
    PROCESS_PRESETS.forEach((p) => addProc(p));
    baProcessOptions.forEach((p) => addProc(p));
    baList.forEach((b) => addProc(b.process_name));
    if (draft.process_name) addProc(draft.process_name);
    return Array.from(map.values());
  }, [baProcessOptions, baList, draft.process_name]);

  const processFilterOptions = useMemo(
    () =>
      Array.from(
        new Set([
          ...PROCESS_PRESETS,
          ...baProcessOptions,
          ...baList.map((b) => b.process_name).filter(Boolean),
        ])
      ).sort(),
    [baProcessOptions, baList]
  );

  const subjectFilterOptions = useMemo(
    () =>
      Array.from(
        new Set([
          ...subjectDropdownOptions.map((s) => s.name),
          ...baList.map((b) => b.subject_name).filter(Boolean),
        ])
      ).sort(),
    [subjectDropdownOptions, baList]
  );

  const externalPartyFilterOptions = useMemo(
    () =>
      Array.from(
        new Set([
          ...externalPartyDropdownOptions.map((e) => e.name),
          ...baList.map((b) => b.external_party_name).filter(Boolean),
        ])
      ).sort(),
    [externalPartyDropdownOptions, baList]
  );

  const toggleArrayItem = (
    setter: React.Dispatch<React.SetStateAction<string[]>>,
    item: string
  ) => {
    setter((prev) => (prev.includes(item) ? prev.filter((i) => i !== item) : [...prev, item]));
    setCurrentPage(1);
  };

  const getBaSignCategory = useCallback(
    (item: BeritaAcara): string => {
      const regSigners = (item.signers || []).filter((s) => Boolean(s.user_email));
      if (regSigners.length === 0) return 'Tanpa TTD Digital';
      const signedRegCount = regSigners.filter((s) => Boolean(s.signed_at)).length;
      if (signedRegCount === regSigners.length) return 'Lengkap';
      const needsMySign = regSigners.some(
        (s) => s.user_email?.trim().toLowerCase() === normalizedMyEmail && !s.signed_at
      );
      if (needsMySign) return 'Menunggu TTD Saya';
      return 'Belum Lengkap';
    },
    [normalizedMyEmail]
  );

  const activeFiltersCount =
    selectedStatuses.length +
    selectedProcesses.length +
    selectedSubjects.length +
    selectedExternalParties.length +
    selectedSignStatuses.length;

  useEffect(() => {
    setCurrentPage(1);
  }, [searchQuery]);

  const filteredList = useMemo(() => {
    let filtered = [...baList];

    if (effectiveSearch) {
      filtered = filtered.filter(
        (item) =>
          item.ba_number?.toLowerCase().includes(effectiveSearch) ||
          item.process_name?.toLowerCase().includes(effectiveSearch) ||
          item.subject_name?.toLowerCase().includes(effectiveSearch) ||
          item.external_party_name?.toLowerCase().includes(effectiveSearch) ||
          item.external_party_type?.toLowerCase().includes(effectiveSearch) ||
          item.email_subject?.toLowerCase().includes(effectiveSearch) ||
          item.period_label?.toLowerCase().includes(effectiveSearch) ||
          item.created_by?.toLowerCase().includes(effectiveSearch)
      );
    }

    if (selectedStatuses.length > 0) {
      filtered = filtered.filter((item) => selectedStatuses.includes(item.status));
    }
    if (selectedProcesses.length > 0) {
      filtered = filtered.filter((item) => selectedProcesses.includes(item.process_name));
    }
    if (selectedSubjects.length > 0) {
      filtered = filtered.filter((item) => selectedSubjects.includes(item.subject_name));
    }
    if (selectedExternalParties.length > 0) {
      filtered = filtered.filter((item) =>
        selectedExternalParties.includes(item.external_party_name)
      );
    }
    if (selectedSignStatuses.length > 0) {
      filtered = filtered.filter((item) =>
        selectedSignStatuses.includes(getBaSignCategory(item))
      );
    }

    if (dateFilter !== 'all') {
      const now = new Date();
      let start = new Date(0);
      let end = new Date();
      end.setHours(23, 59, 59, 999);

      if (dateFilter === 'today') {
        start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      } else if (dateFilter === 'last7') {
        start = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
        start.setHours(0, 0, 0, 0);
      } else if (dateFilter === 'thisMonth') {
        start = new Date(now.getFullYear(), now.getMonth(), 1);
      } else if (dateFilter === 'lastMonth') {
        start = new Date(now.getFullYear(), now.getMonth() - 1, 1);
        end = new Date(now.getFullYear(), now.getMonth(), 0);
        end.setHours(23, 59, 59, 999);
      } else if (dateFilter === 'thisYear') {
        start = new Date(now.getFullYear(), 0, 1);
      } else if (dateFilter === 'lastYear') {
        start = new Date(now.getFullYear() - 1, 0, 1);
        end = new Date(now.getFullYear() - 1, 11, 31);
        end.setHours(23, 59, 59, 999);
      } else if (dateFilter === 'semester1') {
        start = new Date(now.getFullYear(), 0, 1);
        end = new Date(now.getFullYear(), 5, 30);
        end.setHours(23, 59, 59, 999);
      } else if (dateFilter === 'semester2') {
        start = new Date(now.getFullYear(), 6, 1);
        end = new Date(now.getFullYear(), 11, 31);
        end.setHours(23, 59, 59, 999);
      } else if (dateFilter === 'custom') {
        if (startDate) {
          start = new Date(startDate);
          start.setHours(0, 0, 0, 0);
        }
        if (endDate) {
          end = new Date(endDate);
          end.setHours(23, 59, 59, 999);
        }
      }

      filtered = filtered.filter((item) => {
        if (!item.ba_date) return false;
        const itemDate = new Date(item.ba_date);
        return itemDate >= start && itemDate <= end;
      });
    }

    filtered.sort((a, b) => {
      if (sortField === 'ttd_digital') {
        const regA = (a.signers || []).filter((s) => Boolean(s.user_email));
        const regB = (b.signers || []).filter((s) => Boolean(s.user_email));
        const ratioA =
          regA.length === 0 ? -1 : regA.filter((s) => Boolean(s.signed_at)).length / regA.length;
        const ratioB =
          regB.length === 0 ? -1 : regB.filter((s) => Boolean(s.signed_at)).length / regB.length;
        return sortOrder === 'asc' ? ratioA - ratioB : ratioB - ratioA;
      }

      let valA: string | number = '';
      let valB: string | number = '';

      if (sortField === 'period_label') {
        valA = `${a.period_year}-${String(a.period_month).padStart(2, '0')}`;
        valB = `${b.period_year}-${String(b.period_month).padStart(2, '0')}`;
      } else if (sortField === 'process_name') {
        valA = `${a.process_name || ''} ${a.subject_name || ''}`;
        valB = `${b.process_name || ''} ${b.subject_name || ''}`;
      } else if (sortField === 'external_party_name') {
        valA = `${a.external_party_type || ''} ${a.external_party_name || ''}`;
        valB = `${b.external_party_type || ''} ${b.external_party_name || ''}`;
      } else {
        valA = (a[sortField] as string) || '';
        valB = (b[sortField] as string) || '';
      }

      return sortOrder === 'asc'
        ? String(valA).localeCompare(String(valB), undefined, { numeric: true, sensitivity: 'base' })
        : String(valB).localeCompare(String(valA), undefined, { numeric: true, sensitivity: 'base' });
    });

    return filtered;
  }, [
    baList,
    effectiveSearch,
    selectedStatuses,
    selectedProcesses,
    selectedSubjects,
    selectedExternalParties,
    selectedSignStatuses,
    getBaSignCategory,
    dateFilter,
    startDate,
    endDate,
    sortField,
    sortOrder,
  ]);

  const totalPages = Math.max(1, Math.ceil(filteredList.length / rowsPerPage));
  const safeCurrentPage = Math.min(currentPage, totalPages);
  const currentData = useMemo(() => {
    const start = (safeCurrentPage - 1) * rowsPerPage;
    return filteredList.slice(start, start + rowsPerPage);
  }, [filteredList, safeCurrentPage, rowsPerPage]);

  const handleSort = (field: SortableBaField) => {
    if (isResizingRef.current) return;
    if (sortField === field) {
      setSortOrder((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortField(field);
      setSortOrder('asc');
    }
  };

  const handleMouseMove = useCallback(
    (e: MouseEvent) => {
      if (!resizingCol) return;
      isResizingRef.current = true;
      const diff = e.clientX - resizingCol.startX;
      const newWidth = Math.max(60, resizingCol.startWidth + diff);
      setColWidths((prev) => ({ ...prev, [resizingCol.key]: newWidth }));
    },
    [resizingCol]
  );

  const handleMouseUp = useCallback(() => {
    setResizingCol(null);
    setTimeout(() => {
      isResizingRef.current = false;
    }, 50);
  }, []);

  useEffect(() => {
    if (resizingCol) {
      document.addEventListener('mousemove', handleMouseMove);
      document.addEventListener('mouseup', handleMouseUp);
    } else {
      document.removeEventListener('mousemove', handleMouseMove);
      document.removeEventListener('mouseup', handleMouseUp);
    }
    return () => {
      document.removeEventListener('mousemove', handleMouseMove);
      document.removeEventListener('mouseup', handleMouseUp);
    };
  }, [resizingCol, handleMouseMove, handleMouseUp]);

  const handleExportCsv = () => {
    const headers = [
      'Nomor BA',
      'Proses',
      'Subjek',
      'Tipe Pihak Eksternal',
      'Pihak Eksternal',
      'Periode',
      'Tanggal BA',
      'Status',
      'TTD Digital',
      'Subject Email',
      'Dibuat Oleh',
    ];
    const esc = (val: string) => `"${(val || '').replace(/"/g, '""')}"`;
    const rows = filteredList.map((item) => {
      const regSigners = (item.signers || []).filter((s) => Boolean(s.user_email));
      const signedRegCount = regSigners.filter((s) => Boolean(s.signed_at)).length;
      const ttdStr = regSigners.length === 0 ? '-' : `${signedRegCount}/${regSigners.length}`;
      return [
        esc(item.ba_number),
        esc(item.process_name),
        esc(item.subject_name),
        esc(item.external_party_type),
        esc(item.external_party_name),
        esc(item.period_label || getPeriodLabel(item.period_month, item.period_year)),
        esc(item.ba_date || ''),
        esc(item.status === 'FINAL' ? 'Final' : 'Draft'),
        esc(ttdStr),
        esc(item.email_subject || ''),
        esc(item.created_by || ''),
      ].join(',');
    });
    const csvContent = [headers.join(','), ...rows].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `berita_acara_export_${getJakartaTodayDateStr()}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const openNewEditor = () => {
    const baseDraft = createEmptyDraft();
    const firstProcess = processDropdownOptions[0] || 'Rekonsiliasi';
    const firstSubject = subjectDropdownOptions[0] || {
      name: 'Monthly Stock Take',
      code: 'MST',
    };
    const firstExternal = externalPartyDropdownOptions[0];
    setDraft({
      ...baseDraft,
      process_name: firstProcess,
      subject_name: firstSubject.name,
      subject_code: firstSubject.code,
      external_party_name: firstExternal ? firstExternal.name : '',
      external_party_code: firstExternal ? firstExternal.code : 'EXT',
    });
    setEmailSubjectEditedManually(false);
    setShowAdvancedTexts(false);
    setMobilePane('form');
    setMode('editor');
  };

  useImperativeHandle(ref, () => ({
    openAddModal: openNewEditor,
  }));

  const openEditEditor = (item: BeritaAcara) => {
    const canEdit = Boolean(effectiveUid && item.authorId === effectiveUid);
    setDraft({
      ...item,
      signature_columns: item.signature_columns || 3,
      signature_align: item.signature_align || 'left',
      signature_scale: item.signature_scale || 100,
      signature_top_spacing: item.signature_top_spacing ?? 0,
      sirclo_parties: item.sirclo_parties?.length ? item.sirclo_parties : [],
      external_parties: item.external_parties?.length ? item.external_parties : [],
      signers: item.signers?.length ? item.signers : [],
      summary_tables: item.summary_tables?.length ? item.summary_tables : [],
      summary_images: item.summary_images?.length ? item.summary_images : [],
      attachment_tables: item.attachment_tables?.length ? item.attachment_tables : [],
      attachment_images: item.attachment_images?.length ? item.attachment_images : [],
    });
    setEmailSubjectEditedManually(Boolean(item.email_subject));
    setShowAdvancedTexts(Boolean(item.intro_purpose_text || item.closing_text));
    setMobilePane(canEdit ? 'form' : 'preview');
    setMode('editor');
  };

  const duplicateToNewEditor = (item: BeritaAcara) => {
    const today = getJakartaTodayDateStr();
    const [yrStr, moStr] = today.split('-');
    const year = Number(yrStr) || item.period_year;
    const month = Number(moStr) || item.period_month;

    setDraft({
      ...item,
      id: undefined,
      authorId: undefined,
      created_by: undefined,
      created_at: undefined,
      updated_at: undefined,
      sequence_number: 0,
      status: 'DRAFT',
      period_month: month,
      period_year: year,
      period_label: getPeriodLabel(month, year),
      ba_date: today,
      signers: (item.signers || []).map((s) => {
        const cleaned: BeritaAcaraSigner = {
          id: s.id,
          role_label: s.role_label,
          party_side: s.party_side,
          name: s.name,
          title: s.title,
          is_certified: false,
        };
        if (s.user_email) cleaned.user_email = s.user_email;
        if (s.user_name) cleaned.user_name = s.user_name;
        if (!s.is_certified && s.signature_image) cleaned.signature_image = s.signature_image;
        if (s.signature_scale !== undefined) cleaned.signature_scale = s.signature_scale;
        if (s.signature_offset_x !== undefined) cleaned.signature_offset_x = s.signature_offset_x;
        if (s.signature_offset_y !== undefined) cleaned.signature_offset_y = s.signature_offset_y;
        return cleaned;
      }),
      signature_columns: item.signature_columns || 3,
      signature_align: item.signature_align || 'left',
      signature_scale: item.signature_scale || 100,
      signature_top_spacing: item.signature_top_spacing ?? 0,
      ba_number: formatBaNumber({
        subjectCode: item.subject_code,
        externalPartyCode: item.external_party_code,
        month,
        year,
        sequenceNumber: 0,
        isDraft: true,
      }),
      email_subject: buildSuggestedEmailSubject(
        item.external_party_name,
        item.subject_name,
        month,
        year
      ),
    });
    setEmailSubjectEditedManually(false);
    setShowAdvancedTexts(Boolean(item.intro_purpose_text || item.closing_text));
    setMobilePane('form');
    setMode('editor');
    toast.success('Template BA diduplikasi sebagai draft baru.');
  };

  const handleExportPdf = async (
    baData: BeritaAcaraPdfInput,
    seqOverride?: number,
    rowId?: string
  ) => {
    if (isExportingPdf) return;
    setIsExportingPdf(true);
    if (rowId) setExportingRowId(rowId);
    try {
      const filename = await exportBeritaAcaraToPdf(baData, seqOverride);
      toast.success(`PDF berhasil diunduh: ${filename}`);
    } catch (err: any) {
      console.error('Export PDF BA error:', err);
      toast.error(err?.message || 'Gagal membuat file PDF Berita Acara.');
    } finally {
      setIsExportingPdf(false);
      setExportingRowId(null);
    }
  };

  const handleBrowserPrint = async (
    baData: BeritaAcaraPdfInput,
    seqOverride?: number,
    fromListItem?: BeritaAcara
  ) => {
    const isInsideIframe = (() => {
      try {
        return window.self !== window.top;
      } catch {
        return true;
      }
    })();

    if (isInsideIframe) {
      toast('Dialog cetak browser diblokir di mode pratinjau; mengunduh file PDF...', {
        icon: '📄',
      });
      await handleExportPdf(baData, seqOverride, fromListItem?.id);
      return;
    }

    if (fromListItem) {
      setPrintingFromList(fromListItem);
      setTimeout(() => {
        window.print();
      }, 120);
    } else {
      window.print();
    }
  };

  const handlePrintBaFromList = (item: BeritaAcara) => {
    void handleExportPdf(item, item.sequence_number, item.id);
  };

  const handleSelectSubject = (selectedName: string) => {
    const found = subjectDropdownOptions.find(
      (opt) => opt.name.toLowerCase() === selectedName.trim().toLowerCase()
    );
    setDraft((prev) => ({
      ...prev,
      subject_name: found ? found.name : selectedName,
      subject_code: found ? found.code : getDefaultSubjectCode(selectedName),
    }));
  };

  const handleSelectExternalParty = (selectedName: string) => {
    if (!selectedName) {
      setDraft((prev) => ({
        ...prev,
        external_party_name: '',
        external_party_code: 'EXT',
      }));
      return;
    }
    const found = externalPartyDropdownOptions.find(
      (opt) => opt.name.toLowerCase() === selectedName.trim().toLowerCase()
    );
    setDraft((prev) => ({
      ...prev,
      external_party_name: found ? found.name : selectedName,
      external_party_code: found ? found.code : getDefaultExternalCode(selectedName),
    }));
  };

  const openAddOptionModal = (type: 'process' | 'subject' | 'external') => {
    setAddOptionModal({ type });
    setNewOptionName('');
    setNewOptionCode('');
  };

  const handleSaveDropdownOption = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!addOptionModal) return;

    const trimmedName = newOptionName.trim();
    const trimmedCode = newOptionCode.trim().toUpperCase();
    if (!trimmedName) {
      toast.error(
        addOptionModal.type === 'process'
          ? 'Nama Proses wajib diisi.'
          : addOptionModal.type === 'subject'
          ? 'Nama Subjek wajib diisi.'
          : 'Nama Pihak Eksternal wajib diisi.'
      );
      return;
    }
    if (addOptionModal.type !== 'process' && !trimmedCode) {
      toast.error('Singkatan wajib diisi.');
      return;
    }

    setIsSavingOption(true);
    try {
      if (addOptionModal.type === 'process') {
        const mergedProcesses = [
          ...baProcessOptions.filter(
            (item) => item.trim().toLowerCase() !== trimmedName.toLowerCase()
          ),
          trimmedName,
        ];

        try {
          await setDoc(
            doc(db, 'metadata', 'dropdowns'),
            { ba_processes: mergedProcesses },
            { merge: true }
          );
        } catch (err) {
          handleFirestoreError(err, OperationType.WRITE, 'metadata/dropdowns');
        }

        setDraft((prev) => ({
          ...prev,
          process_name: trimmedName,
        }));
        toast.success(`Proses "${trimmedName}" ditambahkan.`);
        setAddOptionModal(null);
        return;
      }

      const isSubject = addOptionModal.type === 'subject';
      const fieldKey = isSubject ? 'ba_subjects' : 'ba_external_parties';
      const existingList = isSubject ? baSubjectOptions : baExternalPartyOptions;

      const merged = [
        ...existingList.filter(
          (item) => item.name.trim().toLowerCase() !== trimmedName.toLowerCase()
        ),
        { name: trimmedName, code: trimmedCode },
      ];

      try {
        await setDoc(
          doc(db, 'metadata', 'dropdowns'),
          { [fieldKey]: merged },
          { merge: true }
        );
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, 'metadata/dropdowns');
      }

      if (isSubject) {
        setDraft((prev) => ({
          ...prev,
          subject_name: trimmedName,
          subject_code: trimmedCode,
        }));
      } else {
        setDraft((prev) => ({
          ...prev,
          external_party_name: trimmedName,
          external_party_code: trimmedCode,
        }));
      }

      toast.success(
        isSubject
          ? `Subjek "${trimmedName} (${trimmedCode})" ditambahkan.`
          : `Pihak Eksternal "${trimmedName} (${trimmedCode})" ditambahkan.`
      );
      setAddOptionModal(null);
    } catch (err: any) {
      console.error('Failed to save BA dropdown option:', err);
      toast.error(err?.message || 'Gagal menyimpan pilihan dropdown.');
    } finally {
      setIsSavingOption(false);
    }
  };

  const handleUploadFiles = async (
    files: FileList | null,
    target: 'summary' | 'attachment'
  ) => {
    if (!files || files.length === 0) return;

    const setBusy = target === 'summary' ? setIsParsingSummary : setIsParsingAttachment;
    setBusy(true);

    try {
      const addedTables: BeritaAcaraTableBlock[] = [];
      const addedImages: BeritaAcaraImageItem[] = [];

      for (const file of Array.from(files)) {
        const lower = file.name.toLowerCase();
        if (lower.endsWith('.xlsx') || lower.endsWith('.xls') || lower.endsWith('.csv')) {
          const parsedBlocks = await parseSpreadsheetFile(file);
          if (parsedBlocks.length === 0) {
            toast.error(`File "${file.name}" tidak memiliki data tabel yang terbaca.`);
          } else {
            addedTables.push(...parsedBlocks);
          }
        } else if (
          lower.endsWith('.png') ||
          lower.endsWith('.jpg') ||
          lower.endsWith('.jpeg') ||
          lower.endsWith('.webp')
        ) {
          const dataUrl = await compressImageFile(file, {
            maxWidth: 1400,
            quality: 0.84,
            preserveTransparency: false,
          });
          addedImages.push({
            id: `img_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            name: file.name,
            data_url: dataUrl,
            caption: '',
          });
        } else {
          toast.error(`Format file "${file.name}" tidak didukung. Gunakan Excel, CSV, atau Gambar.`);
        }
      }

      if (addedTables.length > 0 || addedImages.length > 0) {
        setDraft((prev) => {
          const prevTables = target === 'summary' ? prev.summary_tables : prev.attachment_tables;
          const prevImages = target === 'summary' ? prev.summary_images : prev.attachment_images;
          const nextTables = [...prevTables, ...addedTables];
          const nextImages = [...prevImages, ...addedImages];
          const nextMode: 'table' | 'image' | 'both' =
            nextTables.length > 0 && nextImages.length > 0
              ? 'both'
              : nextImages.length > 0
              ? 'image'
              : 'table';

          if (target === 'summary') {
            return {
              ...prev,
              summary_tables: nextTables,
              summary_images: nextImages,
              summary_mode: nextMode,
            };
          }
          return {
            ...prev,
            attachment_tables: nextTables,
            attachment_images: nextImages,
            attachment_mode: nextMode,
          };
        });

        const parts: string[] = [];
        if (addedTables.length > 0) parts.push(`${addedTables.length} tabel`);
        if (addedImages.length > 0) parts.push(`${addedImages.length} gambar`);
        toast.success(`Berhasil menambahkan ${parts.join(' dan ')} ke ${target === 'summary' ? 'Summary' : 'Lampiran'}.`);
      }
    } catch (err: any) {
      console.error('Upload parse error:', err);
      toast.error(err?.message || 'Gagal memproses file yang diunggah.');
    } finally {
      setBusy(false);
    }
  };

  const handleSignerSignatureUpload = async (signerId: string, file: File | undefined) => {
    if (!file) return;
    try {
      const dataUrl = await compressImageFile(file, {
        maxWidth: 420,
        quality: 0.9,
        preserveTransparency: true,
      });
      setDraft((prev) => ({
        ...prev,
        signers: prev.signers.map((s) =>
          s.id === signerId ? { ...s, signature_image: dataUrl } : s
        ),
      }));
      toast.success('Gambar tanda tangan ditambahkan.');
    } catch (err) {
      toast.error('Gagal mengunggah gambar tanda tangan.');
    }
  };

  const moveSigner = (index: number, direction: -1 | 1) => {
    setDraft((prev) => {
      const next = [...prev.signers];
      const targetIndex = index + direction;
      if (targetIndex < 0 || targetIndex >= next.length) return prev;
      [next[index], next[targetIndex]] = [next[targetIndex], next[index]];
      return { ...prev, signers: next };
    });
  };

  const sendBaSignerNotifications = async (params: {
    baId: string;
    baNumber: string;
    subjectName: string;
    externalPartyName: string;
    signers: BeritaAcaraSigner[];
    isRevision?: boolean;
  }): Promise<number> => {
    const pendingRegistered = (params.signers || []).filter(
      (s) => s.user_email && !s.signed_at
    );
    if (pendingRegistered.length === 0) return 0;

    const batch = writeBatch(db);
    const seenEmails = new Set<string>();
    let count = 0;

    for (const signer of pendingRegistered) {
      const emailLower = signer.user_email!.trim().toLowerCase();
      if (seenEmails.has(emailLower)) continue;
      seenEmails.add(emailLower);

      const matchedUser = users.find((u) => u.email.trim().toLowerCase() === emailLower);
      const recipientName = matchedUser?.name || signer.user_name || signer.name;
      if (!recipientName) continue;

      const safeEmail = emailLower.replace(/[^a-z0-9]/g, '_');
      const notifId = `ba_sign_${params.baId}_${safeEmail}`;
      batch.set(
        doc(db, 'notifications', notifId),
        {
          recipient: recipientName,
          recipient_email: signer.user_email,
          title: params.isRevision
            ? `Tanda Tangan Ulang BA ${params.baNumber}`
            : `Permintaan Tanda Tangan BA ${params.baNumber}`,
          message: params.isRevision
            ? `BA ${params.baNumber} (${params.subjectName} - ${
                params.externalPartyName
              }) telah diperbarui oleh pembuat sehingga tanda tangan Anda (${
                signer.role_label || 'Mengetahui'
              }) di-reset. Silakan tinjau & tandatangani kembali.`
            : `Anda terdaftar sebagai penandatangan (${
                signer.role_label || 'Mengetahui'
              }) pada BA ${params.baNumber} (${params.subjectName} - ${
                params.externalPartyName
              }). Klik untuk menandatangani.`,
          type: 'Berita Acara',
          ba_id: params.baId,
          ba_number: params.baNumber,
          read: false,
          created_at: serverTimestamp(),
        },
        { merge: true }
      );
      count++;
    }

    if (count > 0) {
      await batch.commit();
    }
    return count;
  };

  const handleManualSendSignerNotifs = async () => {
    if (!draft.id) {
      toast.error('Simpan Berita Acara terlebih dahulu sebelum mengirim notifikasi TTD.');
      return;
    }
    setIsSendingSignNotifs(true);
    try {
      const count = await sendBaSignerNotifications({
        baId: draft.id,
        baNumber: draft.ba_number,
        subjectName: draft.subject_name,
        externalPartyName: draft.external_party_name,
        signers: draft.signers,
      });
      if (count > 0) {
        toast.success(`Notifikasi tanda tangan dikirim ke ${count} penandatangan terdaftar.`);
      } else {
        toast('Semua penandatangan terdaftar sudah menandatangani dokumen ini.');
      }
    } catch (err: any) {
      console.error('Failed to send BA signer notifications:', err);
      toast.error(err?.message || 'Gagal mengirim notifikasi tanda tangan.');
    } finally {
      setIsSendingSignNotifs(false);
    }
  };

  const handleSignBaSlot = async (signatureDataUrl: string, targetSignerId?: string) => {
    if (!normalizedMyEmail) {
      toast.error('Email akun tidak ditemukan.');
      return;
    }

    const now = new Date();
    const nowIso = now.toISOString();
    const formattedTimestamp = formatCertifiedTimestamp(now);
    const uid = auth.currentUser?.uid || currentUserUid;

    const applySignatureToSignersList = (list: BeritaAcaraSigner[]) =>
      list.map((s) => {
        const isMyEmail =
          s.user_email && s.user_email.trim().toLowerCase() === normalizedMyEmail;
        const matchesTarget = targetSignerId ? s.id === targetSignerId : isMyEmail && !s.signed_at;
        if (!isMyEmail || !matchesTarget) return s;
        const {
          signature_scale: _sc,
          signature_offset_x: _ox,
          signature_offset_y: _oy,
          ...rest
        } = s;
        return {
          ...rest,
          signature_image: signatureDataUrl,
          signed_at: nowIso,
          signed_at_display: formattedTimestamp,
          signed_by_uid: uid,
          signed_by_email: currentUserEmail,
          is_certified: true,
        };
      });

    // If new unsaved draft, update locally cleanly
    if (!draft.id) {
      setDraft((prev) => ({
        ...prev,
        signers: applySignatureToSignersList(prev.signers),
      }));
      toast.success('Tanda tangan digital ICSystem Certified diterapkan pada draft.');
      return;
    }

    setIsSigningBa(true);
    try {
      const baRef = doc(db, 'berita_acara', draft.id);
      let updatedSigners: BeritaAcaraSigner[] = [];

      try {
        updatedSigners = await runTransaction(db, async (tx) => {
          const snap = await tx.get(baRef);
          if (!snap.exists()) {
            throw new Error('Dokumen Berita Acara tidak ditemukan.');
          }
          const existing = snap.data() as BeritaAcara;
          const nextSigners = stripUndefinedDeep(applySignatureToSignersList(existing.signers || []));
          tx.update(baRef, {
            signers: nextSigners,
            updated_at: serverTimestamp(),
          });
          return nextSigners;
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `berita_acara/${draft.id}`);
      }

      setDraft((prev) => ({
        ...prev,
        signers: updatedSigners,
      }));

      // Log signing activity
      try {
        await addDoc(collection(db, 'activity_log'), {
          task_id: draft.id,
          user: currentUserName,
          action: 'Signed Berita Acara',
          details: `${draft.ba_number} (ICSystem Certified • ${formattedTimestamp})`,
          created_at: serverTimestamp(),
        });
      } catch (logErr) {
        console.warn('Activity log sign write skipped:', logErr);
      }

      // Mark signer's request notification as read (best effort)
      try {
        const safeEmail = normalizedMyEmail.replace(/[^a-z0-9]/g, '_');
        await updateDoc(doc(db, 'notifications', `ba_sign_${draft.id}_${safeEmail}`), {
          read: true,
        });
      } catch {
        // Notification doc may not exist if signed directly
      }

      // Notify BA creator if signed by someone else
      if (draft.created_by && draft.created_by !== currentUserName) {
        try {
          const safeSigner = normalizedMyEmail.replace(/[^a-z0-9]/g, '_');
          await setDoc(
            doc(db, 'notifications', `ba_signed_${draft.id}_${safeSigner}`),
            {
              recipient: draft.created_by,
              title: `BA ${draft.ba_number} Ditandatangani`,
              message: `${currentUserName} telah menandatangani Berita Acara ${draft.ba_number} secara digital (ICSystem Certified).`,
              type: 'Berita Acara',
              ba_id: draft.id,
              ba_number: draft.ba_number,
              read: false,
              created_at: serverTimestamp(),
            },
            { merge: true }
          );
        } catch (notifErr) {
          console.warn('Creator signed notification skipped:', notifErr);
        }
      }

      toast.success('Berita Acara berhasil ditandatangani (ICSystem Certified).');
    } catch (err: any) {
      console.error('Failed to digitally sign BA:', err);
      toast.error(err?.message || 'Gagal menandatangani Berita Acara.');
    } finally {
      setIsSigningBa(false);
    }
  };

  const handleTriggerSignNow = (signerId?: string) => {
    if (!myDigitalSignature) {
      setPendingSignSetupTarget({ signerId });
      setIsSignatureModalOpen(true);
      return;
    }
    setSignConfirmModal({ signerId });
  };

  const validateDraftForSave = (): string | null => {
    if (!draft.process_name.trim()) {
      toast.error('Proses yang dijalankan wajib diisi.');
      return null;
    }
    if (!draft.subject_name.trim() || !draft.subject_code.trim()) {
      toast.error('Subjek proses dan singkatan subjek wajib diisi.');
      return null;
    }
    if (!draft.external_party_type.trim() || !draft.external_party_name.trim() || !draft.external_party_code.trim()) {
      toast.error('Pihak eksternal, nama pihak eksternal, dan singkatannya wajib diisi.');
      return null;
    }

    const uid = auth.currentUser?.uid || currentUserUid;
    if (!uid) {
      toast.error('Sesi pengguna tidak ditemukan. Silakan login ulang.');
      return null;
    }

    if (draft.id && draft.authorId !== uid) {
      toast.error('Hanya pembuat Berita Acara yang dapat mengedit dokumen ini.');
      return null;
    }

    return uid;
  };

  const getSignedSignersOnExistingBa = (): BeritaAcaraSigner[] => {
    if (!draft.id) return [];
    const liveDoc = baList.find((b) => b.id === draft.id);
    const signedMap = new Map<string, BeritaAcaraSigner>();
    for (const s of liveDoc?.signers || []) {
      if (s.signed_at || s.is_certified) {
        signedMap.set(s.id, s);
      }
    }
    for (const s of draft.signers || []) {
      if (s.signed_at || s.is_certified) {
        signedMap.set(s.id, s);
      }
    }
    return Array.from(signedMap.values());
  };

  const resetSignersDigitalSignatures = (signers: BeritaAcaraSigner[]): BeritaAcaraSigner[] =>
    signers.map((s) => {
      const wasDigitallySigned = Boolean(s.signed_at || s.is_certified);
      const isRegistered = Boolean(s.user_email);
      if (!wasDigitallySigned && !(isRegistered && s.signature_image)) {
        return s;
      }
      const {
        signature_image: _si,
        signed_at: _sa,
        signed_at_display: _sad,
        signed_by_uid: _sbu,
        signed_by_email: _sbe,
        signature_scale: _sc,
        signature_offset_x: _ox,
        signature_offset_y: _oy,
        ...rest
      } = s;
      return {
        ...rest,
        is_certified: false,
      };
    });

  const handleRequestSaveBa = (targetStatus: 'DRAFT' | 'FINAL') => {
    if (!validateDraftForSave()) return;

    const signedSigners = getSignedSignersOnExistingBa();
    if (draft.id && (targetStatus === 'FINAL' || signedSigners.length > 0)) {
      setSaveConfirmModal({
        targetStatus,
        signedSigners,
      });
      return;
    }

    void executeSaveBa(targetStatus, false);
  };

  const executeSaveBa = async (
    targetStatus: 'DRAFT' | 'FINAL',
    resetExistingSignatures: boolean
  ) => {
    const uid = validateDraftForSave();
    if (!uid) return;

    setIsSaving(true);
    try {
      let assignedSeq = draft.sequence_number || 0;

      // Atomically allocate sequence number when finalizing for the first time
      if (targetStatus === 'FINAL' && assignedSeq <= 0) {
        const seqDocId = buildBaSequenceDocId(
          draft.process_name,
          draft.subject_name,
          draft.period_year,
          draft.period_month
        );
        const seqRef = doc(db, 'metadata', seqDocId);
        try {
          assignedSeq = await runTransaction(db, async (tx) => {
            const snap = await tx.get(seqRef);
            const currentVal = snap.exists() ? Number(snap.data()?.last_sequence || 0) : 0;
            const nextVal = currentVal + 1;
            tx.set(
              seqRef,
              {
                last_sequence: nextVal,
                process_name: draft.process_name.trim(),
                subject_name: draft.subject_name.trim(),
                period_year: draft.period_year,
                period_month: draft.period_month,
                updated_at: serverTimestamp(),
              },
              { merge: true }
            );
            return nextVal;
          });
        } catch (err) {
          handleFirestoreError(err, OperationType.WRITE, `metadata/${seqDocId}`);
        }
      }

      const finalBaNumber = formatBaNumber({
        subjectCode: draft.subject_code,
        externalPartyCode: draft.external_party_code,
        month: draft.period_month,
        year: draft.period_year,
        sequenceNumber: assignedSeq,
        isDraft: targetStatus === 'DRAFT' && assignedSeq <= 0,
      });

      const periodLabel = getPeriodLabel(draft.period_month, draft.period_year);

      const preparedSigners =
        draft.id && resetExistingSignatures
          ? resetSignersDigitalSignatures(draft.signers)
          : draft.signers;

      // Guard approximate payload size (< 900KB for Firestore safety) & strip any undefined fields
      const approxPayload = stripUndefinedDeep({
        ba_number: finalBaNumber,
        sequence_number: assignedSeq,
        process_name: draft.process_name.trim().slice(0, 100),
        subject_name: draft.subject_name.trim().slice(0, 120),
        subject_code: draft.subject_code.trim().toUpperCase().slice(0, 20),
        external_party_type: draft.external_party_type.trim().slice(0, 50),
        external_party_name: draft.external_party_name.trim().slice(0, 120),
        external_party_code: draft.external_party_code.trim().toUpperCase().slice(0, 30),
        period_month: Number(draft.period_month),
        period_year: Number(draft.period_year),
        period_label: periodLabel.slice(0, 40),
        ba_date: (draft.ba_date || getJakartaTodayDateStr()).slice(0, 30),
        location: (draft.location || 'Tangerang').trim().slice(0, 80),
        reconciliation_start_date: (draft.reconciliation_start_date || draft.ba_date).slice(0, 30),
        reconciliation_end_date: (draft.reconciliation_end_date || draft.ba_date).slice(0, 30),
        intro_purpose_text: (draft.intro_purpose_text || '').trim().slice(0, 1000),
        closing_text: (draft.closing_text || '').trim().slice(0, 1000),
        sirclo_parties: draft.sirclo_parties.slice(0, 20),
        external_parties: draft.external_parties.slice(0, 20),
        signers: preparedSigners.slice(0, 30),
        signature_columns: draft.signature_columns || 3,
        signature_align: draft.signature_align || 'left',
        signature_scale: draft.signature_scale || 100,
        signature_top_spacing: draft.signature_top_spacing ?? 0,
        summary_mode: draft.summary_mode,
        summary_tables: draft.summary_tables.slice(0, 20),
        summary_images: draft.summary_images.slice(0, 10),
        attachment_mode: draft.attachment_mode,
        attachment_tables: draft.attachment_tables.slice(0, 20),
        attachment_images: draft.attachment_images.slice(0, 10),
        email_subject: (draft.email_subject || '').trim().slice(0, 250),
        status: targetStatus,
      });

      const estimatedBytes = new Blob([JSON.stringify(approxPayload)]).size;
      if (estimatedBytes > 900_000) {
        toast.error(
          'Ukuran lampiran atau gambar terlalu besar untuk disimpan (>900KB). Kurangi jumlah gambar atau baris tabel.'
        );
        setIsSaving(false);
        return;
      }

      if (draft.id) {
        const docPath = `berita_acara/${draft.id}`;
        try {
          await updateDoc(doc(db, 'berita_acara', draft.id), {
            ...approxPayload,
            authorId: draft.authorId || uid,
            created_by: draft.created_by || currentUserName,
            updated_at: serverTimestamp(),
          });
        } catch (err) {
          handleFirestoreError(err, OperationType.UPDATE, docPath);
        }

        try {
          await addDoc(collection(db, 'activity_log'), {
            task_id: draft.id,
            user: currentUserName,
            action: resetExistingSignatures
              ? 'Updated Berita Acara (Reset TTD)'
              : 'Updated Berita Acara',
            details: `${finalBaNumber} (${targetStatus})`,
            created_at: serverTimestamp(),
          });
        } catch (logErr) {
          console.warn('Activity log write skipped:', logErr);
        }

        setDraft((prev) => ({
          ...prev,
          ...approxPayload,
        }));

        let notifiedCount = 0;
        if (targetStatus === 'FINAL') {
          try {
            notifiedCount = await sendBaSignerNotifications({
              baId: draft.id,
              baNumber: finalBaNumber,
              subjectName: approxPayload.subject_name,
              externalPartyName: approxPayload.external_party_name,
              signers: approxPayload.signers,
              isRevision: resetExistingSignatures,
            });
          } catch (notifErr) {
            console.warn('Signer notification dispatch failed:', notifErr);
          }
        }

        if (targetStatus === 'FINAL') {
          if (resetExistingSignatures) {
            toast.success(
              notifiedCount > 0
                ? `BA ${finalBaNumber} diperbarui, tanda tangan di-reset & notifikasi TTD ulang dikirim ke ${notifiedCount} user.`
                : `Berita Acara ${finalBaNumber} diperbarui & tanda tangan di-reset.`
            );
          } else {
            toast.success(
              notifiedCount > 0
                ? `Berita Acara ${finalBaNumber} disimpan & notifikasi TTD dikirim ke ${notifiedCount} user.`
                : `Berita Acara ${finalBaNumber} berhasil disimpan.`
            );
          }
        } else {
          toast.success(
            resetExistingSignatures
              ? 'Draft Berita Acara diperbarui & tanda tangan sebelumnya telah di-reset.'
              : 'Draft Berita Acara diperbarui.'
          );
        }
      } else {
        const newDocRef = doc(collection(db, 'berita_acara'));
        try {
          await setDoc(newDocRef, {
            ...approxPayload,
            authorId: uid,
            created_by: currentUserName,
            created_at: serverTimestamp(),
            updated_at: serverTimestamp(),
          });
        } catch (err) {
          handleFirestoreError(err, OperationType.CREATE, `berita_acara/${newDocRef.id}`);
        }

        try {
          await addDoc(collection(db, 'activity_log'), {
            task_id: newDocRef.id,
            user: currentUserName,
            action: 'Created Berita Acara',
            details: `${finalBaNumber} (${targetStatus})`,
            created_at: serverTimestamp(),
          });
        } catch (logErr) {
          console.warn('Activity log write skipped:', logErr);
        }

        setDraft((prev) => ({
          ...prev,
          id: newDocRef.id,
          authorId: uid,
          created_by: currentUserName,
          ...approxPayload,
        }));

        let notifiedCount = 0;
        if (targetStatus === 'FINAL') {
          try {
            notifiedCount = await sendBaSignerNotifications({
              baId: newDocRef.id,
              baNumber: finalBaNumber,
              subjectName: approxPayload.subject_name,
              externalPartyName: approxPayload.external_party_name,
              signers: approxPayload.signers,
            });
          } catch (notifErr) {
            console.warn('Signer notification dispatch failed:', notifErr);
          }
        }

        toast.success(
          targetStatus === 'FINAL'
            ? notifiedCount > 0
              ? `Berita Acara ${finalBaNumber} diterbitkan & notifikasi TTD dikirim ke ${notifiedCount} user.`
              : `Berita Acara ${finalBaNumber} berhasil diterbitkan & disimpan.`
            : 'Draft Berita Acara berhasil disimpan.'
        );
      }
    } catch (err: any) {
      console.error('Error saving BA:', err);
      toast.error(err?.message || 'Gagal menyimpan Berita Acara.');
    } finally {
      setIsSaving(false);
    }
  };

  const confirmDeleteBa = async () => {
    if (!deleteTarget) return;
    if (!effectiveUid || deleteTarget.authorId !== effectiveUid) {
      toast.error('Hanya pembuat Berita Acara yang dapat menghapus dokumen ini.');
      setDeleteTarget(null);
      return;
    }
    setIsDeleting(true);
    try {
      try {
        await deleteDoc(doc(db, 'berita_acara', deleteTarget.id));
      } catch (err) {
        handleFirestoreError(err, OperationType.DELETE, `berita_acara/${deleteTarget.id}`);
      }

      try {
        await addDoc(collection(db, 'activity_log'), {
          task_id: deleteTarget.id,
          user: currentUserName,
          action: 'Deleted Berita Acara',
          details: `${deleteTarget.ba_number} - ${deleteTarget.external_party_name}`,
          created_at: serverTimestamp(),
        });
      } catch (logErr) {
        console.warn('Activity log delete skipped:', logErr);
      }

      toast.success(`Berita Acara ${deleteTarget.ba_number} dihapus.`);
      setDeleteTarget(null);
    } catch (err: any) {
      toast.error(err?.message || 'Gagal menghapus Berita Acara.');
    } finally {
      setIsDeleting(false);
    }
  };

  const estimatedFullNumber = formatBaNumber({
    subjectCode: draft.subject_code,
    externalPartyCode: draft.external_party_code,
    month: draft.period_month,
    year: draft.period_year,
    sequenceNumber: draft.sequence_number > 0 ? draft.sequence_number : estimatedNextSeq,
    isDraft: false,
  });

  return (
    <>
      {mode === 'list' ? (
      <div className="flex-1 flex flex-col min-h-0 bg-[var(--bg-body)] overflow-hidden">
        {/* Hidden print container when user prints directly from history table */}
        {printingFromList && (
          <div className="hidden print:block ba-print-container">
            <BeritaAcaraDocument data={printingFromList} />
          </div>
        )}

        <div className="no-print flex-1 flex flex-col min-h-0 p-4 md:p-6 overflow-hidden">
          {/* Pending Signatures For Current User Banner */}
          {pendingForMeList.length > 0 && (
            <div className="mb-4 bg-amber-500/10 border border-amber-500/30 rounded-lg p-3.5 space-y-2.5 shrink-0">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Bell className="w-4 h-4 text-amber-600 shrink-0" />
                  <h2 className="text-sm font-bold text-[var(--text-primary)]">
                    Menunggu Tanda Tangan Anda ({pendingForMeList.length})
                  </h2>
                </div>
                {!myDigitalSignature && (
                  <button
                    type="button"
                    onClick={() => {
                      setPendingSignSetupTarget(null);
                      setIsSignatureModalOpen(true);
                    }}
                    className="text-xs font-semibold text-[var(--accent-color)] hover:underline"
                  >
                    Atur Tanda Tangan Digital Dahulu
                  </button>
                )}
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
                {pendingForMeList.map((item) => {
                  const myRoles = (item.signers || [])
                    .filter(
                      (s) =>
                        s.user_email &&
                        s.user_email.trim().toLowerCase() === normalizedMyEmail &&
                        !s.signed_at
                    )
                    .map((s) => s.role_label)
                    .join(', ');
                  return (
                    <div
                      key={item.id}
                      className="bg-[var(--bg-surface)] border border-[var(--border-color)] rounded-md p-2.5 flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <p className="font-mono text-xs font-bold text-[var(--accent-color)] truncate">
                          {item.ba_number}
                        </p>
                        <p className="text-xs font-medium text-[var(--text-primary)] truncate">
                          {item.subject_name} — {item.external_party_name}
                        </p>
                        <p className="text-[11px] text-[var(--text-muted)] truncate">
                          Peran: {myRoles || 'Penandatangan'}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => openEditEditor(item)}
                        className="btn-primary text-xs py-1.5 px-2.5 shrink-0 inline-flex items-center gap-1"
                      >
                        <PenTool className="w-3 h-3" />
                        Tanda Tangani
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Toolbar (Matched to DataListKlaimView) */}
          <div className="mb-4 flex flex-wrap items-center justify-between gap-4 shrink-0">
            <div className="flex flex-wrap items-center gap-2">
              {/* Filter Dropdown */}
              <div className="relative group/main z-20">
                <button
                  type="button"
                  onClick={() => setIsFilterOpen(!isFilterOpen)}
                  className="flex items-center gap-1.5 px-3 py-1.5 bg-[var(--bg-secondary)] border border-[var(--border-color)] rounded text-xs font-bold text-[var(--text-muted)] hover:bg-[var(--bg-primary)] transition-colors"
                >
                  <Filter className="w-3.5 h-3.5" />
                  Filters {activeFiltersCount > 0 && `(${activeFiltersCount})`}
                </button>

                {isFilterOpen && (
                  <div
                    className="fixed inset-0 z-40"
                    onClick={() => {
                      setIsFilterOpen(false);
                      setActiveFilterSubmenu(null);
                    }}
                  />
                )}

                <div
                  className={`absolute top-full left-0 mt-1 w-48 bg-[var(--bg-surface)] border border-[var(--border-color)] rounded-md shadow-lg transition-all z-50 py-2 ${
                    isFilterOpen
                      ? 'opacity-100 visible'
                      : 'opacity-0 invisible lg:group-hover/main:opacity-100 lg:group-hover/main:visible'
                  }`}
                >
                  {/* Status Submenu */}
                  <div
                    className="relative group/status px-4 py-2 hover:bg-[var(--bg-primary)] cursor-pointer flex justify-between items-center text-sm text-[var(--text-primary)]"
                    onClick={() =>
                      setActiveFilterSubmenu(activeFilterSubmenu === 'status' ? null : 'status')
                    }
                  >
                    <span className="font-medium">
                      Status {selectedStatuses.length > 0 && `(${selectedStatuses.length})`}
                    </span>
                    <ChevronRight className="w-4 h-4 text-[var(--text-muted)] lg:group-hover/status:text-[var(--text-primary)]" />

                    <div
                      className={`absolute top-0 left-full ml-1 w-48 bg-[var(--bg-surface)] border border-[var(--border-color)] rounded-md shadow-lg transition-all z-50 p-2 max-h-96 overflow-y-auto ${
                        activeFilterSubmenu === 'status'
                          ? 'opacity-100 visible'
                          : 'opacity-0 invisible lg:group-hover/status:opacity-100 lg:group-hover/status:visible'
                      }`}
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div className="space-y-1">
                        {[
                          { value: 'FINAL', label: 'Final' },
                          { value: 'DRAFT', label: 'Draft' },
                        ].map((st) => (
                          <label
                            key={`fst-${st.value}`}
                            className="flex items-center gap-2 p-1.5 hover:bg-[var(--bg-primary)] rounded cursor-pointer"
                          >
                            <input
                              type="checkbox"
                              checked={selectedStatuses.includes(st.value)}
                              onChange={() => toggleArrayItem(setSelectedStatuses, st.value)}
                              className="rounded border-gray-300 dark:border-gray-600 bg-[var(--bg-primary)] h-3.5 w-3.5"
                            />
                            <span className="text-sm text-[var(--text-primary)]">{st.label}</span>
                          </label>
                        ))}
                      </div>
                    </div>
                  </div>

                  {/* Proses Submenu */}
                  {processFilterOptions.length > 0 && (
                    <div
                      className="relative group/proc px-4 py-2 hover:bg-[var(--bg-primary)] cursor-pointer flex justify-between items-center text-sm text-[var(--text-primary)]"
                      onClick={() =>
                        setActiveFilterSubmenu(
                          activeFilterSubmenu === 'process' ? null : 'process'
                        )
                      }
                    >
                      <span className="font-medium">
                        Proses {selectedProcesses.length > 0 && `(${selectedProcesses.length})`}
                      </span>
                      <ChevronRight className="w-4 h-4 text-[var(--text-muted)] lg:group-hover/proc:text-[var(--text-primary)]" />

                      <div
                        className={`absolute top-0 left-full ml-1 w-52 bg-[var(--bg-surface)] border border-[var(--border-color)] rounded-md shadow-lg transition-all z-50 p-2 max-h-96 overflow-y-auto ${
                          activeFilterSubmenu === 'process'
                            ? 'opacity-100 visible'
                            : 'opacity-0 invisible lg:group-hover/proc:opacity-100 lg:group-hover/proc:visible'
                        }`}
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="space-y-1">
                          {processFilterOptions.map((proc) => (
                            <label
                              key={`fpr-${proc}`}
                              className="flex items-center gap-2 p-1.5 hover:bg-[var(--bg-primary)] rounded cursor-pointer"
                            >
                              <input
                                type="checkbox"
                                checked={selectedProcesses.includes(proc)}
                                onChange={() => toggleArrayItem(setSelectedProcesses, proc)}
                                className="rounded border-gray-300 dark:border-gray-600 bg-[var(--bg-primary)] h-3.5 w-3.5"
                              />
                              <span className="text-sm text-[var(--text-primary)] truncate">
                                {proc}
                              </span>
                            </label>
                          ))}
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Subjek Submenu */}
                  {subjectFilterOptions.length > 0 && (
                    <div
                      className="relative group/subj px-4 py-2 hover:bg-[var(--bg-primary)] cursor-pointer flex justify-between items-center text-sm text-[var(--text-primary)]"
                      onClick={() =>
                        setActiveFilterSubmenu(
                          activeFilterSubmenu === 'subject' ? null : 'subject'
                        )
                      }
                    >
                      <span className="font-medium">
                        Subjek {selectedSubjects.length > 0 && `(${selectedSubjects.length})`}
                      </span>
                      <ChevronRight className="w-4 h-4 text-[var(--text-muted)] lg:group-hover/subj:text-[var(--text-primary)]" />

                      <div
                        className={`absolute top-0 left-full ml-1 w-56 bg-[var(--bg-surface)] border border-[var(--border-color)] rounded-md shadow-lg transition-all z-50 p-2 max-h-96 overflow-y-auto ${
                          activeFilterSubmenu === 'subject'
                            ? 'opacity-100 visible'
                            : 'opacity-0 invisible lg:group-hover/subj:opacity-100 lg:group-hover/subj:visible'
                        }`}
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="space-y-1">
                          {subjectFilterOptions.map((subj) => (
                            <label
                              key={`fsb-${subj}`}
                              className="flex items-center gap-2 p-1.5 hover:bg-[var(--bg-primary)] rounded cursor-pointer"
                            >
                              <input
                                type="checkbox"
                                checked={selectedSubjects.includes(subj)}
                                onChange={() => toggleArrayItem(setSelectedSubjects, subj)}
                                className="rounded border-gray-300 dark:border-gray-600 bg-[var(--bg-primary)] h-3.5 w-3.5"
                              />
                              <span className="text-sm text-[var(--text-primary)] truncate">
                                {subj}
                              </span>
                            </label>
                          ))}
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Pihak Eksternal Submenu */}
                  {externalPartyFilterOptions.length > 0 && (
                    <div
                      className="relative group/ext px-4 py-2 hover:bg-[var(--bg-primary)] cursor-pointer flex justify-between items-center text-sm text-[var(--text-primary)]"
                      onClick={() =>
                        setActiveFilterSubmenu(
                          activeFilterSubmenu === 'external' ? null : 'external'
                        )
                      }
                    >
                      <span className="font-medium">
                        Pihak Eksternal{' '}
                        {selectedExternalParties.length > 0 &&
                          `(${selectedExternalParties.length})`}
                      </span>
                      <ChevronRight className="w-4 h-4 text-[var(--text-muted)] lg:group-hover/ext:text-[var(--text-primary)]" />

                      <div
                        className={`absolute top-0 left-full ml-1 w-56 bg-[var(--bg-surface)] border border-[var(--border-color)] rounded-md shadow-lg transition-all z-50 p-2 max-h-96 overflow-y-auto ${
                          activeFilterSubmenu === 'external'
                            ? 'opacity-100 visible'
                            : 'opacity-0 invisible lg:group-hover/ext:opacity-100 lg:group-hover/ext:visible'
                        }`}
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="space-y-1">
                          {externalPartyFilterOptions.map((ext) => (
                            <label
                              key={`fext-${ext}`}
                              className="flex items-center gap-2 p-1.5 hover:bg-[var(--bg-primary)] rounded cursor-pointer"
                            >
                              <input
                                type="checkbox"
                                checked={selectedExternalParties.includes(ext)}
                                onChange={() => toggleArrayItem(setSelectedExternalParties, ext)}
                                className="rounded border-gray-300 dark:border-gray-600 bg-[var(--bg-primary)] h-3.5 w-3.5"
                              />
                              <span className="text-sm text-[var(--text-primary)] truncate">
                                {ext}
                              </span>
                            </label>
                          ))}
                        </div>
                      </div>
                    </div>
                  )}

                  {/* TTD Digital Submenu */}
                  <div
                    className="relative group/ttd px-4 py-2 hover:bg-[var(--bg-primary)] cursor-pointer flex justify-between items-center text-sm text-[var(--text-primary)]"
                    onClick={() =>
                      setActiveFilterSubmenu(activeFilterSubmenu === 'ttd' ? null : 'ttd')
                    }
                  >
                    <span className="font-medium">
                      TTD Digital{' '}
                      {selectedSignStatuses.length > 0 && `(${selectedSignStatuses.length})`}
                    </span>
                    <ChevronRight className="w-4 h-4 text-[var(--text-muted)] lg:group-hover/ttd:text-[var(--text-primary)]" />

                    <div
                      className={`absolute top-0 left-full ml-1 w-52 bg-[var(--bg-surface)] border border-[var(--border-color)] rounded-md shadow-lg transition-all z-50 p-2 max-h-96 overflow-y-auto ${
                        activeFilterSubmenu === 'ttd'
                          ? 'opacity-100 visible'
                          : 'opacity-0 invisible lg:group-hover/ttd:opacity-100 lg:group-hover/ttd:visible'
                      }`}
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div className="space-y-1">
                        {['Menunggu TTD Saya', 'Belum Lengkap', 'Lengkap', 'Tanpa TTD Digital'].map(
                          (cat) => (
                            <label
                              key={`fttd-${cat}`}
                              className="flex items-center gap-2 p-1.5 hover:bg-[var(--bg-primary)] rounded cursor-pointer"
                            >
                              <input
                                type="checkbox"
                                checked={selectedSignStatuses.includes(cat)}
                                onChange={() => toggleArrayItem(setSelectedSignStatuses, cat)}
                                className="rounded border-gray-300 dark:border-gray-600 bg-[var(--bg-primary)] h-3.5 w-3.5"
                              />
                              <span className="text-sm text-[var(--text-primary)]">{cat}</span>
                            </label>
                          )
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              {/* Date Filter */}
              <div className="flex items-center gap-2 bg-[var(--bg-secondary)] p-1 rounded-md border border-[var(--border-color)]">
                <Calendar className="w-4 h-4 text-[var(--text-secondary)] ml-2" />
                <select
                  value={dateFilter}
                  onChange={(e) => {
                    setDateFilter(e.target.value);
                    setCurrentPage(1);
                  }}
                  className="bg-transparent border-none text-sm text-[var(--text-primary)] focus:ring-0 cursor-pointer py-1 pr-8 outline-none"
                >
                  <option className="bg-[var(--bg-body)] text-[var(--text-primary)]" value="all">
                    All Time
                  </option>
                  <option className="bg-[var(--bg-body)] text-[var(--text-primary)]" value="today">
                    Today
                  </option>
                  <option className="bg-[var(--bg-body)] text-[var(--text-primary)]" value="last7">
                    Last 7 Days
                  </option>
                  <option
                    className="bg-[var(--bg-body)] text-[var(--text-primary)]"
                    value="thisMonth"
                  >
                    This Month
                  </option>
                  <option
                    className="bg-[var(--bg-body)] text-[var(--text-primary)]"
                    value="lastMonth"
                  >
                    Last Month
                  </option>
                  <option
                    className="bg-[var(--bg-body)] text-[var(--text-primary)]"
                    value="thisYear"
                  >
                    This Year
                  </option>
                  <option
                    className="bg-[var(--bg-body)] text-[var(--text-primary)]"
                    value="lastYear"
                  >
                    Last Year
                  </option>
                  <option
                    className="bg-[var(--bg-body)] text-[var(--text-primary)]"
                    value="semester1"
                  >
                    Semester 1 (Jan-Jun)
                  </option>
                  <option
                    className="bg-[var(--bg-body)] text-[var(--text-primary)]"
                    value="semester2"
                  >
                    Semester 2 (Jul-Dec)
                  </option>
                  <option className="bg-[var(--bg-body)] text-[var(--text-primary)]" value="custom">
                    Custom Range
                  </option>
                </select>
              </div>
              {dateFilter === 'custom' && (
                <div className="flex items-center gap-2">
                  <input
                    type="date"
                    value={startDate}
                    onChange={(e) => {
                      setStartDate(e.target.value);
                      setCurrentPage(1);
                    }}
                    className="bg-[var(--bg-secondary)] border border-[var(--border-color)] rounded-md text-sm px-2 py-1.5 text-[var(--text-primary)] outline-none focus:border-[var(--border-focus)]"
                  />
                  <span className="text-[var(--text-secondary)]">-</span>
                  <input
                    type="date"
                    value={endDate}
                    onChange={(e) => {
                      setEndDate(e.target.value);
                      setCurrentPage(1);
                    }}
                    className="bg-[var(--bg-secondary)] border border-[var(--border-color)] rounded-md text-sm px-2 py-1.5 text-[var(--text-primary)] outline-none focus:border-[var(--border-focus)]"
                  />
                </div>
              )}

              {(activeFiltersCount > 0 || dateFilter !== 'all' || searchQuery.length > 0) && (
                <button
                  type="button"
                  onClick={() => {
                    setSelectedStatuses([]);
                    setSelectedProcesses([]);
                    setSelectedSubjects([]);
                    setSelectedExternalParties([]);
                    setSelectedSignStatuses([]);
                    setDateFilter('all');
                    setStartDate('');
                    setEndDate('');
                    setCurrentPage(1);
                    onClearSearch?.();
                  }}
                  className="px-3 py-1.5 text-xs text-red-500 hover:text-white bg-red-500/10 hover:bg-red-500 border border-red-500/20 rounded-md transition-colors font-medium"
                >
                  Clear
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 justify-end">
              <button
                type="button"
                onClick={() => {
                  setPendingSignSetupTarget(null);
                  setIsSignatureModalOpen(true);
                }}
                className="flex items-center gap-1.5 px-3 py-1.5 bg-[var(--bg-surface)] border border-[var(--border-color)] rounded text-xs font-bold text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)] hover:text-[var(--accent-color)] transition-colors"
                title="Kelola Tanda Tangan Digital Saya"
              >
                <PenTool className="w-3.5 h-3.5 text-[var(--accent-color)]" />
                <span>Tanda Tangan Saya</span>
                {myDigitalSignature && (
                  <span
                    className="w-2 h-2 rounded-full bg-emerald-500"
                    title="Tanda tangan digital tersimpan"
                  />
                )}
              </button>
              <button
                type="button"
                onClick={handleExportCsv}
                className="flex items-center gap-1.5 px-3 py-1.5 bg-[var(--bg-surface)] border border-[var(--border-color)] rounded text-xs font-bold text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)] hover:text-[var(--accent-color)] transition-colors"
                title="Export to CSV"
              >
                <Download className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Export CSV</span>
              </button>
            </div>
          </div>

          {/* Main Table Card (Matched to DataListKlaimView) */}
          <div className="flex-1 bg-[var(--bg-surface)] border border-[var(--border-color)] rounded-lg shadow-sm flex flex-col overflow-hidden">
            {filteredList.length === 0 ? (
              <div className="text-center py-12 flex-1 flex flex-col items-center justify-center">
                <ListIcon className="w-12 h-12 text-[var(--text-muted)] mx-auto mb-4" />
                <h3 className="text-lg font-bold text-[var(--text-secondary)] mb-2">
                  {baList.length === 0
                    ? 'Belum ada Berita Acara tersimpan'
                    : 'No Berita Acara found'}
                </h3>
                <p className="text-sm text-[var(--text-muted)] mb-4">
                  {baList.length === 0
                    ? 'Klik Buat BA di bagian header untuk membuat Berita Acara pertama Anda.'
                    : 'Check your filters or create a new Berita Acara.'}
                </p>
                {baList.length === 0 && (
                  <button
                    type="button"
                    onClick={openNewEditor}
                    className="btn-primary inline-flex items-center gap-2 text-sm"
                  >
                    <Plus className="w-4 h-4" />
                    Buat Berita Acara Pertama
                  </button>
                )}
              </div>
            ) : (
              <>
                <div className="flex-1 overflow-auto overflow-x-auto min-w-0 pb-10">
                  <table className="w-full text-left border-collapse table-fixed select-none">
                    <thead className="bg-[var(--bg-surface)] sticky top-0 z-10 shadow-[0_1px_0_var(--border-color)]">
                      <tr>
                        {(
                          [
                            { key: 'ba_number', label: 'Nomor BA', sortable: true },
                            { key: 'process_name', label: 'Proses & Subjek', sortable: true },
                            { key: 'external_party_name', label: 'Pihak Eksternal', sortable: true },
                            { key: 'period_label', label: 'Periode', sortable: true },
                            { key: 'ba_date', label: 'Tanggal BA', sortable: true },
                            { key: 'status', label: 'Status', sortable: true },
                            { key: 'ttd_digital', label: 'TTD Digital', sortable: true },
                            { key: 'created_by', label: 'Dibuat Oleh', sortable: true },
                            { key: 'actions', label: 'Aksi', sortable: false },
                          ] as const
                        ).map((col) => (
                          <th
                            key={col.key}
                            className={`px-4 py-3 text-[10px] font-bold text-[var(--text-secondary)] uppercase tracking-wider relative group ${
                              col.sortable ? 'cursor-pointer hover:bg-[var(--bg-secondary)]' : 'text-right'
                            }`}
                            style={{ width: colWidths[col.key] || 150 }}
                            onClick={() => col.sortable && handleSort(col.key as SortableBaField)}
                          >
                            <div
                              className={`flex items-center gap-1 overflow-hidden ${
                                col.sortable ? '' : 'justify-end'
                              }`}
                            >
                              <span className="truncate">{col.label}</span>
                              {col.sortable &&
                                (sortField === col.key ? (
                                  sortOrder === 'asc' ? (
                                    <ChevronUp className="w-3 h-3 text-[var(--accent-color)] flex-shrink-0" />
                                  ) : (
                                    <ChevronDown className="w-3 h-3 text-[var(--accent-color)] flex-shrink-0" />
                                  )
                                ) : (
                                  <div className="w-3" />
                                ))}
                            </div>
                            <div
                              className="absolute right-0 top-0 bottom-0 w-1 cursor-col-resize hover:bg-[var(--accent-color)] opacity-0 group-hover:opacity-100 z-10 transition-colors"
                              onMouseDown={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                setResizingCol({
                                  key: col.key,
                                  startX: e.clientX,
                                  startWidth: colWidths[col.key] || 150,
                                });
                              }}
                              onClick={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                              }}
                            />
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border-color)] text-sm">
                      {currentData.map((item) => {
                        const isRowCreator = Boolean(
                          effectiveUid && item.authorId === effectiveUid
                        );
                        const canDelete = isRowCreator;
                        const regSigners = (item.signers || []).filter((s) =>
                          Boolean(s.user_email)
                        );
                        const signedRegCount = regSigners.filter((s) =>
                          Boolean(s.signed_at)
                        ).length;
                        const needsMySign = regSigners.some(
                          (s) =>
                            s.user_email?.trim().toLowerCase() === normalizedMyEmail &&
                            !s.signed_at
                        );
                        return (
                          <tr
                            key={item.id}
                            onClick={() => openEditEditor(item)}
                            className="hover:bg-[var(--bg-secondary)] transition-colors group cursor-pointer"
                          >
                            <td
                              className="px-4 py-2 truncate font-mono text-xs font-semibold text-[var(--accent-color)] tabular-nums"
                              style={{ maxWidth: colWidths.ba_number }}
                              title={item.ba_number}
                            >
                              {item.ba_number}
                            </td>
                            <td
                              className="px-4 py-2 truncate"
                              style={{ maxWidth: colWidths.process_name }}
                              title={`${item.process_name} — ${item.subject_name}`}
                            >
                              <div className="font-medium text-[var(--text-primary)] truncate">
                                {item.process_name} — {item.subject_name}
                              </div>
                              {item.email_subject && (
                                <div className="text-xs text-[var(--text-muted)] truncate">
                                  {item.email_subject}
                                </div>
                              )}
                            </td>
                            <td
                              className="px-4 py-2 truncate text-[var(--text-secondary)]"
                              style={{ maxWidth: colWidths.external_party_name }}
                              title={`${item.external_party_type} ${item.external_party_name}`}
                            >
                              <span className="font-medium text-[var(--text-primary)]">
                                {item.external_party_type}
                              </span>{' '}
                              <span>{item.external_party_name}</span>
                            </td>
                            <td
                              className="px-4 py-2 truncate text-[var(--text-secondary)]"
                              style={{ maxWidth: colWidths.period_label }}
                            >
                              {item.period_label ||
                                getPeriodLabel(item.period_month, item.period_year)}
                            </td>
                            <td
                              className="px-4 py-2 truncate text-[var(--text-secondary)] tabular-nums"
                              style={{ maxWidth: colWidths.ba_date }}
                            >
                              {formatIndonesianDate(item.ba_date)}
                            </td>
                            <td
                              className="px-4 py-2 truncate"
                              style={{ maxWidth: colWidths.status }}
                            >
                              <span
                                className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium ${
                                  item.status === 'FINAL' ? 'badge-success' : 'badge-warning'
                                }`}
                              >
                                {item.status === 'FINAL' ? 'Final' : 'Draft'}
                              </span>
                            </td>
                            <td
                              className="px-4 py-2 truncate"
                              style={{ maxWidth: colWidths.ttd_digital }}
                            >
                              {regSigners.length === 0 ? (
                                <span className="text-xs text-[var(--text-muted)]">-</span>
                              ) : (
                                <span
                                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium ${
                                    signedRegCount === regSigners.length
                                      ? 'badge-success'
                                      : needsMySign
                                      ? 'badge-warning'
                                      : 'badge-accent'
                                  }`}
                                >
                                  <ShieldCheck className="w-3 h-3" />
                                  {signedRegCount}/{regSigners.length}
                                </span>
                              )}
                            </td>
                            <td
                              className="px-4 py-2 truncate text-xs text-[var(--text-secondary)]"
                              style={{ maxWidth: colWidths.created_by }}
                              title={item.created_by || ''}
                            >
                              {item.created_by || '-'}
                            </td>
                            <td
                              className="px-4 py-2 text-right whitespace-nowrap"
                              style={{ maxWidth: colWidths.actions }}
                              onClick={(e) => e.stopPropagation()}
                            >
                              <div className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => openEditEditor(item)}
                                  className="p-1.5 rounded hover:bg-[var(--bg-primary)] text-[var(--text-secondary)] hover:text-[var(--accent-color)] transition-colors"
                                  title={isRowCreator ? 'Edit Berita Acara' : 'Lihat Pratinjau'}
                                >
                                  {isRowCreator ? (
                                    <Edit2 className="w-4 h-4" />
                                  ) : (
                                    <Eye className="w-4 h-4" />
                                  )}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handlePrintBaFromList(item)}
                                  disabled={isExportingPdf}
                                  className="p-1.5 rounded hover:bg-[var(--bg-primary)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors disabled:opacity-50"
                                  title="Export PDF"
                                >
                                  {exportingRowId === item.id ? (
                                    <Loader2 className="w-4 h-4 animate-spin" />
                                  ) : (
                                    <FileDown className="w-4 h-4" />
                                  )}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => duplicateToNewEditor(item)}
                                  className="p-1.5 rounded hover:bg-[var(--bg-primary)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
                                  title="Duplikasi sebagai Draft Baru"
                                >
                                  <Copy className="w-4 h-4" />
                                </button>
                                {canDelete && (
                                  <button
                                    type="button"
                                    onClick={() => setDeleteTarget(item)}
                                    className="p-1.5 rounded hover:bg-[var(--badge-danger-bg)] text-[var(--text-muted)] hover:text-[var(--danger-color)] transition-colors"
                                    title="Hapus"
                                  >
                                    <Trash2 className="w-4 h-4" />
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {/* Pagination (Matched to DataListKlaimView) */}
                <div className="px-4 py-3 bg-[var(--bg-secondary)] border-t border-[var(--border-color)] flex flex-wrap items-center justify-between gap-4 shrink-0 mt-auto">
                  <div className="flex items-center gap-4">
                    <div className="flex items-center gap-2">
                      <span className="text-xs text-[var(--text-muted)]">Show</span>
                      <select
                        value={rowsPerPage}
                        onChange={(e) => {
                          setRowsPerPage(Number(e.target.value));
                          setCurrentPage(1);
                        }}
                        className="text-xs border border-[var(--border-color)] bg-[var(--bg-surface)] text-[var(--text-primary)] rounded px-1 py-0.5 outline-none focus:ring-1 focus:ring-[var(--border-focus)]"
                      >
                        {[20, 50, 100, 200].map((v) => (
                          <option
                            className="bg-[var(--bg-body)] text-[var(--text-primary)] font-medium"
                            key={v}
                            value={v}
                          >
                            {v}
                          </option>
                        ))}
                      </select>
                      <span className="text-xs text-[var(--text-muted)]">per page</span>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setCurrentPage((prev) => Math.max(1, prev - 1))}
                      disabled={safeCurrentPage === 1}
                      className="p-1 rounded hover:bg-[var(--bg-primary)] disabled:opacity-30 transition-colors text-[var(--text-secondary)]"
                    >
                      <ChevronLeft className="w-4 h-4" />
                    </button>

                    <div className="flex items-center gap-1">
                      {getPageNumbers(safeCurrentPage, totalPages).map((p, i) => (
                        <button
                          key={`${p}-${i}`}
                          type="button"
                          onClick={() => typeof p === 'number' && setCurrentPage(p)}
                          disabled={p === '...'}
                          className={`w-6 h-6 flex items-center justify-center text-[10px] font-bold rounded transition-all ${
                            p === safeCurrentPage
                              ? 'bg-[var(--accent-color)] text-[var(--text-on-accent)]'
                              : p === '...'
                              ? 'text-[var(--text-muted)] cursor-default'
                              : 'text-[var(--text-secondary)] hover:bg-[var(--bg-secondary-hover)] cursor-pointer'
                          }`}
                        >
                          {p}
                        </button>
                      ))}
                    </div>

                    <button
                      type="button"
                      onClick={() => setCurrentPage((prev) => Math.min(totalPages, prev + 1))}
                      disabled={safeCurrentPage === totalPages}
                      className="p-1 rounded hover:bg-[var(--bg-primary)] disabled:opacity-30 transition-colors text-[var(--text-secondary)]"
                    >
                      <ChevronRight className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>

        {/* Delete Confirmation Modal */}
        {deleteTarget && (
          <div className="no-print fixed inset-0 z-[200] flex items-center justify-center bg-black/50 p-4">
            <div className="bg-[var(--bg-surface)] border border-[var(--border-color)] rounded-lg max-w-md w-full p-5 shadow-xl">
              <h3 className="text-base font-bold text-[var(--text-primary)]">
                Hapus Berita Acara?
              </h3>
              <p className="text-sm text-[var(--text-secondary)] mt-2">
                Dokumen{' '}
                <span className="font-mono font-semibold text-[var(--text-primary)]">
                  {deleteTarget.ba_number}
                </span>{' '}
                ({deleteTarget.external_party_name}) akan dihapus permanen dari riwayat aplikasi.
              </p>
              <div className="flex justify-end gap-2 mt-5">
                <button
                  onClick={() => setDeleteTarget(null)}
                  disabled={isDeleting}
                  className="btn-secondary text-sm py-1.5 px-3"
                >
                  Batal
                </button>
                <button
                  onClick={confirmDeleteBa}
                  disabled={isDeleting}
                  className="btn-danger text-sm py-1.5 px-3 inline-flex items-center gap-1.5"
                >
                  {isDeleting && <Loader2 className="w-4 h-4 animate-spin" />}
                  Hapus
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
      ) : (
    <div className="flex-1 flex flex-col min-h-0 bg-[var(--bg-body)] overflow-hidden ba-print-container">
      {/* Editor Top Action Bar */}
      <div className="no-print bg-[var(--bg-surface)] border-b border-[var(--border-color)] px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <button
            onClick={() => setMode('list')}
            className="inline-flex items-center gap-1.5 text-sm font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] px-2 py-1 rounded hover:bg-[var(--bg-secondary)] transition-colors"
          >
            <ArrowLeft className="w-4 h-4" />
            Riwayat BA
          </button>
          <span className="text-[var(--border-color)]">/</span>
          <div className="flex items-center gap-2 min-w-0">
            <span className="font-mono text-xs md:text-sm font-bold text-[var(--text-primary)] tabular-nums truncate">
              {draft.sequence_number > 0 ? draft.ba_number : estimatedFullNumber}
            </span>
            <span
              className={`px-2 py-0.5 rounded text-[11px] font-semibold shrink-0 ${
                draft.status === 'FINAL' ? 'badge-success' : 'badge-warning'
              }`}
            >
              {draft.status === 'FINAL' ? 'Final' : 'Draft'}
            </span>
            {!isDraftCreator && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium bg-[var(--bg-secondary)] border border-[var(--border-color)] text-[var(--text-secondary)] shrink-0">
                <Eye className="w-3 h-3" />
                Pratinjau{draft.created_by ? ` • Pembuat: ${draft.created_by}` : ''}
              </span>
            )}
          </div>
        </div>

        {/* Mobile View Switch (only for creator) */}
        {isDraftCreator && (
          <div className="flex lg:hidden border border-[var(--border-color)] rounded overflow-hidden">
            <button
              onClick={() => setMobilePane('form')}
              className={`px-3 py-1 text-xs font-medium ${
                mobilePane === 'form'
                  ? 'bg-[var(--accent-color)] text-white'
                  : 'bg-[var(--bg-surface)] text-[var(--text-secondary)]'
              }`}
            >
              Formulir
            </button>
            <button
              onClick={() => setMobilePane('preview')}
              className={`px-3 py-1 text-xs font-medium ${
                mobilePane === 'preview'
                  ? 'bg-[var(--accent-color)] text-white'
                  : 'bg-[var(--bg-surface)] text-[var(--text-secondary)]'
              }`}
            >
              Pratinjau A4
            </button>
          </div>
        )}

        <div className="flex items-center gap-2 shrink-0 flex-wrap">
          {(isDraftCreator ||
            myPendingSignersOnDraft.length > 0 ||
            mySignedSignersOnDraft.length > 0) && (
            <button
              type="button"
              onClick={() => {
                setPendingSignSetupTarget(null);
                setIsSignatureModalOpen(true);
              }}
              className="btn-secondary text-xs py-1.5 px-2.5 inline-flex items-center gap-1.5 border border-[var(--border-color)]"
              title="Atur Tanda Tangan Digital Saya"
            >
              <PenTool className="w-3.5 h-3.5 text-[var(--accent-color)]" />
              <span className="hidden md:inline">TTD Saya</span>
            </button>
          )}
          {myPendingSignersOnDraft.length > 0 && (
            <button
              type="button"
              onClick={() => handleTriggerSignNow()}
              disabled={isSigningBa}
              className="bg-emerald-600 hover:bg-emerald-700 text-white rounded font-medium text-xs md:text-sm py-1.5 px-3 inline-flex items-center gap-1.5 transition-colors shadow-sm"
            >
              {isSigningBa ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <ShieldCheck className="w-3.5 h-3.5" />
              )}
              Tanda Tangani Sekarang
            </button>
          )}
          {isDraftCreator && (
            <button
              onClick={() => handleRequestSaveBa('DRAFT')}
              disabled={isSaving}
              className="btn-secondary text-xs md:text-sm py-1.5 px-3 inline-flex items-center gap-1.5"
            >
              {isSaving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
              Simpan Draft
            </button>
          )}
          <button
            onClick={() => handleExportPdf(draft, estimatedNextSeq)}
            disabled={isExportingPdf}
            className="btn-secondary text-xs md:text-sm py-1.5 px-3 inline-flex items-center gap-1.5 disabled:opacity-60"
            title="Unduh file PDF A4 Berita Acara"
          >
            {isExportingPdf ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <FileDown className="w-3.5 h-3.5" />
            )}
            Export PDF
          </button>
          <button
            onClick={() => handleBrowserPrint(draft, estimatedNextSeq)}
            disabled={isExportingPdf}
            className="btn-secondary text-xs md:text-sm py-1.5 px-2.5 inline-flex items-center gap-1.5 disabled:opacity-60"
            title="Cetak Dokumen"
          >
            <Printer className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Cetak</span>
          </button>
          {isDraftCreator && (
            <button
              onClick={() => handleRequestSaveBa('FINAL')}
              disabled={isSaving}
              className="btn-primary text-xs md:text-sm py-1.5 px-3.5 inline-flex items-center gap-1.5"
            >
              {isSaving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FileText className="w-3.5 h-3.5" />}
              {draft.sequence_number > 0 ? 'Simpan Perubahan' : 'Simpan & Terbitkan BA'}
            </button>
          )}
        </div>
      </div>

      {/* Split Workspace (Creator sees Form + Preview; Non-creator & assigned signers see Preview only) */}
      <div className="flex-1 flex min-h-0 overflow-hidden ba-print-scroll-wrapper">
        {/* LEFT PANE: FORM BUILDER (CREATOR ONLY) */}
        {isDraftCreator && (
          <div
            className={`no-print w-full lg:w-[46%] xl:w-[44%] border-r border-[var(--border-color)] bg-[var(--bg-body)] overflow-y-auto p-4 space-y-4 ${
              mobilePane === 'preview' ? 'hidden lg:block' : 'block'
            }`}
          >
          {/* Section 1: Header & Penomoran BA */}
          <section className="bg-[var(--bg-surface)] border border-[var(--border-color)] rounded-lg p-4 space-y-3">
            <div className="flex items-center justify-between border-b border-[var(--border-color)] pb-2">
              <h2 className="text-sm font-bold text-[var(--text-primary)]">
                1. Header & Penomoran BA
              </h2>
              <span className="text-[11px] font-mono text-[var(--text-muted)] tabular-nums">
                {getRomanMonth(draft.period_month)}/{draft.period_year}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                  Proses yang Dijalankan
                </label>
                <div className="flex items-center gap-1.5">
                  <select
                    value={draft.process_name}
                    onChange={(e) =>
                      setDraft((prev) => ({ ...prev, process_name: e.target.value }))
                    }
                    className="input-field py-1.5 text-sm flex-1 min-w-0"
                  >
                    {processDropdownOptions.map((p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => openAddOptionModal('process')}
                    className="btn-secondary p-2 inline-flex items-center justify-center shrink-0 border border-[var(--border-color)]"
                    title="Tambah Proses"
                    aria-label="Tambah Proses"
                  >
                    <Plus className="w-4 h-4" />
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                  Subjek Proses
                </label>
                <div className="flex items-center gap-1.5">
                  <select
                    value={draft.subject_name}
                    onChange={(e) => handleSelectSubject(e.target.value)}
                    className="input-field py-1.5 text-sm flex-1 min-w-0"
                  >
                    {subjectDropdownOptions.map((s) => (
                      <option key={s.name} value={s.name}>
                        {s.name} ({s.code})
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => openAddOptionModal('subject')}
                    className="btn-secondary p-2 inline-flex items-center justify-center shrink-0 border border-[var(--border-color)]"
                    title="Tambah Subjek & Singkatan"
                    aria-label="Tambah Subjek & Singkatan"
                  >
                    <Plus className="w-4 h-4" />
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                  Pihak Eksternal
                </label>
                <input
                  type="text"
                  list="ba-ext-types"
                  value={draft.external_party_type}
                  onChange={(e) =>
                    setDraft((prev) => ({ ...prev, external_party_type: e.target.value }))
                  }
                  placeholder="Misal: WH"
                  className="input-field py-1.5 text-sm"
                />
                <datalist id="ba-ext-types">
                  {EXTERNAL_PARTY_TYPES.map((t) => (
                    <option key={t} value={t} />
                  ))}
                </datalist>
              </div>

              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                  Nama Pihak Eksternal
                </label>
                <div className="flex items-center gap-1.5">
                  <select
                    value={draft.external_party_name}
                    onChange={(e) => handleSelectExternalParty(e.target.value)}
                    className="input-field py-1.5 text-sm flex-1 min-w-0"
                  >
                    <option value="">-- Pilih Pihak Eksternal --</option>
                    {externalPartyDropdownOptions.map((p) => (
                      <option key={p.name} value={p.name}>
                        {p.name} ({p.code})
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => openAddOptionModal('external')}
                    className="btn-secondary p-2 inline-flex items-center justify-center shrink-0 border border-[var(--border-color)]"
                    title="Tambah Nama Pihak Eksternal & Singkatan"
                    aria-label="Tambah Nama Pihak Eksternal & Singkatan"
                  >
                    <Plus className="w-4 h-4" />
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                  Bulan Proses
                </label>
                <select
                  value={draft.period_month}
                  onChange={(e) =>
                    setDraft((prev) => ({ ...prev, period_month: Number(e.target.value) }))
                  }
                  className="input-field py-1.5 text-sm"
                >
                  {INDONESIAN_MONTHS.map((m, idx) => (
                    <option key={m} value={idx + 1}>
                      {m} ({getRomanMonth(idx + 1)})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                  Tahun Proses
                </label>
                <input
                  type="number"
                  min={2020}
                  max={2100}
                  value={draft.period_year}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      period_year: Number(e.target.value) || new Date().getFullYear(),
                    }))
                  }
                  className="input-field py-1.5 text-sm font-mono tabular-nums"
                />
              </div>
            </div>
          </section>

          {/* Section 2: Tanggal, Lokasi & Para Pihak */}
          <section className="bg-[var(--bg-surface)] border border-[var(--border-color)] rounded-lg p-4 space-y-3">
            <h2 className="text-sm font-bold text-[var(--text-primary)] border-b border-[var(--border-color)] pb-2">
              2. Tanggal, Lokasi & Para Pihak
            </h2>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                  Tanggal Berita Acara
                </label>
                <input
                  type="date"
                  value={draft.ba_date}
                  onChange={(e) => setDraft((prev) => ({ ...prev, ba_date: e.target.value }))}
                  className="input-field py-1.5 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                  Lokasi Penandatanganan
                </label>
                <input
                  type="text"
                  value={draft.location}
                  onChange={(e) => setDraft((prev) => ({ ...prev, location: e.target.value }))}
                  placeholder="Tangerang"
                  className="input-field py-1.5 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                  Periode Proses Mulai
                </label>
                <input
                  type="date"
                  value={draft.reconciliation_start_date}
                  onChange={(e) =>
                    setDraft((prev) => ({ ...prev, reconciliation_start_date: e.target.value }))
                  }
                  className="input-field py-1.5 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                  Periode Proses Selesai
                </label>
                <input
                  type="date"
                  value={draft.reconciliation_end_date}
                  onChange={(e) =>
                    setDraft((prev) => ({ ...prev, reconciliation_end_date: e.target.value }))
                  }
                  className="input-field py-1.5 text-sm"
                />
              </div>
            </div>

            {/* SIRCLO Party Groups */}
            <div className="pt-1">
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-xs font-semibold text-[var(--text-primary)]">
                  Para Pihak — SIRCLO
                </span>
                <button
                  type="button"
                  onClick={() =>
                    setDraft((prev) => ({
                      ...prev,
                      sirclo_parties: [
                        ...prev.sirclo_parties,
                        {
                          id: `sp_${Date.now()}`,
                          label: 'Tim',
                          membersText: '',
                        },
                      ],
                    }))
                  }
                  className="text-xs text-[var(--accent-color)] hover:underline inline-flex items-center gap-1"
                >
                  <Plus className="w-3.5 h-3.5" /> Tambah Baris
                </button>
              </div>
              <div className="space-y-2">
                {draft.sirclo_parties.map((grp) => (
                  <div
                    key={grp.id}
                    className="grid grid-cols-[84px_minmax(0,1fr)_28px] items-center gap-2 w-full"
                  >
                    <input
                      type="text"
                      value={grp.label}
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          sirclo_parties: prev.sirclo_parties.map((g) =>
                            g.id === grp.id ? { ...g, label: e.target.value } : g
                          ),
                        }))
                      }
                      placeholder="IC / Ops"
                      className="input-field py-1 px-2 text-xs min-w-0"
                    />
                    <input
                      type="text"
                      value={grp.membersText}
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          sirclo_parties: prev.sirclo_parties.map((g) =>
                            g.id === grp.id ? { ...g, membersText: e.target.value } : g
                          ),
                        }))
                      }
                      placeholder="Nama PIC SIRCLO"
                      className="input-field py-1 px-2 text-xs min-w-0"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setDraft((prev) => ({
                          ...prev,
                          sirclo_parties: prev.sirclo_parties.filter((g) => g.id !== grp.id),
                        }))
                      }
                      className="p-1 flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--danger-color)]"
                      title="Hapus baris"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                ))}
              </div>
            </div>

            {/* External Party Groups */}
            <div className="pt-1">
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-xs font-semibold text-[var(--text-primary)]">
                  Para Pihak — {draft.external_party_name || 'Pihak Eksternal'}
                </span>
                <button
                  type="button"
                  onClick={() =>
                    setDraft((prev) => ({
                      ...prev,
                      external_parties: [
                        ...prev.external_parties,
                        {
                          id: `ep_${Date.now()}`,
                          label: 'Ops',
                          membersText: '',
                        },
                      ],
                    }))
                  }
                  className="text-xs text-[var(--accent-color)] hover:underline inline-flex items-center gap-1"
                >
                  <Plus className="w-3.5 h-3.5" /> Tambah Baris
                </button>
              </div>
              <div className="space-y-2">
                {draft.external_parties.map((grp) => (
                  <div
                    key={grp.id}
                    className="grid grid-cols-[84px_minmax(0,1fr)_28px] items-center gap-2 w-full"
                  >
                    <input
                      type="text"
                      value={grp.label}
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          external_parties: prev.external_parties.map((g) =>
                            g.id === grp.id ? { ...g, label: e.target.value } : g
                          ),
                        }))
                      }
                      placeholder="Ops"
                      className="input-field py-1 px-2 text-xs min-w-0"
                    />
                    <input
                      type="text"
                      value={grp.membersText}
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          external_parties: prev.external_parties.map((g) =>
                            g.id === grp.id ? { ...g, membersText: e.target.value } : g
                          ),
                        }))
                      }
                      placeholder="Nama PIC Eksternal"
                      className="input-field py-1 px-2 text-xs min-w-0"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setDraft((prev) => ({
                          ...prev,
                          external_parties: prev.external_parties.filter((g) => g.id !== grp.id),
                        }))
                      }
                      className="p-1 flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--danger-color)]"
                      title="Hapus baris"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                ))}
              </div>
            </div>

            <div className="pt-1">
              <button
                type="button"
                onClick={() => setShowAdvancedTexts(!showAdvancedTexts)}
                className="text-xs text-[var(--accent-color)] hover:underline"
              >
                {showAdvancedTexts
                  ? 'Sembunyikan teks kustom pembuka & penutup'
                  : 'Sesuaikan teks paragraf pembuka / penutup (opsional)'}
              </button>
              {showAdvancedTexts && (
                <div className="space-y-2 mt-2">
                  <div>
                    <label className="block text-xs text-[var(--text-secondary)] mb-1">
                      Teks Tujuan BA (kosongkan untuk standar otomatis)
                    </label>
                    <textarea
                      rows={2}
                      value={draft.intro_purpose_text || ''}
                      onChange={(e) =>
                        setDraft((prev) => ({ ...prev, intro_purpose_text: e.target.value }))
                      }
                      className="input-field text-xs py-1.5"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-[var(--text-secondary)] mb-1">
                      Teks Penutup BA (kosongkan untuk standar otomatis)
                    </label>
                    <textarea
                      rows={2}
                      value={draft.closing_text || ''}
                      onChange={(e) =>
                        setDraft((prev) => ({ ...prev, closing_text: e.target.value }))
                      }
                      className="input-field text-xs py-1.5"
                    />
                  </div>
                </div>
              )}
            </div>
          </section>

          {/* Section 3: Summary (Excel/CSV & Gambar) */}
          <section className="bg-[var(--bg-surface)] border border-[var(--border-color)] rounded-lg p-4 space-y-3">
            <div className="flex items-center justify-between border-b border-[var(--border-color)] pb-2">
              <h2 className="text-sm font-bold text-[var(--text-primary)]">
                3. Upload Summary (Halaman 1)
              </h2>
              <span className="text-[11px] text-[var(--text-muted)]">Excel / CSV / Gambar</span>
            </div>

            <input
              ref={summaryFileInputRef}
              type="file"
              multiple
              accept=".xlsx,.xls,.csv,.png,.jpg,.jpeg,.webp"
              className="hidden"
              onChange={(e) => {
                handleUploadFiles(e.target.files, 'summary');
                if (summaryFileInputRef.current) summaryFileInputRef.current.value = '';
              }}
            />

            <button
              type="button"
              onClick={() => summaryFileInputRef.current?.click()}
              disabled={isParsingSummary}
              className="w-full border border-dashed border-[var(--border-color)] hover:border-[var(--accent-color)] rounded-lg py-4 px-3 flex flex-col items-center justify-center gap-1.5 text-center hover:bg-[var(--bg-surface-hover)] transition-colors"
            >
              {isParsingSummary ? (
                <Loader2 className="w-5 h-5 animate-spin text-[var(--accent-color)]" />
              ) : (
                <Upload className="w-5 h-5 text-[var(--accent-color)]" />
              )}
              <span className="text-xs font-medium text-[var(--text-primary)]">
                Klik untuk unggah Summary (.xlsx, .xls, .csv, .png, .jpg)
              </span>
              <span className="text-[11px] text-[var(--text-muted)]">
                Excel/CSV otomatis diubah menjadi tabel; beberapa blok tabel dalam satu sheet otomatis dipisahkan.
              </span>
            </button>

            {draft.summary_tables.length > 0 && (
              <div className="space-y-2">
                {draft.summary_tables.map((tbl, idx) => (
                  <div
                    key={tbl.id}
                    className="border border-[var(--border-color)] rounded p-2.5 bg-[var(--bg-body)] flex items-center justify-between gap-2"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <FileSpreadsheet className="w-4 h-4 text-[var(--accent-color)] shrink-0" />
                      <div className="min-w-0">
                        <p className="text-xs font-medium text-[var(--text-primary)] truncate">
                          Tabel Summary #{idx + 1} ({tbl.headers.length} kolom × {tbl.rows.length} baris)
                        </p>
                        <label className="inline-flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)] mt-0.5 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={Boolean(tbl.highlight_total_row)}
                            onChange={(e) =>
                              setDraft((prev) => ({
                                ...prev,
                                summary_tables: prev.summary_tables.map((t) =>
                                  t.id === tbl.id
                                    ? { ...t, highlight_total_row: e.target.checked }
                                    : t
                                ),
                              }))
                            }
                          />
                          Tebalkan baris terakhir sebagai Total
                        </label>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        setDraft((prev) => ({
                          ...prev,
                          summary_tables: prev.summary_tables.filter((t) => t.id !== tbl.id),
                        }))
                      }
                      className="p-1 text-[var(--text-muted)] hover:text-[var(--danger-color)]"
                      title="Hapus tabel"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            {draft.summary_images.length > 0 && (
              <div className="space-y-2">
                {draft.summary_images.map((img) => (
                  <div
                    key={img.id}
                    className="border border-[var(--border-color)] rounded p-2 bg-[var(--bg-body)] flex items-center gap-3"
                  >
                    <img
                      src={img.data_url}
                      alt={img.name}
                      className="w-14 h-12 object-cover rounded border border-[var(--border-color)] shrink-0"
                    />
                    <div className="flex-1 min-w-0">
                      <p className="text-xs font-medium text-[var(--text-primary)] truncate">
                        {img.name}
                      </p>
                      <input
                        type="text"
                        value={img.caption || ''}
                        onChange={(e) =>
                          setDraft((prev) => ({
                            ...prev,
                            summary_images: prev.summary_images.map((im) =>
                              im.id === img.id ? { ...im, caption: e.target.value } : im
                            ),
                          }))
                        }
                        placeholder="Keterangan gambar (opsional)"
                        className="input-field py-1 text-[11px] mt-1"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        setDraft((prev) => ({
                          ...prev,
                          summary_images: prev.summary_images.filter((im) => im.id !== img.id),
                        }))
                      }
                      className="p-1 text-[var(--text-muted)] hover:text-[var(--danger-color)]"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Section 4: PIC SIRCLO & Pihak Eksternal yang Bertanda Tangan */}
          <section className="bg-[var(--bg-surface)] border border-[var(--border-color)] rounded-lg p-4 space-y-3">
            <div className="flex items-center justify-between border-b border-[var(--border-color)] pb-2">
              <h2 className="text-sm font-bold text-[var(--text-primary)] flex items-center gap-1.5">
                <Users className="w-4 h-4 text-[var(--accent-color)]" />
                4. PIC Penanda Tangan
              </h2>
              <span className="text-[11px] text-[var(--text-muted)] tabular-nums">
                {draft.signers.length} orang
              </span>
            </div>

            {/* Global Signature Layout & Size Controls */}
            <div className="border border-[var(--border-color)] rounded-md p-3 bg-[var(--bg-body)] space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-[var(--text-primary)]">
                  Pengaturan Ukuran & Letak Tanda Tangan
                </span>
                <button
                  type="button"
                  onClick={() =>
                    setDraft((prev) => ({
                      ...prev,
                      signature_columns: 3,
                      signature_align: 'left',
                      signature_scale: 100,
                      signature_top_spacing: 0,
                    }))
                  }
                  className="text-[11px] text-[var(--accent-color)] hover:underline"
                >
                  Reset Default
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-[11px] text-[var(--text-muted)] mb-1">
                    Kolom per Baris
                  </label>
                  <div className="grid grid-cols-4 gap-1">
                    {([1, 2, 3, 4] as const).map((colCount) => (
                      <button
                        key={colCount}
                        type="button"
                        onClick={() =>
                          setDraft((prev) => ({ ...prev, signature_columns: colCount }))
                        }
                        className={`py-1 rounded text-xs font-semibold border transition-colors ${
                          (draft.signature_columns || 3) === colCount
                            ? 'bg-[var(--accent-color)] text-white border-[var(--accent-color)]'
                            : 'bg-[var(--bg-surface)] text-[var(--text-secondary)] border-[var(--border-color)] hover:bg-[var(--bg-secondary)]'
                        }`}
                      >
                        {colCount} Kol
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] text-[var(--text-muted)] mb-1">
                    Perataan Posisi Baris
                  </label>
                  <div className="grid grid-cols-3 gap-1">
                    {(
                      [
                        { value: 'left', label: 'Kiri' },
                        { value: 'center', label: 'Tengah' },
                        { value: 'right', label: 'Kanan' },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() =>
                          setDraft((prev) => ({ ...prev, signature_align: opt.value }))
                        }
                        className={`py-1 rounded text-xs font-semibold border transition-colors ${
                          (draft.signature_align || 'left') === opt.value
                            ? 'bg-[var(--accent-color)] text-white border-[var(--accent-color)]'
                            : 'bg-[var(--bg-surface)] text-[var(--text-secondary)] border-[var(--border-color)] hover:bg-[var(--bg-secondary)]'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)] mb-1">
                    <span>Ukuran Gambar TTD</span>
                    <span className="font-mono font-semibold text-[var(--text-primary)] tabular-nums">
                      {draft.signature_scale || 100}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={60}
                    max={180}
                    step={5}
                    value={draft.signature_scale || 100}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        signature_scale: Number(e.target.value),
                      }))
                    }
                    className="w-full accent-[var(--accent-color)] cursor-pointer"
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)] mb-1">
                    <span>Jarak Atas Blok TTD</span>
                    <span className="font-mono font-semibold text-[var(--text-primary)] tabular-nums">
                      {draft.signature_top_spacing ?? 0} px
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={40}
                    step={2}
                    value={draft.signature_top_spacing ?? 0}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        signature_top_spacing: Number(e.target.value),
                      }))
                    }
                    className="w-full accent-[var(--accent-color)] cursor-pointer"
                  />
                </div>
              </div>
            </div>

            <div className="space-y-3">
              {draft.signers.map((signer, index) => {
                const isRegisteredSigner = Boolean(signer.user_email);
                const isMeSigner =
                  isRegisteredSigner &&
                  signer.user_email!.trim().toLowerCase() === normalizedMyEmail;
                const isSignedCertified = Boolean(signer.is_certified && signer.signature_image);

                return (
                  <div
                    key={signer.id}
                    className="border border-[var(--border-color)] rounded p-3 bg-[var(--bg-body)] space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="text-xs font-semibold text-[var(--text-secondary)]">
                          Penandatangan #{index + 1}
                        </span>
                        {isRegisteredSigner &&
                          (isSignedCertified ? (
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold badge-success">
                              <CheckCircle2 className="w-3 h-3" />
                              ICSystem Certified
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold badge-warning">
                              <Clock className="w-3 h-3" />
                              Menunggu TTD
                            </span>
                          ))}
                      </div>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => moveSigner(index, -1)}
                          disabled={index === 0}
                          className="p-1 rounded hover:bg-[var(--bg-secondary)] disabled:opacity-30 text-[var(--text-secondary)]"
                          title="Geser naik"
                        >
                          <ArrowUp className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => moveSigner(index, 1)}
                          disabled={index === draft.signers.length - 1}
                          className="p-1 rounded hover:bg-[var(--bg-secondary)] disabled:opacity-30 text-[var(--text-secondary)]"
                          title="Geser turun"
                        >
                          <ArrowDown className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setDraft((prev) => ({
                              ...prev,
                              signers: prev.signers.filter((s) => s.id !== signer.id),
                            }))
                          }
                          className="p-1 rounded hover:bg-[var(--badge-danger-bg)] text-[var(--text-muted)] hover:text-[var(--danger-color)]"
                          title="Hapus penandatangan"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {/* Registered User Picker */}
                    <div>
                      <label className="block text-[11px] text-[var(--text-muted)] mb-0.5">
                        Akun User Terdaftar (untuk TTD Digital & Notifikasi)
                      </label>
                      <select
                        value={signer.user_email || ''}
                        onChange={(e) => {
                          const selectedEmail = e.target.value;
                          const matchedUser = sortedUsers.find(
                            (u) => u.email.toLowerCase() === selectedEmail.toLowerCase()
                          );
                          setDraft((prev) => ({
                            ...prev,
                            signers: prev.signers.map((s) => {
                              if (s.id !== signer.id) return s;
                              if (!selectedEmail || !matchedUser) {
                                const {
                                  user_email: _ue,
                                  user_name: _un,
                                  signed_at: _sa,
                                  signed_at_display: _sad,
                                  signed_by_uid: _sbu,
                                  signed_by_email: _sbe,
                                  ...rest
                                } = s;
                                return {
                                  ...rest,
                                  is_certified: false,
                                };
                              }
                              const switchedUser =
                                (s.user_email || '').toLowerCase() !==
                                matchedUser.email.toLowerCase();
                              if (switchedUser) {
                                const {
                                  signature_image: _si,
                                  signed_at: _sa,
                                  signed_at_display: _sad,
                                  signed_by_uid: _sbu,
                                  signed_by_email: _sbe,
                                  ...rest
                                } = s;
                                return {
                                  ...rest,
                                  party_side: 'SIRCLO' as const,
                                  user_email: matchedUser.email,
                                  user_name: matchedUser.name,
                                  name: matchedUser.name,
                                  is_certified: false,
                                };
                              }
                              return {
                                ...s,
                                party_side: 'SIRCLO' as const,
                                user_email: matchedUser.email,
                                user_name: matchedUser.name,
                                name: matchedUser.name,
                              };
                            }),
                          }));
                        }}
                        className="input-field py-1 text-xs"
                      >
                        <option value="">-- Input Manual / Pihak Eksternal --</option>
                        {sortedUsers.map((u) => (
                          <option key={u.id || u.email} value={u.email}>
                            {u.name} ({u.email})
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <div>
                        <label className="block text-[11px] text-[var(--text-muted)] mb-0.5">
                          Label Peran
                        </label>
                        <input
                          type="text"
                          list="ba-signer-roles"
                          value={signer.role_label}
                          onChange={(e) =>
                            setDraft((prev) => ({
                              ...prev,
                              signers: prev.signers.map((s) =>
                                s.id === signer.id ? { ...s, role_label: e.target.value } : s
                              ),
                            }))
                          }
                          placeholder="Dibuat oleh, / Disetujui, / Mengetahui,"
                          className="input-field py-1 text-xs"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] text-[var(--text-muted)] mb-0.5">
                          Pihak
                        </label>
                        <select
                          value={signer.party_side}
                          onChange={(e) =>
                            setDraft((prev) => ({
                              ...prev,
                              signers: prev.signers.map((s) =>
                                s.id === signer.id
                                  ? { ...s, party_side: e.target.value as 'SIRCLO' | 'EXTERNAL' }
                                  : s
                              ),
                            }))
                          }
                          className="input-field py-1 text-xs"
                        >
                          <option value="SIRCLO">SIRCLO</option>
                          <option value="EXTERNAL">
                            Pihak Eksternal ({draft.external_party_name || 'Eksternal'})
                          </option>
                        </select>
                      </div>
                      <div>
                        <label className="block text-[11px] text-[var(--text-muted)] mb-0.5">
                          Nama Lengkap
                        </label>
                        <input
                          type="text"
                          value={signer.name}
                          onChange={(e) =>
                            setDraft((prev) => ({
                              ...prev,
                              signers: prev.signers.map((s) =>
                                s.id === signer.id ? { ...s, name: e.target.value } : s
                              ),
                            }))
                          }
                          placeholder="Nama penandatangan"
                          className="input-field py-1 text-xs"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] text-[var(--text-muted)] mb-0.5">
                          Jabatan / Instansi
                        </label>
                        <input
                          type="text"
                          value={signer.title}
                          onChange={(e) =>
                            setDraft((prev) => ({
                              ...prev,
                              signers: prev.signers.map((s) =>
                                s.id === signer.id ? { ...s, title: e.target.value } : s
                              ),
                            }))
                          }
                          placeholder="Misal: Inventory Control Executive / BKS Medan"
                          className="input-field py-1 text-xs"
                        />
                      </div>
                    </div>

                    {/* Signing Action / Manual Upload Row */}
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-[var(--border-color)]/60">
                      {isRegisteredSigner ? (
                        <>
                          <div className="text-[11px] text-[var(--text-secondary)]">
                            {isSignedCertified ? (
                              <span className="text-emerald-600 font-medium">
                                Signed: {signer.signed_at_display}
                              </span>
                            ) : (
                              <span>
                                Menunggu tanda tangan digital dari{' '}
                                <strong>{signer.user_name || signer.name}</strong>
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-2">
                            {isMeSigner && (
                              <button
                                type="button"
                                onClick={() => handleTriggerSignNow(signer.id)}
                                disabled={isSigningBa}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-semibold bg-emerald-600 hover:bg-emerald-700 text-white transition-colors"
                              >
                                <ShieldCheck className="w-3 h-3" />
                                {isSignedCertified ? 'Tandatangani Ulang' : 'Tanda Tangani'}
                              </button>
                            )}
                            {isSignedCertified &&
                              (isMeSigner ||
                                currentUserRole === 'admin' ||
                                draft.authorId === currentUserUid) && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setDraft((prev) => ({
                                      ...prev,
                                      signers: prev.signers.map((s) => {
                                        if (s.id !== signer.id) return s;
                                        const {
                                          signature_image: _si,
                                          signed_at: _sa,
                                          signed_at_display: _sad,
                                          signed_by_uid: _sbu,
                                          signed_by_email: _sbe,
                                          ...rest
                                        } = s;
                                        return { ...rest, is_certified: false };
                                      }),
                                    }))
                                  }
                                  className="text-[11px] text-[var(--danger-color)] hover:underline"
                                >
                                  Reset TTD
                                </button>
                              )}
                          </div>
                        </>
                      ) : (
                        <>
                          <label className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[var(--accent-color)] cursor-pointer hover:underline">
                            <ImageIcon className="w-3.5 h-3.5" />
                            {signer.signature_image
                              ? 'Ganti Gambar Tanda Tangan'
                              : 'Unggah Tanda Tangan (Opsional)'}
                            <input
                              type="file"
                              accept=".png,.jpg,.jpeg,.webp"
                              className="hidden"
                              onChange={(e) => {
                                handleSignerSignatureUpload(signer.id, e.target.files?.[0]);
                                e.target.value = '';
                              }}
                            />
                          </label>
                          {signer.signature_image && (
                            <button
                              type="button"
                              onClick={() =>
                                setDraft((prev) => ({
                                  ...prev,
                                  signers: prev.signers.map((s) => {
                                    if (s.id !== signer.id) return s;
                                    const { signature_image: _si, ...rest } = s;
                                    return { ...rest, is_certified: false };
                                  }),
                                }))
                              }
                              className="text-[11px] text-[var(--danger-color)] hover:underline"
                            >
                              Hapus TTD
                            </button>
                          )}
                        </>
                      )}
                    </div>

                    {/* Per-signer Signature Size & Position Fine-tuning */}
                    {signer.signature_image && (
                      <div className="pt-2 border-t border-[var(--border-color)]/60 space-y-1.5">
                        <div className="flex items-center justify-between">
                          <span className="text-[11px] font-medium text-[var(--text-muted)]">
                            Sesuaikan Ukuran & Letak TTD Ini
                          </span>
                          {(signer.signature_scale !== undefined ||
                            (signer.signature_offset_x || 0) !== 0 ||
                            (signer.signature_offset_y || 0) !== 0) && (
                            <button
                              type="button"
                              onClick={() =>
                                setDraft((prev) => ({
                                  ...prev,
                                  signers: prev.signers.map((s) => {
                                    if (s.id !== signer.id) return s;
                                    const {
                                      signature_scale: _sc,
                                      signature_offset_x: _ox,
                                      signature_offset_y: _oy,
                                      ...rest
                                    } = s;
                                    return rest;
                                  }),
                                }))
                              }
                              className="text-[10.5px] text-[var(--accent-color)] hover:underline"
                            >
                              Reset TTD Ini
                            </button>
                          )}
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                          <div>
                            <div className="flex items-center justify-between text-[10.5px] text-[var(--text-muted)]">
                              <span>Ukuran</span>
                              <span className="font-mono tabular-nums text-[var(--text-primary)]">
                                {signer.signature_scale ?? (draft.signature_scale || 100)}%
                              </span>
                            </div>
                            <input
                              type="range"
                              min={60}
                              max={180}
                              step={5}
                              value={signer.signature_scale ?? (draft.signature_scale || 100)}
                              onChange={(e) => {
                                const val = Number(e.target.value);
                                setDraft((prev) => ({
                                  ...prev,
                                  signers: prev.signers.map((s) =>
                                    s.id === signer.id ? { ...s, signature_scale: val } : s
                                  ),
                                }));
                              }}
                              className="w-full accent-[var(--accent-color)] cursor-pointer"
                            />
                          </div>
                          <div>
                            <div className="flex items-center justify-between text-[10.5px] text-[var(--text-muted)]">
                              <span>Geser Kiri/Kanan</span>
                              <span className="font-mono tabular-nums text-[var(--text-primary)]">
                                {signer.signature_offset_x || 0}px
                              </span>
                            </div>
                            <input
                              type="range"
                              min={-30}
                              max={30}
                              step={2}
                              value={signer.signature_offset_x || 0}
                              onChange={(e) => {
                                const val = Number(e.target.value);
                                setDraft((prev) => ({
                                  ...prev,
                                  signers: prev.signers.map((s) =>
                                    s.id === signer.id ? { ...s, signature_offset_x: val } : s
                                  ),
                                }));
                              }}
                              className="w-full accent-[var(--accent-color)] cursor-pointer"
                            />
                          </div>
                          <div>
                            <div className="flex items-center justify-between text-[10.5px] text-[var(--text-muted)]">
                              <span>Geser Naik/Turun</span>
                              <span className="font-mono tabular-nums text-[var(--text-primary)]">
                                {signer.signature_offset_y || 0}px
                              </span>
                            </div>
                            <input
                              type="range"
                              min={-20}
                              max={20}
                              step={2}
                              value={signer.signature_offset_y || 0}
                              onChange={(e) => {
                                const val = Number(e.target.value);
                                setDraft((prev) => ({
                                  ...prev,
                                  signers: prev.signers.map((s) =>
                                    s.id === signer.id ? { ...s, signature_offset_y: val } : s
                                  ),
                                }));
                              }}
                              className="w-full accent-[var(--accent-color)] cursor-pointer"
                            />
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
              <datalist id="ba-signer-roles">
                {SIGNER_ROLE_PRESETS.map((r) => (
                  <option key={r} value={r} />
                ))}
              </datalist>
            </div>

            {draft.id &&
              draft.signers.some((s) => Boolean(s.user_email) && !s.signed_at) && (
                <button
                  type="button"
                  onClick={handleManualSendSignerNotifs}
                  disabled={isSendingSignNotifs}
                  className="w-full py-2 px-3 rounded border border-amber-500/40 bg-amber-500/10 hover:bg-amber-500/20 text-xs font-semibold text-amber-700 dark:text-amber-300 inline-flex items-center justify-center gap-1.5 transition-colors disabled:opacity-60"
                >
                  {isSendingSignNotifs ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Send className="w-3.5 h-3.5" />
                  )}
                  Kirim Notifikasi Permintaan TTD ke Penandatangan Terdaftar
                </button>
              )}

            <button
              type="button"
              onClick={() =>
                setDraft((prev) => ({
                  ...prev,
                  signers: [
                    ...prev.signers,
                    {
                      id: `sig_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
                      role_label: 'Mengetahui,',
                      party_side: 'SIRCLO',
                      name: '',
                      title: '',
                    },
                  ],
                }))
              }
              className="w-full py-2 px-3 rounded border border-dashed border-[var(--border-color)] hover:border-[var(--accent-color)] hover:bg-[var(--bg-surface-hover)] text-xs font-medium text-[var(--accent-color)] inline-flex items-center justify-center gap-1.5 transition-colors"
            >
              <Plus className="w-3.5 h-3.5" /> Tambah Penandatangan
            </button>
          </section>

          {/* Section 5: Lampiran & Subject Email (Halaman 2) */}
          <section className="bg-[var(--bg-surface)] border border-[var(--border-color)] rounded-lg p-4 space-y-3">
            <div className="flex items-center justify-between border-b border-[var(--border-color)] pb-2">
              <h2 className="text-sm font-bold text-[var(--text-primary)]">
                5. Upload Lampiran & Subject Email (Halaman 2)
              </h2>
              <span className="text-[11px] text-[var(--text-muted)]">Excel / CSV / Gambar</span>
            </div>

            <input
              ref={attachmentFileInputRef}
              type="file"
              multiple
              accept=".xlsx,.xls,.csv,.png,.jpg,.jpeg,.webp"
              className="hidden"
              onChange={(e) => {
                handleUploadFiles(e.target.files, 'attachment');
                if (attachmentFileInputRef.current) attachmentFileInputRef.current.value = '';
              }}
            />

            <button
              type="button"
              onClick={() => attachmentFileInputRef.current?.click()}
              disabled={isParsingAttachment}
              className="w-full border border-dashed border-[var(--border-color)] hover:border-[var(--accent-color)] rounded-lg py-4 px-3 flex flex-col items-center justify-center gap-1.5 text-center hover:bg-[var(--bg-surface-hover)] transition-colors"
            >
              {isParsingAttachment ? (
                <Loader2 className="w-5 h-5 animate-spin text-[var(--accent-color)]" />
              ) : (
                <Upload className="w-5 h-5 text-[var(--accent-color)]" />
              )}
              <span className="text-xs font-medium text-[var(--text-primary)]">
                Klik untuk unggah Lampiran (.xlsx, .xls, .csv, .png, .jpg)
              </span>
              <span className="text-[11px] text-[var(--text-muted)]">
                Mendukung tabel rincian item/selisih atau screenshot lampiran.
              </span>
            </button>

            {draft.attachment_tables.length > 0 && (
              <div className="space-y-2">
                {draft.attachment_tables.map((tbl, idx) => (
                  <div
                    key={tbl.id}
                    className="border border-[var(--border-color)] rounded p-2.5 bg-[var(--bg-body)] flex items-center justify-between gap-2"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <TableIcon className="w-4 h-4 text-[var(--accent-color)] shrink-0" />
                      <p className="text-xs font-medium text-[var(--text-primary)] truncate">
                        Tabel Lampiran #{idx + 1} ({tbl.headers.length} kolom × {tbl.rows.length} baris)
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        setDraft((prev) => ({
                          ...prev,
                          attachment_tables: prev.attachment_tables.filter((t) => t.id !== tbl.id),
                        }))
                      }
                      className="p-1 text-[var(--text-muted)] hover:text-[var(--danger-color)]"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            {draft.attachment_images.length > 0 && (
              <div className="space-y-2">
                {draft.attachment_images.map((img) => (
                  <div
                    key={img.id}
                    className="border border-[var(--border-color)] rounded p-2 bg-[var(--bg-body)] flex items-center gap-3"
                  >
                    <img
                      src={img.data_url}
                      alt={img.name}
                      className="w-14 h-12 object-cover rounded border border-[var(--border-color)] shrink-0"
                    />
                    <div className="flex-1 min-w-0">
                      <p className="text-xs font-medium text-[var(--text-primary)] truncate">
                        {img.name}
                      </p>
                      <input
                        type="text"
                        value={img.caption || ''}
                        onChange={(e) =>
                          setDraft((prev) => ({
                            ...prev,
                            attachment_images: prev.attachment_images.map((im) =>
                              im.id === img.id ? { ...im, caption: e.target.value } : im
                            ),
                          }))
                        }
                        placeholder="Keterangan gambar (opsional)"
                        className="input-field py-1 text-[11px] mt-1"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        setDraft((prev) => ({
                          ...prev,
                          attachment_images: prev.attachment_images.filter(
                            (im) => im.id !== img.id
                          ),
                        }))
                      }
                      className="p-1 text-[var(--text-muted)] hover:text-[var(--danger-color)]"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            {/* Subject Email */}
            <div className="pt-1">
              <div className="flex items-center justify-between mb-1">
                <label className="text-xs font-medium text-[var(--text-secondary)] flex items-center gap-1.5">
                  <Mail className="w-3.5 h-3.5" /> Subject Email
                </label>
                <button
                  type="button"
                  onClick={() => {
                    setEmailSubjectEditedManually(false);
                    setDraft((prev) => ({
                      ...prev,
                      email_subject: buildSuggestedEmailSubject(
                        prev.external_party_name,
                        prev.subject_name,
                        prev.period_month,
                        prev.period_year
                      ),
                    }));
                  }}
                  className="text-[11px] text-[var(--accent-color)] hover:underline inline-flex items-center gap-1"
                >
                  <Sparkles className="w-3 h-3" /> Isi Saran Otomatis
                </button>
              </div>
              <input
                type="text"
                value={draft.email_subject}
                onChange={(e) => {
                  setEmailSubjectEditedManually(true);
                  setDraft((prev) => ({ ...prev, email_subject: e.target.value }));
                }}
                placeholder="Misal: [BKS Medan] Monthly Stock Take 11-2026"
                className="input-field py-1.5 text-sm"
              />
            </div>
          </section>
        </div>
        )}

        {/* RIGHT PANE: LIVE A4 DOCUMENT PREVIEW & PRINT SOURCE */}
        <div
          className={`flex-1 bg-[var(--bg-secondary)] overflow-auto p-4 md:p-6 ba-print-scroll-wrapper ${
            isDraftCreator && mobilePane === 'form' ? 'hidden lg:block' : 'block'
          }`}
        >
          {/* Non-creator Assigned Signer Banner in Preview-Only Mode */}
          {!isDraftCreator && myPendingSignersOnDraft.length > 0 && (
            <div className="no-print max-w-[794px] mx-auto mb-3 bg-amber-500/10 border border-amber-500/30 rounded-lg px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <ShieldCheck className="w-4 h-4 text-amber-600 shrink-0" />
                <p className="text-xs text-[var(--text-primary)]">
                  Anda terdaftar sebagai penandatangan (
                  <strong>
                    {myPendingSignersOnDraft.map((s) => s.role_label || 'Penandatangan').join(', ')}
                  </strong>
                  ). Periksa pratinjau dokumen di bawah lalu klik tanda tangani.
                </p>
              </div>
              <button
                type="button"
                onClick={() => handleTriggerSignNow()}
                disabled={isSigningBa}
                className="bg-emerald-600 hover:bg-emerald-700 text-white rounded font-medium text-xs py-1.5 px-3 inline-flex items-center gap-1.5 shrink-0 transition-colors"
              >
                {isSigningBa ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <ShieldCheck className="w-3.5 h-3.5" />
                )}
                Tanda Tangani Sekarang
              </button>
            </div>
          )}

          {!isDraftCreator &&
            myPendingSignersOnDraft.length === 0 &&
            mySignedSignersOnDraft.length > 0 && (
              <div className="no-print max-w-[794px] mx-auto mb-3 bg-emerald-500/10 border border-emerald-500/30 rounded-lg px-4 py-2 flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                <p className="text-xs font-medium text-emerald-700 dark:text-emerald-300">
                  Anda telah menandatangani Berita Acara ini secara digital (ICSystem Certified).
                </p>
              </div>
            )}

          {/* Preview Zoom Toolbar */}
          <div className="no-print flex items-center justify-between max-w-[794px] mx-auto mb-3 text-xs text-[var(--text-secondary)]">
            <span className="inline-flex items-center gap-1.5 font-medium">
              <Eye className="w-3.5 h-3.5" />
              Pratinjau Dokumen A4 (Halaman 1 & 2)
            </span>
            <div className="inline-flex items-center gap-1 bg-[var(--bg-surface)] border border-[var(--border-color)] rounded px-1.5 py-0.5">
              <button
                type="button"
                onClick={() => setPreviewZoom((z) => Math.max(60, z - 10))}
                className="p-1 hover:bg-[var(--bg-secondary)] rounded"
                title="Perkecil"
              >
                <ZoomOut className="w-3.5 h-3.5" />
              </button>
              <span className="w-10 text-center font-mono tabular-nums">{previewZoom}%</span>
              <button
                type="button"
                onClick={() => setPreviewZoom((z) => Math.min(110, z + 10))}
                className="p-1 hover:bg-[var(--bg-secondary)] rounded"
                title="Perbesar"
              >
                <ZoomIn className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* Scaled Wrapper (reset automatically inside @media print) */}
          <div
            className="origin-top transition-transform duration-150 print:transform-none"
            style={{
              transform: `scale(${previewZoom / 100})`,
            }}
          >
            <BeritaAcaraDocument data={draft} estimatedNextSequence={estimatedNextSeq} />
          </div>
        </div>
      </div>

      {/* Popup Modal Tambah Data Dropdown Proses / Subjek / Nama Pihak Eksternal */}
      {addOptionModal && (
        <div className="no-print fixed inset-0 z-[200] flex items-center justify-center bg-black/50 p-4">
          <form
            onSubmit={handleSaveDropdownOption}
            className="bg-[var(--bg-surface)] border border-[var(--border-color)] rounded-lg max-w-md w-full p-5 shadow-xl space-y-4"
          >
            <div className="flex items-center justify-between border-b border-[var(--border-color)] pb-2.5">
              <h3 className="text-base font-bold text-[var(--text-primary)]">
                {addOptionModal.type === 'process'
                  ? 'Tambah Data Proses'
                  : addOptionModal.type === 'subject'
                  ? 'Tambah Data Subjek Proses'
                  : 'Tambah Nama Pihak Eksternal'}
              </h3>
              <button
                type="button"
                onClick={() => setAddOptionModal(null)}
                className="p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                  {addOptionModal.type === 'process'
                    ? 'Nama Proses'
                    : addOptionModal.type === 'subject'
                    ? 'Nama Subjek'
                    : 'Nama Pihak Eksternal'}
                </label>
                <input
                  type="text"
                  autoFocus
                  value={newOptionName}
                  onChange={(e) => {
                    const val = e.target.value;
                    setNewOptionName(val);
                  }}
                  placeholder={
                    addOptionModal.type === 'process'
                      ? 'Misal: Rekonsiliasi'
                      : addOptionModal.type === 'subject'
                      ? 'Misal: Monthly Stock Take'
                      : 'Misal: BKS Medan'
                  }
                  className="input-field py-1.5 text-sm"
                />
              </div>

              {addOptionModal.type !== 'process' && (
                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                    {addOptionModal.type === 'subject'
                      ? 'Singkatan Subjek (untuk Penomoran BA)'
                      : 'Singkatan Pihak Eksternal (untuk Penomoran BA)'}
                  </label>
                  <input
                    type="text"
                    value={newOptionCode}
                    onChange={(e) => setNewOptionCode(e.target.value.toUpperCase())}
                    placeholder={
                      addOptionModal.type === 'subject'
                        ? 'Misal: MST / MCC / BTB'
                        : 'Misal: BKS'
                    }
                    className="input-field py-1.5 text-sm font-mono uppercase"
                  />
                </div>
              )}
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-[var(--border-color)]">
              <button
                type="button"
                onClick={() => setAddOptionModal(null)}
                disabled={isSavingOption}
                className="btn-secondary text-sm py-1.5 px-3"
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={isSavingOption}
                className="btn-primary text-sm py-1.5 px-4 inline-flex items-center gap-1.5"
              >
                {isSavingOption && <Loader2 className="w-4 h-4 animate-spin" />}
                Simpan
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Konfirmasi Tanda Tangan Digital BA */}
      {signConfirmModal && myDigitalSignature && (
        <div className="no-print fixed inset-0 z-[210] flex items-center justify-center bg-black/55 p-4">
          <div className="bg-[var(--bg-surface)] border border-[var(--border-color)] rounded-xl max-w-md w-full p-5 shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-[var(--border-color)] pb-2.5">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-5 h-5 text-emerald-500" />
                <h3 className="text-base font-bold text-[var(--text-primary)]">
                  Konfirmasi Tanda Tangan Digital
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setSignConfirmModal(null)}
                className="p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="text-xs text-[var(--text-secondary)] space-y-1">
              <p>
                Dokumen:{' '}
                <strong className="font-mono text-[var(--text-primary)]">
                  {draft.ba_number}
                </strong>
              </p>
              <p>
                Subjek: <strong className="text-[var(--text-primary)]">{draft.subject_name}</strong> —{' '}
                {draft.external_party_name}
              </p>
            </div>

            <div className="border border-[var(--border-color)] rounded-lg p-3 bg-white text-gray-900 flex flex-col items-center text-center">
              <div className="w-full max-w-[210px] flex items-center justify-between gap-2 px-1 mb-1">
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
              <div className="w-[140px] h-[42px] flex items-center justify-center my-1 overflow-hidden">
                <img
                  src={myDigitalSignature}
                  alt="Tanda Tangan Saya"
                  className="max-h-[42px] max-w-[140px] object-contain"
                />
              </div>
              <p className="text-[8px] text-gray-500">
                Signed: {formatCertifiedTimestamp(new Date())}
              </p>
              <p className="text-xs font-medium underline mt-1">{currentUserName}</p>
            </div>

            <div className="flex items-center justify-between gap-2 pt-2 border-t border-[var(--border-color)]">
              <button
                type="button"
                onClick={() => {
                  const sid = signConfirmModal.signerId;
                  setSignConfirmModal(null);
                  setPendingSignSetupTarget({ signerId: sid });
                  setIsSignatureModalOpen(true);
                }}
                className="text-xs font-medium text-[var(--accent-color)] hover:underline"
              >
                Ubah Tanda Tangan
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setSignConfirmModal(null)}
                  disabled={isSigningBa}
                  className="btn-secondary text-xs py-1.5 px-3"
                >
                  Batal
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    const sid = signConfirmModal.signerId;
                    setSignConfirmModal(null);
                    await handleSignBaSlot(myDigitalSignature, sid);
                  }}
                  disabled={isSigningBa}
                  className="bg-emerald-600 hover:bg-emerald-700 text-white rounded font-medium text-xs py-1.5 px-4 inline-flex items-center gap-1.5"
                >
                  {isSigningBa ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <ShieldCheck className="w-3.5 h-3.5" />
                  )}
                  Sah & Tanda Tangani
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Konfirmasi Simpan Perubahan BA & Reset Tanda Tangan */}
      {saveConfirmModal && (
        <div className="no-print fixed inset-0 z-[215] flex items-center justify-center bg-black/55 p-4">
          <div className="bg-[var(--bg-surface)] border border-[var(--border-color)] rounded-xl max-w-md w-full p-5 shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-[var(--border-color)] pb-2.5">
              <div className="flex items-center gap-2">
                {saveConfirmModal.signedSigners.length > 0 ? (
                  <AlertTriangle className="w-5 h-5 text-amber-500 shrink-0" />
                ) : (
                  <FileText className="w-5 h-5 text-[var(--accent-color)] shrink-0" />
                )}
                <h3 className="text-base font-bold text-[var(--text-primary)]">
                  {saveConfirmModal.signedSigners.length > 0
                    ? 'Konfirmasi Simpan & Reset Tanda Tangan'
                    : draft.sequence_number > 0
                    ? 'Konfirmasi Simpan Perubahan'
                    : 'Konfirmasi Terbitkan Berita Acara'}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setSaveConfirmModal(null)}
                disabled={isSaving}
                className="p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="text-xs text-[var(--text-secondary)] space-y-1">
              <p>
                Nomor BA:{' '}
                <strong className="font-mono text-[var(--text-primary)]">
                  {draft.sequence_number > 0 ? draft.ba_number : estimatedFullNumber}
                </strong>
              </p>
              <p>
                Subjek: <strong className="text-[var(--text-primary)]">{draft.subject_name}</strong> —{' '}
                {draft.external_party_name}
              </p>
            </div>

            {saveConfirmModal.signedSigners.length > 0 ? (
              <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 space-y-2 text-xs">
                <p className="font-semibold text-amber-700 dark:text-amber-300">
                  Dokumen ini sudah ditandatangani secara digital oleh:
                </p>
                <ul className="space-y-1 pl-4 list-disc text-[var(--text-primary)]">
                  {saveConfirmModal.signedSigners.map((s) => (
                    <li key={s.id}>
                      <strong>{s.name || s.user_name}</strong>
                      {s.role_label ? ` (${s.role_label})` : ''}
                    </li>
                  ))}
                </ul>
                <p className="text-[var(--text-secondary)] leading-relaxed pt-1">
                  Menyimpan perubahan akan <strong>me-reset seluruh tanda tangan</strong> yang sudah
                  ada
                  {saveConfirmModal.targetStatus === 'FINAL'
                    ? ' dan mengirimkan kembali notifikasi permintaan tanda tangan kepada seluruh penandatangan terdaftar.'
                    : ' pada draft ini.'}
                </p>
              </div>
            ) : (
              <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                {draft.sequence_number > 0
                  ? 'Apakah Anda yakin ingin menyimpan perubahan pada Berita Acara ini?'
                  : 'Apakah Anda yakin ingin menyimpan dan menerbitkan Berita Acara ini?'}
                {saveConfirmModal.targetStatus === 'FINAL' &&
                draft.signers.some((s) => Boolean(s.user_email))
                  ? ' Notifikasi permintaan tanda tangan akan dikirim ke penandatangan terdaftar yang belum menandatangani.'
                  : ''}
              </p>
            )}

            <div className="flex justify-end gap-2 pt-2 border-t border-[var(--border-color)]">
              <button
                type="button"
                onClick={() => setSaveConfirmModal(null)}
                disabled={isSaving}
                className="btn-secondary text-xs py-1.5 px-3"
              >
                Batal
              </button>
              <button
                type="button"
                onClick={async () => {
                  const { targetStatus, signedSigners } = saveConfirmModal;
                  setSaveConfirmModal(null);
                  await executeSaveBa(targetStatus, signedSigners.length > 0);
                }}
                disabled={isSaving}
                className={`${
                  saveConfirmModal.signedSigners.length > 0
                    ? 'bg-amber-600 hover:bg-amber-700 text-white rounded font-medium'
                    : 'btn-primary'
                } text-xs py-1.5 px-4 inline-flex items-center gap-1.5 transition-colors`}
              >
                {isSaving ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : saveConfirmModal.signedSigners.length > 0 ? (
                  <AlertTriangle className="w-3.5 h-3.5" />
                ) : (
                  <Save className="w-3.5 h-3.5" />
                )}
                {saveConfirmModal.signedSigners.length > 0
                  ? 'Ya, Simpan & Reset TTD'
                  : 'Ya, Simpan Perubahan'}
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
      )}

      {/* Modal Kelola / Buat Tanda Tangan Digital (tersedia di List & Detail BA) */}
      <DigitalSignatureModal
        isOpen={isSignatureModalOpen}
        onClose={() => {
          setIsSignatureModalOpen(false);
          setPendingSignSetupTarget(null);
        }}
        userUid={currentUserUid}
        userEmail={currentUserEmail}
        userName={currentUserName}
        currentSignature={myDigitalSignature}
        onApplyAndSign={
          pendingSignSetupTarget
            ? async (sig) => {
                await handleSignBaSlot(sig, pendingSignSetupTarget.signerId);
              }
            : undefined
        }
        applyButtonLabel={
          pendingSignSetupTarget ? 'Simpan & Tanda Tangani BA' : 'Simpan Tanda Tangan'
        }
      />
    </>
  );
});

export default BeritaAcaraView;
