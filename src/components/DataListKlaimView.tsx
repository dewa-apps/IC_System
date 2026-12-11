import React, { useState, useMemo, forwardRef, useImperativeHandle, useRef, useEffect, useCallback } from 'react';
import { DataListKlaim, Attachment, ActivityLog, BeritaAcara } from '../types';
import { collection, addDoc, updateDoc, deleteDoc, doc, serverTimestamp, setDoc, arrayUnion, query, where, orderBy, limit, getDocs } from 'firebase/firestore';
import { db, auth } from '../firebase';
import { Search, Plus, Trash2, Edit2, ExternalLink, ChevronUp, ChevronDown, ListIcon, X, ChevronLeft, ChevronRight, Filter, Upload, Loader2, Calendar, FileText, Image as ImageIcon, FileSpreadsheet, File as FileIcon, BarChart3, Download, RefreshCw } from 'lucide-react';
import toast from 'react-hot-toast';
import { apiFetch, formatDoc } from '../apiInterceptor';
import { StatusDropdown, getStatusBadgeClass } from './StatusDropdown';

export interface DataListKlaimViewRef {
  openAddModal: () => void;
  openEditModal: (item: DataListKlaim) => void;
}

const STATUS_OPTIONS = [
  { value: 'Open', label: 'Open' },
  { value: 'In Progress', label: 'In Progress' },
  { value: 'Waiting Approval', label: 'Waiting Approval' },
  { value: 'Pending Finance', label: 'Pending Fin' },
  { value: 'Done', label: 'Done' },
  { value: 'Cancelled', label: 'Cancelled' }
];

interface DataListKlaimViewProps {
  dataKlaim: DataListKlaim[];
  dataBeritaAcara?: BeritaAcara[];
  searchQuery: string;
  onClearSearch?: () => void;
  metadataOptions: {
    claim_type: string[];
    wh_name_klaim: string[];
    partner_klaim: string[];
    subsidiary: string[];
  };
  onCreateBa?: (klaim: DataListKlaim) => void;
  onOpenBa?: (baId: string) => void;
}

const getPageNumbers = (current: number, total: number) => {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
  if (current <= 4) return [1, 2, 3, 4, 5, '...', total];
  if (current >= total - 3) return [1, '...', total - 4, total - 3, total - 2, total - 1, total];
  return [1, '...', current - 1, current, current + 1, '...', total];
};

const getFileIcon = (mimeType: string) => {
  if (mimeType.startsWith('image/')) return <ImageIcon className="w-5 h-5 text-blue-500" />;
  if (mimeType === 'application/pdf') return <FileText className="w-5 h-5 text-red-500" />;
  if (mimeType.includes('spreadsheet') || mimeType.includes('excel') || mimeType.includes('csv')) return <FileSpreadsheet className="w-5 h-5 text-green-500" />;
  if (mimeType.includes('word') || mimeType.includes('document')) return <FileText className="w-5 h-5 text-blue-700" />;
  return <FileIcon className="w-5 h-5 text-[var(--text-secondary)]" />;
};

const formatDateSafely = (dateVal: any, isTime: boolean = false) => {
  if (!dateVal) return '';
  try {
    let dateObj;
    if (typeof dateVal?.toDate === 'function') {
      dateObj = dateVal.toDate();
    } else {
      dateObj = new Date(dateVal);
    }
    if (isNaN(dateObj.getTime())) return '';
    return isTime 
      ? dateObj.toLocaleString('id-ID', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
      : dateObj.toISOString().split('T')[0];
  } catch (e) {
    return '';
  }
};

const DataListKlaimView = forwardRef<DataListKlaimViewRef, DataListKlaimViewProps>(({ dataKlaim, dataBeritaAcara = [], searchQuery, onClearSearch, metadataOptions, onCreateBa, onOpenBa }, ref) => {
  // Filters
  const [selectedTypes, setSelectedTypes] = useState<string[]>([]);
  const [selectedStatus, setSelectedStatus] = useState<string[]>([]);
  const [selectedWHP, setSelectedWHP] = useState<string[]>([]);
  const [isFilterOpen, setIsFilterOpen] = useState(false);
  const [activeFilterSubmenu, setActiveFilterSubmenu] = useState<string | null>(null);

  // Sort
  const [sortField, setSortField] = useState<keyof DataListKlaim>('display_id');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('desc');

  // Pagination
  const [currentPage, setCurrentPage] = useState(1);
  const [rowsPerPage, setRowsPerPage] = useState(50);
  
  // Date Filter
  const [dateFilter, setDateFilter] = useState<string>('all');
  const [startDate, setStartDate] = useState<string>('');
  const [endDate, setEndDate] = useState<string>('');

  // View Mode
  const [viewMode, setViewMode] = useState<'list' | 'summary'>('list');

  const toggleArrayItem = (setter: React.Dispatch<React.SetStateAction<string[]>>, item: string) => {
    setter(prev => prev.includes(item) ? prev.filter(i => i !== item) : [...prev, item]);
    setCurrentPage(1);
  };
  
  const [updatingStatusId, setUpdatingStatusId] = useState<string | null>(null);

  const logActivity = async (klaimId: string, action: string, details: string) => {
    const user = auth.currentUser;
    const userName = user?.displayName || user?.email || 'Unknown User';
    try {
      await addDoc(collection(db, 'activity_log'), {
        task_id: klaimId,
        user: userName,
        action,
        details,
        created_at: serverTimestamp()
      });
    } catch (e) {
      console.error("Failed to log activity", e);
    }
  };

  const handleStatusChange = async (id: string, value: string, oldStatus?: string) => {
    setUpdatingStatusId(id);
    try {
      await updateDoc(doc(db, 'data_list_klaim', id), { status: value });
      await logActivity(id, "Updated Klaim", `Status changed from '${oldStatus || 'None'}' to '${value}'`);
      toast.success('Status updated successfully');
    } catch (error: any) {
      toast.error('Failed to update status: ' + error.message);
    } finally {
      setUpdatingStatusId(null);
    }
  };

  // Resizing
  const [colWidths, setColWidths] = useState<{ [key: string]: number }>({
    display_id: 100,
    claim_type: 140,
    whp_name: 180,
    invoice_date: 120,
    invoice_no: 140,
    description: 250,
    claim_value: 120,
    due: 120,
    status: 140,
    success_claim: 130,
    percent_success: 100,
    remark: 180,
    note: 180
  });
  const [resizingCol, setResizingCol] = useState<{ key: string, startX: number, startWidth: number } | null>(null);
  const isResizingRef = React.useRef(false);

  const uniqueClaimTypes = useMemo(() => Array.from(new Set([...metadataOptions.claim_type, ...dataKlaim.map(j => j.claim_type).filter(Boolean)])).sort(), [metadataOptions.claim_type, dataKlaim]);
  const uniqueWHPs = useMemo(() => Array.from(new Set([...metadataOptions.wh_name_klaim, ...dataKlaim.map(j => j.whp_name).filter(Boolean)])).sort(), [metadataOptions.wh_name_klaim, dataKlaim]);
  const uniquePartners = useMemo(() => Array.from(new Set([...metadataOptions.partner_klaim, ...dataKlaim.map(j => j.partner).filter(Boolean)])).sort(), [metadataOptions.partner_klaim, dataKlaim]);
  const uniqueSubsidiaries = useMemo(() => Array.from(new Set([...metadataOptions.subsidiary, ...dataKlaim.map(j => j.subsidiary).filter(Boolean)])).sort(), [metadataOptions.subsidiary, dataKlaim]);

  const [showFilters, setShowFilters] = useState(false);

  const filteredData = useMemo(() => {
    let filtered = [...dataKlaim];

    if (searchQuery.trim()) {
      const ms = searchQuery.toLowerCase();
      filtered = filtered.filter(item => 
        (item.display_id || '').toLowerCase().includes(ms) ||
        (item.invoice_no || '').toLowerCase().includes(ms) ||
        (item.description || '').toLowerCase().includes(ms) ||
        (item.whp_name || '').toLowerCase().includes(ms) ||
        (item.subject_email || '').toLowerCase().includes(ms) ||
        (item.remark || '').toLowerCase().includes(ms) ||
        (item.note || '').toLowerCase().includes(ms)
      );
    }

    if (selectedTypes.length > 0) {
      filtered = filtered.filter(item => selectedTypes.includes(item.claim_type));
    }
    if (selectedStatus.length > 0) {
      filtered = filtered.filter(item => selectedStatus.includes(item.status));
    }
    if (selectedWHP.length > 0) {
      filtered = filtered.filter(item => selectedWHP.includes(item.whp_name));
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

      filtered = filtered.filter(j => {
        const dateStr = j.invoice_date || new Date().toISOString().split('T')[0];
        const taskDate = new Date(dateStr);
        return taskDate >= start && taskDate <= end;
      });
    }

    filtered.sort((a, b) => {
      let valA: any = a[sortField];
      let valB: any = b[sortField];
      
      if (valA === undefined || valA === null) valA = '';
      if (valB === undefined || valB === null) valB = '';

      if (typeof valA === 'string' && typeof valB === 'string') {
        return sortOrder === 'asc' 
          ? valA.localeCompare(valB, undefined, { numeric: true, sensitivity: 'base' }) 
          : valB.localeCompare(valA, undefined, { numeric: true, sensitivity: 'base' });
      }
      if (typeof valA === 'number' && typeof valB === 'number') {
        return sortOrder === 'asc' ? valA - valB : valB - valA;
      }
      return sortOrder === 'asc' ? (valA > valB ? 1 : -1) : (valB > valA ? 1 : -1);
    });

    return filtered;
  }, [dataKlaim, searchQuery, selectedTypes, selectedStatus, selectedWHP, sortField, sortOrder, dateFilter, startDate, endDate]);

  const totalPages = Math.ceil(filteredData.length / rowsPerPage);
  const currentData = useMemo(() => {
    const start = (currentPage - 1) * rowsPerPage;
    return filteredData.slice(start, start + rowsPerPage);
  }, [filteredData, currentPage, rowsPerPage]);

  const handleSort = (field: keyof DataListKlaim) => {
    if (isResizingRef.current) return;
    if (sortField === field) {
      setSortOrder(sortOrder === 'asc' ? 'desc' : 'asc');
    } else {
      setSortField(field);
      setSortOrder('asc');
    }
  };

  const handleMouseMove = React.useCallback((e: MouseEvent) => {
    if (!resizingCol) return;
    isResizingRef.current = true;
    const diff = e.clientX - resizingCol.startX;
    const newWidth = Math.max(50, resizingCol.startWidth + diff);
    setColWidths(prev => ({ ...prev, [resizingCol.key]: newWidth }));
  }, [resizingCol]);

  const handleMouseUp = React.useCallback(() => {
    setResizingCol(null);
    setTimeout(() => { isResizingRef.current = false; }, 50);
  }, []);

  React.useEffect(() => {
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

  // Form State
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<DataListKlaim | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [isDeleting, setIsDeleting] = useState<string | null>(null);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [activities, setActivities] = useState<ActivityLog[]>([]);
  const [isDeletingAttachment, setIsDeletingAttachment] = useState<number | string | null>(null);
  const [pendingFiles, setPendingFiles] = useState<File[]>([]);
  const fileInputRef = React.useRef<HTMLInputElement>(null);

  const [formData, setFormData] = useState<Partial<DataListKlaim>>({
    claim_type: '',
    invoice_date: '',
    invoice_no: '',
    description: '',
    subject_email: '',
    link_data: '',
    whp_name: '',
    partner: '',
    claim_value: 0,
    tax: 0,
    subsidiary: '',
    status: 'Open',
    remark: '',
    success_claim: 0,
    note: ''
  });

  const fetchAttachments = async (id: string) => {
    try {
      const res = await apiFetch(`/api/klaim/${id}/attachments`);
      if (res.ok) {
        setAttachments(await res.json());
      }
    } catch (err) {
      console.error("Failed to fetch attachments", err);
    }
  };

  const fetchActivities = async (id: string) => {
    try {
      const res = await apiFetch(`/api/klaim/${id}/activities`);
      if (res.ok) {
        setActivities(await res.json());
      }
    } catch (err) {
      console.error("Failed to fetch activities", err);
    }
  };

  // Linked Berita Acara lookup (0 extra reads when dataBeritaAcara is already in memory, otherwise bounded 1-query lookup on modal open)
  const [linkedBasForModal, setLinkedBasForModal] = useState<BeritaAcara[]>([]);
  const [isLoadingLinkedBas, setIsLoadingLinkedBas] = useState(false);
  const linkedBaCacheRef = useRef<Map<string, BeritaAcara[]>>(new Map());
  const fallbackAllBaRef = useRef<BeritaAcara[] | null>(null);
  const [linkedBaRenderTick, setLinkedBaRenderTick] = useState(0);

  const matchLinkedBasForKlaim = useCallback((list: BeritaAcara[], klaimId: string): BeritaAcara[] => {
    return list.filter(
      (ba) =>
        ba.linked_klaim_id === klaimId ||
        (ba.linked_source_type === 'klaim' && ba.linked_source_id === klaimId)
    );
  }, []);

  const getInMemoryLinkedBas = useCallback(
    (klaimId: string): BeritaAcara[] => {
      if (dataBeritaAcara.length > 0) {
        return matchLinkedBasForKlaim(dataBeritaAcara, klaimId);
      }
      if (fallbackAllBaRef.current) {
        return matchLinkedBasForKlaim(fallbackAllBaRef.current, klaimId);
      }
      return linkedBaCacheRef.current.get(klaimId) || [];
    },
    [dataBeritaAcara, matchLinkedBasForKlaim, linkedBaRenderTick]
  );

  const loadLinkedBasForKlaim = useCallback(
    async (klaimId: string, force = false) => {
      if (!klaimId) {
        setLinkedBasForModal([]);
        return;
      }
      if (!force) {
        if (dataBeritaAcara.length > 0) {
          setLinkedBasForModal(matchLinkedBasForKlaim(dataBeritaAcara, klaimId));
          return;
        }
        if (fallbackAllBaRef.current) {
          setLinkedBasForModal(matchLinkedBasForKlaim(fallbackAllBaRef.current, klaimId));
          return;
        }
        if (linkedBaCacheRef.current.has(klaimId)) {
          setLinkedBasForModal(linkedBaCacheRef.current.get(klaimId) || []);
          return;
        }
      }

      setIsLoadingLinkedBas(true);
      try {
        if (force && dataBeritaAcara.length > 0) {
          setLinkedBasForModal(matchLinkedBasForKlaim(dataBeritaAcara, klaimId));
          return;
        }
        const q = query(
          collection(db, 'berita_acara'),
          where('linked_klaim_id', '==', klaimId),
          limit(20)
        );
        const snap = await getDocs(q);
        const matches = snap.docs.map(formatDoc) as BeritaAcara[];
        linkedBaCacheRef.current.set(klaimId, matches);
        setLinkedBasForModal(matches);
        setLinkedBaRenderTick((t) => t + 1);
      } catch (err: any) {
        const msg = String(err?.message || '').toLowerCase();
        if (err?.code === 'failed-precondition' || msg.includes('index')) {
          try {
            const fallbackSnap = await getDocs(
              query(collection(db, 'berita_acara'), orderBy('updated_at', 'desc'), limit(100))
            );
            const allBas = fallbackSnap.docs.map(formatDoc) as BeritaAcara[];
            fallbackAllBaRef.current = allBas;
            const matches = matchLinkedBasForKlaim(allBas, klaimId);
            setLinkedBasForModal(matches);
            setLinkedBaRenderTick((t) => t + 1);
          } catch (fallbackErr) {
            console.warn('Fallback linked BA query failed:', fallbackErr);
            setLinkedBasForModal([]);
          }
        } else {
          console.warn('Failed to load linked BAs for klaim:', err);
          setLinkedBasForModal([]);
        }
      } finally {
        setIsLoadingLinkedBas(false);
      }
    },
    [dataBeritaAcara, matchLinkedBasForKlaim]
  );

  useEffect(() => {
    if (!isModalOpen || !editingItem?.id) {
      setLinkedBasForModal([]);
      return;
    }
    void loadLinkedBasForKlaim(editingItem.id, false);
  }, [isModalOpen, editingItem?.id, dataBeritaAcara, loadLinkedBasForKlaim]);

  const handleFileUpload = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    
    for (let i = 0; i < files.length; i++) {
       if (files[i].size > 20 * 1024 * 1024) {
          toast.error("File size exceeds 20MB limit. Please compress the file first.");
          if (fileInputRef.current) fileInputRef.current.value = '';
          return;
       }
    }

    const newFiles = Array.from(files);

    if (!editingItem) {
      setPendingFiles(prev => [...prev, ...newFiles]);
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }

    setIsUploading(true);
    let uploadedCount = 0;
    let latestFolderUrl: string | undefined = undefined;
    try {
      for (const file of newFiles) {
        const payloadData = new FormData();
        payloadData.append('file', file);
        if (formData.invoice_date) {
            payloadData.append('invoice_date', formData.invoice_date);
        }
        if (formData.whp_name) {
            payloadData.append('whp_name', formData.whp_name);
        }
        const res = await apiFetch(`/api/klaim/${editingItem.id}/attachments`, {
          method: 'POST',
          body: payloadData
        });
        if (!res.ok) throw new Error('Upload failed');
        const data = await res.json();
        if (data.folder_url) latestFolderUrl = data.folder_url;
        uploadedCount++;
      }
    } catch (err) {
      console.error("Upload error", err);
      toast.error('Failed to upload one or more files');
    } finally {
      if (uploadedCount > 0) {
        toast.success(`Successfully uploaded ${uploadedCount} file(s)`);
        fetchAttachments(editingItem.id);
        fetchActivities(editingItem.id);
        if (latestFolderUrl) {
          setFormData(prev => ({ ...prev, link_data: latestFolderUrl }));
        }
      }
      setIsUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleDeleteAttachment = async (id: string | number) => {
    setIsDeletingAttachment(id);
    try {
      const res = await apiFetch(`/api/attachments/${id}`, { method: 'DELETE' });
      if (res.ok && editingItem) {
        fetchAttachments(editingItem.id);
        fetchActivities(editingItem.id);
        toast.success("Attachment deleted");
      } else {
        toast.error("Failed to delete attachment");
      }
    } catch (err) {
      console.error(err);
      toast.error("An error occurred while deleting attachment");
    } finally {
      setIsDeletingAttachment(null);
    }
  };

  useImperativeHandle(ref, () => ({
    openAddModal: () => {
      setEditingItem(null);
      setFormData({
        claim_type: '',
        invoice_date: '',
        invoice_no: '',
        description: '',
        subject_email: '',
        link_data: '',
        whp_name: '',
        partner: '',
        claim_value: 0,
        tax: 0,
        subsidiary: '',
        status: 'Open',
        remark: '',
        success_claim: 0,
        note: ''
      });
      setIsModalOpen(true);
    },
    openEditModal: (item: DataListKlaim) => {
      openEditModal(item);
    }
  }));

  const openEditModal = (item: DataListKlaim) => {
    setEditingItem(item);
    setFormData({
      claim_type: item.claim_type || '',
      invoice_date: item.invoice_date || '',
      invoice_no: item.invoice_no || '',
      description: item.description || '',
      subject_email: item.subject_email || '',
      link_data: item.link_data || '',
      whp_name: item.whp_name || '',
      partner: item.partner || '',
      claim_value: item.claim_value || 0,
      tax: item.tax || 0,
      subsidiary: item.subsidiary || '',
      status: item.status || 'Open',
      remark: item.remark || '',
      success_claim: item.success_claim !== undefined ? item.success_claim : 0,
      note: item.note || ''
    });
    setAttachments([]);
    setActivities([]);
    fetchAttachments(item.id);
    fetchActivities(item.id);
    setPendingFiles([]);
    setIsModalOpen(true);
  };

  const handleWHPChange = (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
    const newWhp = e.target.value;
    // Auto-fill partner if found in existing data
    const existing = dataKlaim.find(d => d.whp_name === newWhp && d.partner);
    setFormData(prev => ({
      ...prev,
      whp_name: newWhp,
      partner: existing ? existing.partner : prev.partner
    }));
  };

  const handleClaimValueTaxChange = (field: 'claim_value' | 'tax' | 'success_claim', valStr: string) => {
    const val = parseFloat(valStr) || 0;
    setFormData(prev => {
      const newVal = { ...prev, [field]: val };
      return newVal;
    });
  };

  const handleNumberPaste = (e: React.ClipboardEvent<HTMLInputElement>, field: 'claim_value' | 'tax' | 'success_claim') => {
    const pasted = e.clipboardData.getData('text');
    if (!pasted) return;
    
    e.preventDefault();
    
    // Remove space, currency symbols, keeping only digits, dot, comma, minus
    let cleaned = pasted.replace(/[^\d.,\-]/g, '');
    
    // Match explicit decimals: 1 or 2 digits at the end
    const match2 = cleaned.match(/^(.*)(,|\.)(\d{2})$/);
    const match1 = cleaned.match(/^(.*)(,|\.)(\d{1})$/);
    
    if (match2) {
      const mainInt = match2[1].replace(/[,.]/g, '');
      cleaned = `${mainInt}.${match2[3]}`;
    } else if (match1) {
      const mainInt = match1[1].replace(/[,.]/g, '');
      cleaned = `${mainInt}.${match1[3]}`;
    } else {
      // e.g. 4,528,144 or 4.528.144 -> strip all
      cleaned = cleaned.replace(/[,.]/g, '');
    }

    const val = parseFloat(cleaned);
    if (!isNaN(val)) {
      handleClaimValueTaxChange(field, String(val));
    }
  };

  const handleDelete = async (id: string) => {
    setIsDeleting(id);
    try {
      const targetItem = dataKlaim.find(d => d.id === id);
      await deleteDoc(doc(db, 'data_list_klaim', id));
      if (targetItem) {
        await logActivity(id, "Deleted Klaim", `Deleted Klaim ${targetItem.display_id || targetItem.invoice_no}`);
      }
      toast.success("Deleted successfully");
      setIsModalOpen(false);
      setShowDeleteConfirm(false);
    } catch (err: any) {
      toast.error('Failed to delete: ' + err.message);
    } finally {
      setIsDeleting(null);
    }
  };

  const handleSave = async () => {
    setIsSaving(true);
    setIsModalOpen(false); // Close immediately for better UX
    
    try {
      const calculatedDue = (formData.claim_value || 0) + (formData.tax || 0);
      const calculatedPercentSuccess = calculatedDue > 0 ? Math.round(((formData.success_claim || 0) / calculatedDue * 100) * 100) / 100 : 0;

      const finalData = {
        ...formData,
        due: calculatedDue,
        percent_success: calculatedPercentSuccess,
        updated_at: serverTimestamp()
      };

      if (editingItem) {
        await updateDoc(doc(db, 'data_list_klaim', editingItem.id), finalData);
        // Find changes
        const changes: string[] = [];
        if (editingItem.claim_type !== formData.claim_type) changes.push(`Claim Type: ${editingItem.claim_type} -> ${formData.claim_type}`);
        if (editingItem.invoice_no !== formData.invoice_no) changes.push(`Invoice No: ${editingItem.invoice_no} -> ${formData.invoice_no}`);
        if (editingItem.invoice_date !== formData.invoice_date) changes.push(`Invoice Date: ${editingItem.invoice_date} -> ${formData.invoice_date}`);
        if (editingItem.claim_value !== formData.claim_value) changes.push(`Claim Value: ${editingItem.claim_value} -> ${formData.claim_value}`);
        if (editingItem.tax !== formData.tax) changes.push(`Tax: ${editingItem.tax} -> ${formData.tax}`);
        if (editingItem.success_claim !== formData.success_claim) changes.push(`Success Claim: ${editingItem.success_claim} -> ${formData.success_claim}`);
        if (editingItem.note !== formData.note) changes.push(`Note: ${editingItem.note} -> ${formData.note}`);
        if (editingItem.status !== formData.status) changes.push(`Status: ${editingItem.status} -> ${formData.status}`);

        const detailsStr = changes.length > 0 ? changes.join('\n') : "Klaim details updated";
        await logActivity(editingItem.id, "Updated Klaim", detailsStr);
        
        toast.success("Klaim updated");
      } else {
        // Find existing KL count
        const klDocs = dataKlaim.filter(d => d.display_id?.startsWith('KL-'));
        let maxId = 0;
        klDocs.forEach(d => {
          const num = parseInt(d.display_id!.replace('KL-', ''));
          if (!isNaN(num) && num > maxId) maxId = num;
        });
        const nextIdStr = `KL-${String(maxId + 1).padStart(4, '0')}`;
        
        const newRef = await addDoc(collection(db, 'data_list_klaim'), {
          ...finalData,
          display_id: nextIdStr,
          created_at: serverTimestamp()
        });
        
        await logActivity(newRef.id, "Created Klaim", `Created Klaim ${nextIdStr}`);

        // Handle offline file uploads
        if (pendingFiles.length > 0) {
          toast.success("Creating klaim and uploading files...");
          let uploadedCount = 0;
          for (const file of pendingFiles) {
            const uploadData = new FormData();
            uploadData.append('file', file);
            const res = await apiFetch(`/api/klaim/${newRef.id}/attachments`, {
              method: 'POST',
              body: uploadData
            });
            if (res.ok) uploadedCount++;
          }
          if (uploadedCount > 0) toast.success(`Successfully uploaded ${uploadedCount} file(s)`);
        } else {
          toast.success("New Klaim created");
        }
      }
    } catch (err: any) {
      toast.error("Failed to save: " + err.message);
    } finally {
      setIsSaving(false);
    }
  };

  const formatCurrency = (val: number) => {
    return new Intl.NumberFormat('id-ID', { 
      style: 'currency', 
      currency: 'IDR',
      minimumFractionDigits: 0,
      maximumFractionDigits: 0
    }).format(Math.round(val));
  };

  const formatDate = (dateStr: string) => {
    if (!dateStr) return '-';
    try {
       const fd = new Date(dateStr);
       return new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }).format(fd);
    } catch (e) {
      return dateStr;
    }
  };

  const renderFilterSelect = (
    label: string, 
    options: string[], 
    selectedValues: string[], 
    onChange: (vals: string[]) => void
  ) => {
    return (
      <div className="flex flex-col gap-1.5 flex-1 min-w-[200px]">
        <label className="text-xs font-medium text-[var(--text-secondary)]">{label}</label>
        <div className="flex flex-wrap gap-2 p-2 bg-[var(--bg-secondary)] rounded-md border border-[var(--border-color)] max-h-32 overflow-y-auto">
          {options.length === 0 && <span className="text-xs text-[var(--text-muted)] italic py-1">No options</span>}
          {options.map(opt => (
            <label key={opt} className="flex items-center gap-2 cursor-pointer hover:bg-[var(--bg-surface)] px-2 py-1 rounded w-full">
              <input
                type="checkbox"
                checked={selectedValues.includes(opt)}
                onChange={(e) => {
                  if (e.target.checked) onChange([...selectedValues, opt]);
                  else onChange(selectedValues.filter(v => v !== opt));
                }}
                className="rounded border-[var(--border-color)] bg-[var(--bg-surface)] text-[var(--accent-color)]"
              />
              <span className="text-sm text-[var(--text-primary)] truncate">{opt}</span>
            </label>
          ))}
        </div>
      </div>
    );
  };

  const activeFiltersCount = selectedTypes.length + selectedStatus.length + selectedWHP.length;

  const summaryStats = useMemo(() => {
    let totalDue = 0;
    let totalTax = 0;
    let totalClaim = 0;
    let totalSuccessClaim = 0;
    let outstandingCount = 0;
    let outstandingAmount = 0;
    const statusCounts: Record<string, number> = {};
    const statusAmounts: Record<string, number> = {};
    const partnerCounts: Record<string, number> = {};
    const partnerAmounts: Record<string, number> = {};
    const partnerSuccessAmounts: Record<string, number> = {};
    const typeCounts: Record<string, number> = {};
    const typeAmounts: Record<string, number> = {};

    filteredData.forEach(item => {
      totalClaim += (item.claim_value || 0);
      totalTax += (item.tax || 0);
      totalDue += (item.due || 0);
      totalSuccessClaim += (item.success_claim || 0);

      if (!item.invoice_date) {
        outstandingCount++;
        outstandingAmount += (item.due || 0);
      }

      const st = item.status || 'None';
      if (!statusCounts[st]) { statusCounts[st] = 0; statusAmounts[st] = 0; }
      statusCounts[st]++;
      statusAmounts[st] += (item.due || 0);

      const p = item.partner || 'Unknown';
      if (!partnerCounts[p]) { partnerCounts[p] = 0; partnerAmounts[p] = 0; partnerSuccessAmounts[p] = 0; }
      partnerCounts[p]++;
      partnerAmounts[p] += (item.due || 0);
      partnerSuccessAmounts[p] += (item.success_claim || 0);

      const t = item.claim_type || 'Unknown';
      if (!typeCounts[t]) { typeCounts[t] = 0; typeAmounts[t] = 0; }
      typeCounts[t]++;
      typeAmounts[t] += (item.due || 0);
    });

    return { totalDue, totalTax, totalClaim, totalSuccessClaim, outstandingCount, outstandingAmount, statusCounts, statusAmounts, partnerCounts, partnerAmounts, partnerSuccessAmounts, typeCounts, typeAmounts };
  }, [filteredData]);

  const handleExportCSV = () => {
    const headers = ['ID', 'Status', 'Subject Email', 'Subsidiary', 'Claim Type', 'WHP Name', 'Invoice Date', 'Invoice No', 'Partner', 'Claim Value', 'Tax', 'Due', 'Success Claim', '% Success', 'Remark', 'Note', 'Created At'];
    
    const stripHtml = (html: string) => {
      if (!html) return '';
      const doc = new DOMParser().parseFromString(html, 'text/html');
      return doc.body.textContent || "";
    };

    const rows = filteredData.map(item => {
      const percentStr = item.percent_success !== undefined && item.percent_success !== null 
        ? `${item.percent_success}%` 
        : (item.due && item.due > 0 && item.success_claim ? `${((item.success_claim / item.due) * 100).toFixed(2)}%` : '0%');

      // Create local formatted values, replace undefined with '' and quotes with double quotes
      return [
        item.display_id || `KL-${item.id}`,
        item.status || '',
        `"${item.subject_email ? item.subject_email.replace(/"/g, '""') : ''}"`,
        item.subsidiary || '',
        item.claim_type || '',
        item.whp_name || '',
        item.invoice_date || '',
        `"${item.invoice_no ? item.invoice_no.replace(/"/g, '""') : ''}"`,
        item.partner || '',
        item.claim_value || 0,
        item.tax || 0,
        item.due || 0,
        item.success_claim || 0,
        `"${percentStr}"`,
        `"${stripHtml(item.remark || '').replace(/"/g, '""')}"`,
        `"${stripHtml(item.note || '').replace(/"/g, '""')}"`,
        formatDateSafely(item.created_at)
      ].join(',');
    });

    const csvContent = [headers.join(','), ...rows].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `data_list_klaim_export_${formatDateSafely(new Date()) || 'data'}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  return (
    <div className="flex-1 flex flex-col p-4 md:p-6 bg-[var(--bg-body)] h-full overflow-hidden">
      <div className="mb-4 flex items-center justify-between gap-4">
        
        <div className="flex flex-wrap items-center gap-2">
          {/* Filter Dropdown */}
          <div className="relative group/main z-20">
            <button 
              onClick={() => setIsFilterOpen(!isFilterOpen)}
              className="flex items-center gap-1.5 px-3 py-1.5 bg-[var(--bg-secondary)] border border-[var(--border-color)] rounded text-xs font-bold text-[var(--text-muted)] hover:bg-[var(--bg-primary)] transition-colors"
            >
              <Filter className="w-3.5 h-3.5" />
              Filters {activeFiltersCount > 0 && `(${activeFiltersCount})`}
            </button>
            
            {isFilterOpen && (
              <div className="fixed inset-0 z-40" onClick={() => { setIsFilterOpen(false); setActiveFilterSubmenu(null); }} />
            )}
          
          <div className={`absolute top-full left-0 mt-1 w-48 bg-[var(--bg-surface)] border border-[var(--border-color)] rounded-md shadow-lg transition-all z-50 py-2 ${isFilterOpen ? 'opacity-100 visible' : 'opacity-0 invisible lg:group-hover/main:opacity-100 lg:group-hover/main:visible'}`}>
            
            {/* Status Submenu */}
            <div 
              className="relative group/status px-4 py-2 hover:bg-[var(--bg-primary)] cursor-pointer flex justify-between items-center text-sm text-[var(--text-primary)]"
              onClick={() => setActiveFilterSubmenu(activeFilterSubmenu === 'status' ? null : 'status')}
            >
              <span className="font-medium">Status {selectedStatus.length > 0 && `(${selectedStatus.length})`}</span>
              <ChevronRight className="w-4 h-4 text-[var(--text-muted)] lg:group-hover/status:text-[var(--text-primary)]" />
              
              <div 
                className={`absolute top-0 left-full ml-1 w-48 bg-[var(--bg-surface)] border border-[var(--border-color)] rounded-md shadow-lg transition-all z-50 p-2 max-h-96 overflow-y-auto ${activeFilterSubmenu === 'status' ? 'opacity-100 visible' : 'opacity-0 invisible lg:group-hover/status:opacity-100 lg:group-hover/status:visible'}`}
                onClick={e => e.stopPropagation()}
              >
                <div className="space-y-1">
                  {["Open", "In Progress", "Waiting Approval", "Pending Finance", "Done"].map(st => (
                    <label key={`fs-${st}`} className="flex items-center gap-2 p-1.5 hover:bg-[var(--bg-primary)] rounded cursor-pointer">
                      <input 
                        type="checkbox" 
                        checked={selectedStatus.includes(st)}
                        onChange={() => toggleArrayItem(setSelectedStatus, st)} 
                        className="rounded border-gray-300 dark:border-gray-600 bg-[var(--bg-primary)] h-3.5 w-3.5" 
                      />
                      <span className="text-sm text-[var(--text-primary)]">{st}</span>
                    </label>
                  ))}
                </div>
              </div>
            </div>

            {/* Type Submenu */}
            {uniqueClaimTypes.length > 0 && (
              <div 
                className="relative group/type px-4 py-2 hover:bg-[var(--bg-primary)] cursor-pointer flex justify-between items-center text-sm text-[var(--text-primary)]"
                onClick={() => setActiveFilterSubmenu(activeFilterSubmenu === 'type' ? null : 'type')}
              >
                <span className="font-medium">Claim Type {selectedTypes.length > 0 && `(${selectedTypes.length})`}</span>
                <ChevronRight className="w-4 h-4 text-[var(--text-muted)] lg:group-hover/type:text-[var(--text-primary)]" />
                
                <div 
                  className={`absolute top-0 left-full ml-1 w-48 bg-[var(--bg-surface)] border border-[var(--border-color)] rounded-md shadow-lg transition-all z-50 p-2 max-h-96 overflow-y-auto ${activeFilterSubmenu === 'type' ? 'opacity-100 visible' : 'opacity-0 invisible lg:group-hover/type:opacity-100 lg:group-hover/type:visible'}`}
                  onClick={e => e.stopPropagation()}
                >
                  <div className="space-y-1">
                    {uniqueClaimTypes.map(t => (
                      <label key={`ft-${t}`} className="flex items-center gap-2 p-1.5 hover:bg-[var(--bg-primary)] rounded cursor-pointer">
                        <input 
                          type="checkbox" 
                          checked={selectedTypes.includes(t)}
                          onChange={() => toggleArrayItem(setSelectedTypes, t)} 
                          className="rounded border-gray-300 dark:border-gray-600 bg-[var(--bg-primary)] h-3.5 w-3.5" 
                        />
                        <span className="text-sm text-[var(--text-primary)]">{t}</span>
                      </label>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {/* WHP Name Submenu */}
            {uniqueWHPs.length > 0 && (
              <div 
                className="relative group/whp px-4 py-2 hover:bg-[var(--bg-primary)] cursor-pointer flex justify-between items-center text-sm text-[var(--text-primary)]"
                onClick={() => setActiveFilterSubmenu(activeFilterSubmenu === 'whp' ? null : 'whp')}
              >
                <span className="font-medium">WHP Name {selectedWHP.length > 0 && `(${selectedWHP.length})`}</span>
                <ChevronRight className="w-4 h-4 text-[var(--text-muted)] lg:group-hover/whp:text-[var(--text-primary)]" />
                
                <div 
                  className={`absolute top-0 left-full ml-1 w-48 bg-[var(--bg-surface)] border border-[var(--border-color)] rounded-md shadow-lg transition-all z-50 p-2 max-h-96 overflow-y-auto ${activeFilterSubmenu === 'whp' ? 'opacity-100 visible' : 'opacity-0 invisible lg:group-hover/whp:opacity-100 lg:group-hover/whp:visible'}`}
                  onClick={e => e.stopPropagation()}
                >
                  <div className="space-y-1">
                    {uniqueWHPs.map(w => (
                      <label key={`fw-${w}`} className="flex items-center gap-2 p-1.5 hover:bg-[var(--bg-primary)] rounded cursor-pointer">
                        <input 
                          type="checkbox" 
                          checked={selectedWHP.includes(w)}
                          onChange={() => toggleArrayItem(setSelectedWHP, w)} 
                          className="rounded border-gray-300 dark:border-gray-600 bg-[var(--bg-primary)] h-3.5 w-3.5" 
                        />
                        <span className="text-sm text-[var(--text-primary)]">{w}</span>
                      </label>
                    ))}
                  </div>
                </div>
              </div>
            )}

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
              <option className="bg-[var(--bg-body)] text-[var(--text-primary)]" value="all">All Time</option>
              <option className="bg-[var(--bg-body)] text-[var(--text-primary)]" value="today">Today</option>
              <option className="bg-[var(--bg-body)] text-[var(--text-primary)]" value="last7">Last 7 Days</option>
              <option className="bg-[var(--bg-body)] text-[var(--text-primary)]" value="thisMonth">This Month</option>
              <option className="bg-[var(--bg-body)] text-[var(--text-primary)]" value="lastMonth">Last Month</option>
              <option className="bg-[var(--bg-body)] text-[var(--text-primary)]" value="thisYear">This Year</option>
              <option className="bg-[var(--bg-body)] text-[var(--text-primary)]" value="lastYear">Last Year</option>
              <option className="bg-[var(--bg-body)] text-[var(--text-primary)]" value="semester1">Semester 1 (Jan-Jun)</option>
              <option className="bg-[var(--bg-body)] text-[var(--text-primary)]" value="semester2">Semester 2 (Jul-Dec)</option>
              <option className="bg-[var(--bg-body)] text-[var(--text-primary)]" value="custom">Custom Range</option>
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
              onClick={() => {
                setSelectedTypes([]);
                setSelectedStatus([]);
                setSelectedWHP([]);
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
            onClick={handleExportCSV}
            className="flex items-center gap-1.5 px-3 py-1.5 bg-[var(--bg-surface)] border border-[var(--border-color)] rounded text-xs font-bold text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)] hover:text-[var(--accent-color)] transition-colors"
            title="Export to CSV"
          >
            <Download className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Export CSV</span>
          </button>
          
          {/* View Toggle */}
          <div className="flex items-center bg-[var(--bg-secondary)] p-1 rounded-md border border-[var(--border-color)]">
            <button 
              onClick={() => setViewMode('list')}
              className={`flex items-center gap-2 px-3 py-1.5 rounded text-xs font-bold transition-all ${viewMode === 'list' ? 'bg-[var(--bg-surface)] shadow-sm text-[var(--accent-color)]' : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'}`}
              title="List View"
            >
              <ListIcon className="w-3.5 h-3.5" />
              <span className="hidden lg:inline">List</span>
            </button>
            <button 
              onClick={() => setViewMode('summary')}
              className={`flex items-center gap-2 px-3 py-1.5 rounded text-xs font-bold transition-all ${viewMode === 'summary' ? 'bg-[var(--bg-surface)] shadow-sm text-[var(--accent-color)]' : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'}`}
              title="Summary View"
            >
              <BarChart3 className="w-3.5 h-3.5" />
              <span className="hidden lg:inline">Summary</span>
            </button>
          </div>
        </div>
      </div>

      {/* Main Table Content */}
      <div className="flex-1 bg-[var(--bg-surface)] border border-[var(--border-color)] rounded-lg shadow-sm flex flex-col overflow-hidden">
        {filteredData.length === 0 ? (
          <div className="text-center py-12">
            <ListIcon className="w-12 h-12 text-[var(--text-muted)] mx-auto mb-4" />
            <h3 className="text-lg font-bold text-[var(--text-secondary)] mb-2">No Klaim found</h3>
            <p className="text-sm text-[var(--text-muted)]">Check your filters or create a new klaim.</p>
          </div>
        ) : viewMode === 'summary' ? (
          <div className="flex-1 overflow-auto p-4 md:p-6 space-y-6 bg-[var(--bg-secondary)]">
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-4">
              <div className="p-4 bg-[var(--bg-surface)] border border-[var(--border-color)] rounded-xl shadow-sm">
                <div className="text-xs font-bold text-[var(--text-muted)] uppercase tracking-wider mb-2">Outstanding (No Inv Date)</div>
                <div className="text-2xl font-black text-amber-500">{formatCurrency(summaryStats.outstandingAmount)}</div>
                <div className="text-xs text-[var(--text-muted)] mt-1">{summaryStats.outstandingCount} items</div>
              </div>
              <div className="p-4 bg-[var(--bg-surface)] border border-[var(--border-color)] rounded-xl shadow-sm">
                <div className="text-xs font-bold text-[var(--text-muted)] uppercase tracking-wider mb-2">Total Due</div>
                <div className="text-2xl font-black text-rose-500">{formatCurrency(summaryStats.totalDue)}</div>
              </div>
              <div className="p-4 bg-[var(--bg-surface)] border border-[var(--border-color)] rounded-xl shadow-sm">
                <div className="text-xs font-bold text-[var(--text-muted)] uppercase tracking-wider mb-2">Total Tax</div>
                <div className="text-2xl font-black text-[var(--text-primary)]">{formatCurrency(summaryStats.totalTax)}</div>
              </div>
              <div className="p-4 bg-[var(--bg-surface)] border border-[var(--border-color)] rounded-xl shadow-sm">
                <div className="text-xs font-bold text-[var(--text-muted)] uppercase tracking-wider mb-2">Total Claim Value</div>
                <div className="text-2xl font-black text-[var(--text-primary)]">{formatCurrency(summaryStats.totalClaim)}</div>
              </div>
              <div className="p-4 bg-[var(--bg-surface)] border border-[var(--border-color)] rounded-xl shadow-sm">
                <div className="text-xs font-bold text-[var(--text-muted)] uppercase tracking-wider mb-2">Total Success Claim</div>
                <div className="text-2xl font-black text-emerald-500">{formatCurrency(summaryStats.totalSuccessClaim)}</div>
                <div className="text-xs text-[var(--text-muted)] mt-1">
                  {summaryStats.totalDue > 0 ? `${((summaryStats.totalSuccessClaim / summaryStats.totalDue) * 100).toFixed(1)}% of Due` : '0%'}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
              {/* Claims by Status */}
              <div className="p-4 bg-[var(--bg-surface)] border border-[var(--border-color)] rounded-xl shadow-sm">
                <h3 className="text-sm font-bold text-[var(--text-primary)] border-b border-[var(--border-color)] pb-3 mb-4">Summary by Status</h3>
                <div className="space-y-3">
                  {Object.entries(summaryStats.statusCounts).map(([status, count]) => (
                    <div key={status} className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <StatusDropdown value={status as any} onChange={() => {}} disabled options={STATUS_OPTIONS} />
                        <span className="text-sm text-[var(--text-muted)] font-medium">({count} items)</span>
                      </div>
                      <div className="text-sm font-bold text-[var(--text-primary)]">
                        {formatCurrency(summaryStats.statusAmounts[status])}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Claims by Type */}
              <div className="p-4 bg-[var(--bg-surface)] border border-[var(--border-color)] rounded-xl shadow-sm">
                <h3 className="text-sm font-bold text-[var(--text-primary)] border-b border-[var(--border-color)] pb-3 mb-4">Summary by Claim Type</h3>
                <div className="space-y-3">
                  {Object.entries(summaryStats.typeCounts).map(([type, count]) => (
                    <div key={type} className="flex items-center justify-between hover:bg-[var(--bg-secondary)] p-2 rounded -mx-2 transition-colors">
                      <div className="flex flex-col">
                        <span className="text-sm font-bold text-[var(--text-primary)]">{type}</span>
                        <span className="text-xs text-[var(--text-muted)]">{count} items</span>
                      </div>
                      <div className="text-sm font-bold text-[var(--text-primary)]">
                        {formatCurrency(summaryStats.typeAmounts[type])}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Claims by Partner */}
              <div className="p-4 bg-[var(--bg-surface)] border border-[var(--border-color)] rounded-xl shadow-sm">
                <div className="flex items-center justify-between border-b border-[var(--border-color)] pb-3 mb-4">
                  <h3 className="text-sm font-bold text-[var(--text-primary)]">Summary by Partner</h3>
                  <span className="text-xs text-[var(--text-muted)] font-medium">Due & Success</span>
                </div>
                <div className="space-y-3">
                  {Object.entries(summaryStats.partnerCounts).map(([partner, count]) => {
                    const dueAmt = summaryStats.partnerAmounts[partner] || 0;
                    const successAmt = summaryStats.partnerSuccessAmounts[partner] || 0;
                    const pct = dueAmt > 0 ? ((successAmt / dueAmt) * 100).toFixed(1) : '0.0';

                    return (
                      <div key={partner} className="flex items-center justify-between hover:bg-[var(--bg-secondary)] p-2 rounded -mx-2 transition-colors">
                        <div className="flex flex-col">
                          <span className="text-sm font-bold text-[var(--text-primary)]">{partner}</span>
                          <span className="text-xs text-[var(--text-muted)]">{count} {count === 1 ? 'item' : 'items'}</span>
                        </div>
                        <div className="text-right flex flex-col items-end">
                          <div className="text-sm font-bold text-[var(--text-primary)]">
                            {formatCurrency(dueAmt)}
                          </div>
                          <div className="flex items-center gap-1.5 mt-0.5">
                            <span className="text-xs text-[var(--text-muted)] font-mono">{formatCurrency(successAmt)}</span>
                            <span className={`px-1.5 py-0.2 rounded text-[11px] font-bold font-mono ${
                              Number(pct) >= 80 
                                ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400' 
                                : Number(pct) > 0 
                                  ? 'bg-blue-500/15 text-blue-600 dark:text-blue-400' 
                                  : 'bg-zinc-500/10 text-[var(--text-muted)]'
                            }`}>
                              {pct}%
                            </span>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>
        ) : (
          <>
          <div className="flex-1 overflow-auto overflow-x-auto min-w-0 pb-10">
            <table className="w-full text-left border-collapse table-fixed select-none">
              <thead className="bg-[var(--bg-surface)] sticky top-0 z-10 shadow-[0_1px_0_var(--border-color)]">
                <tr>
                  {[
                    { key: 'display_id', label: 'ID' },
                    { key: 'status', label: 'Status' },
                    { key: 'subject_email', label: 'Sub Email' },
                    { key: 'subsidiary', label: 'Subsidiary' },
                    { key: 'claim_type', label: 'Claim Type' },
                    { key: 'whp_name', label: 'WHP Name' },
                    { key: 'invoice_date', label: 'Invoice Date' },
                    { key: 'invoice_no', label: 'Invoice No' },
                    { key: 'claim_value', label: 'Claim Value' },
                    { key: 'due', label: 'Due' },
                    { key: 'success_claim', label: 'Success Claim' },
                    { key: 'percent_success', label: '% Success' },
                    { key: 'remark', label: 'Remark' }
                  ].map((col) => (
                    <th 
                      key={col.key} 
                      className="px-4 py-3 text-[10px] font-bold text-[var(--text-secondary)] uppercase tracking-wider cursor-pointer hover:bg-[var(--bg-secondary)] relative group"
                      style={{ width: colWidths[col.key] || 150 }}
                      onClick={() => handleSort(col.key as keyof DataListKlaim)}
                    >
                      <div className="flex items-center gap-1 overflow-hidden">
                         <span className="truncate">{col.label}</span>
                         {sortField === col.key ? (
                           sortOrder === 'asc' ? <ChevronUp className="w-3 h-3 text-[var(--accent-color)] flex-shrink-0" /> : <ChevronDown className="w-3 h-3 text-[var(--accent-color)] flex-shrink-0" />
                         ) : (
                           <div className="w-3" />
                         )}
                      </div>
                      <div
                        className="absolute right-0 top-0 bottom-0 w-1 cursor-col-resize hover:bg-[var(--accent-color)] opacity-0 group-hover:opacity-100 z-10 transition-colors"
                        onMouseDown={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          setResizingCol({ key: col.key, startX: e.clientX, startWidth: colWidths[col.key] || 150 });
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
                {currentData.map((item, idx) => {
                  return (
                    <tr 
                      key={item.id} 
                      className="hover:bg-[var(--bg-secondary)] transition-colors group cursor-pointer"
                      onClick={() => openEditModal(item)}
                    >
                      <td className="px-4 py-2 text-[var(--text-primary)] font-medium" style={{ maxWidth: colWidths.display_id }}>
                        <div className="truncate">{item.display_id || '-'}</div>
                        {(() => {
                          const linkedBas = getInMemoryLinkedBas(item.id);
                          if (linkedBas.length === 0) return null;
                          const primaryBa = linkedBas[0];
                          return (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                if (linkedBas.length === 1 && onOpenBa) {
                                  onOpenBa(primaryBa.id);
                                } else {
                                  openEditModal(item);
                                }
                              }}
                              className="mt-0.5 inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-500/10 border border-emerald-500/30 text-emerald-700 dark:text-emerald-300 text-[10px] font-mono hover:bg-emerald-500/20 max-w-full truncate"
                              title={linkedBas.map((b) => `${b.ba_number} (${b.status})`).join(', ')}
                            >
                              <FileText className="w-2.5 h-2.5 shrink-0" />
                              <span className="truncate">
                                {linkedBas.length === 1
                                  ? primaryBa.ba_number
                                  : `${linkedBas.length} BA`}
                              </span>
                            </button>
                          );
                        })()}
                      </td>
                      <td className="px-4 py-2 truncate" style={{ maxWidth: colWidths.status }} onClick={(e) => e.stopPropagation()}>
                         {updatingStatusId === item.id ? (
                           <div className="flex items-center gap-2">
                             <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent-color)]" />
                             <span className="text-xs text-[var(--text-secondary)]">Updating...</span>
                           </div>
                         ) : (
                           <StatusDropdown 
                             value={item.status} 
                             onChange={(newVal) => handleStatusChange(item.id, newVal, item.status)} 
                             options={STATUS_OPTIONS}
                           />
                         )}
                      </td>
                      <td className="px-4 py-2 truncate text-[var(--text-secondary)]" style={{ maxWidth: colWidths.subject_email }}>
                        {item.subject_email || '-'}
                      </td>
                      <td className="px-4 py-2 truncate text-[var(--text-secondary)]" style={{ maxWidth: colWidths.subsidiary }}>
                        {item.subsidiary || '-'}
                      </td>
                      <td className="px-4 py-2 truncate text-[var(--text-secondary)]" style={{ maxWidth: colWidths.claim_type }}>
                        {item.claim_type || '-'}
                      </td>
                      <td className="px-4 py-2 truncate text-[var(--text-secondary)]" style={{ maxWidth: colWidths.whp_name }}>
                        {item.whp_name || '-'}
                      </td>
                      <td className="px-4 py-2 truncate text-[var(--text-secondary)]" style={{ maxWidth: colWidths.invoice_date }}>
                        {formatDate(item.invoice_date)}
                      </td>
                      <td className="px-4 py-2 truncate text-[var(--text-secondary)] font-mono text-xs" style={{ maxWidth: colWidths.invoice_no }}>
                        {item.invoice_no || '-'}
                      </td>
                      <td className="px-4 py-2 truncate text-[var(--text-secondary)] font-mono text-xs" style={{ maxWidth: colWidths.claim_value }}>
                        {formatCurrency(item.claim_value)}
                      </td>
                      <td className="px-4 py-2 truncate text-[var(--text-primary)] font-mono font-medium text-xs" style={{ maxWidth: colWidths.due }}>
                        {formatCurrency(item.due)}
                      </td>
                      <td className="px-4 py-2 truncate text-[var(--text-secondary)] font-mono text-xs" style={{ maxWidth: colWidths.success_claim }}>
                        {formatCurrency(item.success_claim || 0)}
                      </td>
                      <td className="px-4 py-2 truncate font-mono text-xs font-bold text-emerald-600 dark:text-emerald-400" style={{ maxWidth: colWidths.percent_success }}>
                        {item.percent_success !== undefined && item.percent_success !== null 
                          ? `${Number(item.percent_success).toFixed(1)}%` 
                          : (item.due && item.due > 0 && item.success_claim ? `${((item.success_claim / item.due) * 100).toFixed(1)}%` : '0%')}
                      </td>
                      <td className="px-4 py-2 truncate text-[var(--text-secondary)] text-xs" style={{ maxWidth: colWidths.remark }} title={item.remark || ''}>
                        {item.remark || '-'}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          </>
        )}
        
        {/* Pagination */}
        {filteredData.length > 0 && viewMode === 'list' && (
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
                  {[20, 50, 100, 200].map(v => (
                    <option className="bg-[var(--bg-body)] text-[var(--text-primary)] font-medium" key={v} value={v}>{v}</option>
                  ))}
                </select>
                <span className="text-xs text-[var(--text-muted)]">per page</span>
              </div>
            </div>
            
            <div className="flex items-center gap-2">
              <button
                onClick={() => setCurrentPage(prev => Math.max(1, prev - 1))}
                disabled={currentPage === 1}
                className="p-1 rounded hover:bg-[var(--bg-primary)] disabled:opacity-30 transition-colors text-[var(--text-secondary)]"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              
              <div className="flex items-center gap-1">
                {getPageNumbers(currentPage, totalPages).map((p, i) => (
                  <button
                    key={`${p}-${i}`}
                    onClick={() => typeof p === 'number' && setCurrentPage(p)}
                    disabled={p === '...'}
                    className={`w-6 h-6 flex items-center justify-center text-[10px] font-bold rounded transition-all ${
                      p === currentPage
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
                onClick={() => setCurrentPage(prev => Math.min(totalPages, prev + 1))}
                disabled={currentPage === totalPages}
                className="p-1 rounded hover:bg-[var(--bg-primary)] disabled:opacity-30 transition-colors text-[var(--text-secondary)]"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Form Modal */}
      {isModalOpen && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50 p-4">
          <div className="bg-[var(--bg-surface)] border border-[var(--border-color)] rounded-xl shadow-2xl w-full max-w-2xl max-h-[90vh] flex flex-col flex-shrink-0">
            <div className="flex items-center justify-between px-6 py-4 border-b border-[var(--border-color)]">
              <h2 className="text-lg font-bold text-[var(--text-primary)]">
                {editingItem ? 'Edit Klaim' : 'New Klaim'} 
                {editingItem && <span className="text-sm font-normal text-[var(--text-muted)] ml-2">{editingItem.display_id}</span>}
              </h2>
              <div className="flex items-center gap-2">
                {editingItem && (
                  <>
                    {!showDeleteConfirm ? (
                       <button 
                        onClick={() => setShowDeleteConfirm(true)}
                        className="p-1.5 text-[var(--text-muted)] hover:text-red-500 hover:bg-red-500/10 rounded transition-colors"
                        title="Delete Klaim"
                      >
                        <Trash2 className="w-5 h-5" />
                      </button>
                    ) : (
                      <div className="flex items-center gap-2 mr-2">
                        <span className="text-sm font-medium text-red-500">Delete klaim?</span>
                        <button 
                          onClick={() => handleDelete(editingItem.id)}
                          disabled={!!isDeleting}
                          className="px-2 py-1 text-xs bg-red-500 text-white rounded hover:bg-red-600 disabled:opacity-50"
                        >
                          Yes
                        </button>
                        <button 
                          onClick={() => setShowDeleteConfirm(false)}
                          disabled={!!isDeleting}
                          className="px-2 py-1 text-xs border border-[var(--border-color)] rounded hover:bg-[var(--bg-secondary)] disabled:opacity-50 text-[var(--text-primary)]"
                        >
                          No
                        </button>
                      </div>
                    )}
                  </>
                )}
                <button onClick={() => !isSaving && !isDeleting && setIsModalOpen(false)} className="text-[var(--text-secondary)] hover:text-red-500 transition-colors bg-[var(--bg-secondary)] hover:bg-red-50 dark:hover:bg-red-900/20 p-2 rounded-full">
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>
            
            <div className="flex-1 overflow-y-auto p-6 flex flex-col gap-5">
              <div className="grid grid-cols-2 gap-4">
                <div className="flex flex-col gap-1.5">
                  <label className="text-sm font-medium text-[var(--text-secondary)]">Claim Type <span className="text-red-500">*</span></label>
                  <input
                    list="claimTypeOptions"
                    value={formData.claim_type}
                    onChange={(e) => setFormData({ ...formData, claim_type: e.target.value })}
                    className="input-field"
                    placeholder="e.g. Mishandling"
                    required
                  />
                  <datalist id="claimTypeOptions">
                    {uniqueClaimTypes.map(opt => <option key={opt} value={opt} />)}
                  </datalist>
                </div>
                <div className="flex flex-col gap-1.5">
                  <label className="text-sm font-medium text-[var(--text-secondary)]">Invoice Date</label>
                  <input
                    type="date"
                    value={formData.invoice_date}
                    onChange={(e) => setFormData({ ...formData, invoice_date: e.target.value })}
                    className="input-field"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div className="flex flex-col gap-1.5">
                  <label className="text-sm font-medium text-[var(--text-secondary)]">Invoice No</label>
                  <input
                    value={formData.invoice_no}
                    onChange={(e) => setFormData({ ...formData, invoice_no: e.target.value })}
                    className="input-field"
                    placeholder="e.g. INV/KNS/XXXX"
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <label className="text-sm font-medium text-[var(--text-secondary)]">Subject Email</label>
                  <input
                    value={formData.subject_email}
                    onChange={(e) => setFormData({ ...formData, subject_email: e.target.value })}
                    className="input-field"
                    placeholder="Title of email thread"
                  />
                </div>
              </div>

              <div className="flex flex-col gap-1.5">
                <label className="text-sm font-medium text-[var(--text-secondary)]">Description</label>
                <textarea
                  value={formData.description}
                  onChange={(e) => setFormData({ ...formData, description: e.target.value })}
                  className="input-field min-h-[80px]"
                  placeholder="Klaim description"
                />
              </div>

              <div className="grid grid-cols-2 gap-4 border-t border-[var(--border-color)] pt-5">
                <div className="flex flex-col gap-1.5">
                  <label className="text-sm font-medium text-[var(--text-secondary)]">WHP Name <span className="text-red-500">*</span></label>
                  <input
                    list="whpNameOptions"
                    value={formData.whp_name}
                    onChange={handleWHPChange}
                    className="input-field"
                    placeholder="Enter WHP name"
                    required
                  />
                  <datalist id="whpNameOptions">
                    {uniqueWHPs.map(opt => <option key={opt} value={opt} />)}
                  </datalist>
                </div>
                <div className="flex flex-col gap-1.5">
                  <label className="text-sm font-medium text-[var(--text-secondary)]">Partner <span className="text-red-500">*</span></label>
                  <input
                    list="partnerOptions"
                    value={formData.partner}
                    onChange={(e) => setFormData({ ...formData, partner: e.target.value })}
                    className="input-field"
                    placeholder="Select or enter partner"
                    required
                  />
                  <datalist id="partnerOptions">
                    {uniquePartners.map(opt => <option key={opt} value={opt} />)}
                  </datalist>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div className="flex flex-col gap-1.5">
                  <label className="text-sm font-medium text-[var(--text-secondary)]">Subsidiary <span className="text-red-500">*</span></label>
                  <input
                    list="subsidiaryOptions"
                    value={formData.subsidiary}
                    onChange={(e) => setFormData({ ...formData, subsidiary: e.target.value })}
                    className="input-field"
                    required
                  />
                  <datalist id="subsidiaryOptions">
                    {uniqueSubsidiaries.map(opt => <option key={opt} value={opt} />)}
                  </datalist>
                </div>
                <div className="flex flex-col gap-1.5">
                  <label className="text-sm font-medium text-[var(--text-secondary)]">Status</label>
                  <StatusDropdown 
                    value={formData.status}
                    onChange={(newVal) => setFormData({ ...formData, status: newVal as any })}
                    options={STATUS_OPTIONS}
                    variant="input"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 border-t border-[var(--border-color)] pt-5">
                <div className="flex flex-col gap-1.5">
                  <label className="text-sm font-medium text-[var(--text-secondary)]">Claim Value</label>
                  <input
                    type="number"
                    value={formData.claim_value || ''}
                    onChange={(e) => handleClaimValueTaxChange('claim_value', e.target.value)}
                    onPaste={(e) => handleNumberPaste(e, 'claim_value')}
                    className="input-field font-mono"
                    placeholder="0"
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <label className="text-sm font-medium text-[var(--text-secondary)]">Tax</label>
                  <input
                    type="number"
                    value={formData.tax || ''}
                    onChange={(e) => handleClaimValueTaxChange('tax', e.target.value)}
                    onPaste={(e) => handleNumberPaste(e, 'tax')}
                    className="input-field font-mono"
                    placeholder="0"
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <label className="text-sm font-medium text-[var(--accent-color)]">Due (Calculated)</label>
                  <input
                    type="text"
                    value={formatCurrency((formData.claim_value || 0) + (formData.tax || 0))}
                    className="input-field bg-[var(--bg-secondary)] font-mono font-bold text-[var(--text-primary)]"
                    disabled
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-3">
                <div className="flex flex-col gap-1.5">
                  <label className="text-sm font-medium text-[var(--text-secondary)]">Success Claim</label>
                  <input
                    type="number"
                    value={formData.success_claim || ''}
                    onChange={(e) => handleClaimValueTaxChange('success_claim', e.target.value)}
                    onPaste={(e) => handleNumberPaste(e, 'success_claim')}
                    className="input-field font-mono"
                    placeholder="0"
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <label className="text-sm font-medium text-emerald-600 dark:text-emerald-400 font-semibold">% Success (Calculated)</label>
                  <input
                    type="text"
                    value={`${((formData.claim_value || 0) + (formData.tax || 0)) > 0 ? (((formData.success_claim || 0) / ((formData.claim_value || 0) + (formData.tax || 0))) * 100).toFixed(2) : '0.00'}%`}
                    className="input-field bg-[var(--bg-secondary)] font-mono font-bold text-emerald-600 dark:text-emerald-400"
                    disabled
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-3">
                <div className="flex flex-col gap-1.5">
                  <label className="text-sm font-medium text-[var(--text-secondary)]">Remark</label>
                  <input
                    value={formData.remark || ''}
                    onChange={(e) => setFormData({ ...formData, remark: e.target.value })}
                    className="input-field"
                    placeholder="Additional remarks"
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <label className="text-sm font-medium text-[var(--text-secondary)]">Note</label>
                  <input
                    value={formData.note || ''}
                    onChange={(e) => setFormData({ ...formData, note: e.target.value })}
                    className="input-field"
                    placeholder="Additional notes"
                  />
                </div>
              </div>

              {editingItem && formData.invoice_date && (
                <>
                  <div className="flex flex-col gap-1.5 pt-2 border-t border-[var(--border-color)] mt-2">
                    <label className="text-sm font-medium text-[var(--text-secondary)]">
                      Link Data (External Folder)
                    </label>
                    <div className="flex gap-2">
                       <input
                         value={formData.link_data}
                         onChange={(e) => setFormData({ ...formData, link_data: e.target.value })}
                         className="input-field flex-1 text-blue-500"
                         placeholder="https://drive.google.com/..."
                       />
                       {formData.link_data && (
                          <a 
                            href={formData.link_data} 
                            target="_blank" 
                            rel="noreferrer"
                            className="btn-secondary px-3 rounded text-sm flex items-center justify-center min-w-[80px]"
                          >
                             Open
                          </a>
                       )}
                    </div>
                  </div>

                  {/* Attachments Section */}
                  <div className="mt-6 border border-[var(--border-color)] rounded-lg p-4 bg-[var(--bg-secondary)] pb-6 flex flex-col gap-4">
                    <div className="flex items-center justify-between">
                      <h3 className="text-sm font-bold text-[var(--text-primary)] flex items-center gap-2">
                        <svg className="w-4 h-4 text-[var(--text-secondary)]" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15.172 7l-6.586 6.586a2 2 0 102.828 2.828l6.414-6.586a4 4 0 00-5.656-5.656l-6.415 6.585a6 6 0 108.486 8.486L20.5 13" />
                        </svg>
                        ATTACHMENTS
                      </h3>
                      <div className="flex items-center gap-2">
                        <input
                          type="file"
                          multiple
                          className="hidden"
                          ref={fileInputRef}
                          onChange={(e) => handleFileUpload(e.target.files)}
                        />
                        <button
                          type="button"
                          disabled={isUploading}
                          onClick={() => fileInputRef.current?.click()}
                          className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-[var(--accent-color)] hover:bg-[var(--accent-color)]/10 rounded transition-colors disabled:opacity-50"
                        >
                          {isUploading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
                          {isUploading ? 'Uploading...' : 'Upload'}
                        </button>
                      </div>
                    </div>

                <div 
                  className={`min-h-[100px] border-2 border-dashed border-[var(--border-color)] rounded-lg p-4 transition-colors ${pendingFiles.length > 0 || (attachments && attachments.length > 0) ? 'grid grid-cols-1 sm:grid-cols-2 gap-3 bg-[var(--bg-surface)]' : 'flex flex-col items-center justify-center bg-[var(--bg-secondary)] hover:bg-[var(--bg-surface)]'}`}
                  onDragOver={(e) => { e.preventDefault(); e.stopPropagation(); }}
                  onDrop={(e) => { e.preventDefault(); e.stopPropagation(); handleFileUpload(e.dataTransfer.files); }}
                >
                  {editingItem && attachments && attachments.length > 0 && (
                    <>
                      {attachments.map((file) => (
                        <div key={file.id} className="flex items-center justify-between p-3 rounded-lg border border-[var(--border-color)] bg-[var(--bg-surface)] hover:border-[var(--accent-color)] transition-colors group/item">
                          <div className="flex items-center gap-3 overflow-hidden">
                            <div className="w-10 h-10 rounded bg-[var(--bg-secondary)] flex items-center justify-center shrink-0">
                              {getFileIcon(file.mime_type || '')}
                            </div>
                            <div className="min-w-0 flex-1">
                              <p className="text-sm font-semibold text-[var(--text-primary)] truncate" title={file.original_name}>
                                {file.original_name || 'Unnamed file'}
                              </p>
                              <p className="text-xs text-[var(--text-muted)] mt-0.5">
                                {file.size ? (file.size / 1024).toFixed(2) : 0} KB
                              </p>
                            </div>
                          </div>
                          
                          <div className="flex items-center gap-1 opacity-0 group-hover/item:opacity-100 transition-opacity shrink-0">
                            {file.url && (
                              <a 
                                href={file.url} 
                                target="_blank" 
                                rel="noreferrer"
                                className="p-1.5 text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-primary)] rounded transition-colors"
                                title="Download"
                              >
                                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" /></svg>
                              </a>
                            )}
                            <button
                              type="button"
                              onClick={() => handleDeleteAttachment(file.id)}
                              disabled={isDeletingAttachment === file.id}
                              className="p-1.5 text-[var(--text-secondary)] hover:text-red-500 hover:bg-red-500/10 rounded transition-colors disabled:opacity-50"
                              title="Delete"
                            >
                               {isDeletingAttachment === file.id ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
                            </button>
                          </div>
                        </div>
                      ))}
                    </>
                  )}
                  
                  {pendingFiles && pendingFiles.length > 0 && (
                    <>
                      {pendingFiles.map((file, idx) => (
                         <div key={`pending-${idx}`} className="flex items-center justify-between p-3 rounded-lg border border-[var(--border-color)] bg-[var(--bg-surface)] opacity-70">
                            <div className="flex items-center gap-3 overflow-hidden">
                              <div className="w-10 h-10 rounded bg-[var(--bg-secondary)] flex items-center justify-center shrink-0">
                                {getFileIcon(file.type || '')}
                              </div>
                              <div className="min-w-0 flex-1">
                                <p className="text-sm font-semibold text-[var(--text-primary)] truncate" title={file.name}>{file.name}</p>
                                <p className="text-xs text-[var(--text-muted)] mt-0.5">Pending upload...</p>
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() => setPendingFiles(prev => prev.filter((_, i) => i !== idx))}
                              className="p-1.5 text-[var(--text-secondary)] hover:text-red-500 hover:bg-red-500/10 rounded shrink-0"
                            >
                              <X className="w-4 h-4" />
                            </button>
                         </div>
                      ))}
                    </>
                  )}

                  {(!attachments || attachments.length === 0) && (!pendingFiles || pendingFiles.length === 0) && (
                    <div className="col-span-full flex flex-col items-center justify-center text-[var(--text-muted)] gap-2">
                       <svg className="w-8 h-8 opacity-50" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                         <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1} d="M9 13h6m-3-3v6m5 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                       </svg>
                       <span className="text-sm font-medium">
                         No attachments yet
                       </span>
                       <span className="text-xs text-center opacity-70">
                         Drag & drop files here or click Upload button
                       </span>
                    </div>
                  )}
                </div>
              </div>
              </>
              )}

              {/* Linked Berita Acara */}
              {editingItem && (
                <div className="mt-8">
                  <div className="flex items-center justify-between gap-2 mb-3">
                    <h3 className="text-sm font-bold text-[var(--text-primary)] flex items-center gap-2 uppercase">
                      <FileText className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                      Berita Acara (BA) Tertaut ({linkedBasForModal.length})
                    </h3>
                    {dataBeritaAcara.length === 0 && (
                      <button
                        type="button"
                        onClick={() => void loadLinkedBasForKlaim(editingItem.id, true)}
                        disabled={isLoadingLinkedBas}
                        className="inline-flex items-center gap-1 text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)] disabled:opacity-50"
                        title="Periksa ulang daftar BA tertaut"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${isLoadingLinkedBas ? 'animate-spin' : ''}`} />
                        Refresh
                      </button>
                    )}
                  </div>

                  {isLoadingLinkedBas ? (
                    <div className="p-3 rounded-lg border border-[var(--border-color)] bg-[var(--bg-body)] text-xs text-[var(--text-muted)] flex items-center gap-2">
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      Memeriksa Berita Acara tertaut...
                    </div>
                  ) : linkedBasForModal.length === 0 ? (
                    <div className="p-3 rounded-lg border border-dashed border-[var(--border-color)] bg-[var(--bg-body)] text-xs text-[var(--text-muted)]">
                      Belum ada Berita Acara yang tertaut dengan klaim ini.
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {linkedBasForModal.map((ba) => {
                        const regSigners = (ba.signers || []).filter((s) => Boolean(s.user_email));
                        const signedCount = regSigners.filter((s) => Boolean(s.signed_at)).length;
                        const statusStyle =
                          ba.status === 'FINAL'
                            ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
                            : ba.status === 'VOID'
                            ? 'bg-red-500/15 text-red-700 dark:text-red-300 border-red-500/30'
                            : ba.status === 'REVISION_REQUESTED'
                            ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30'
                            : 'bg-blue-500/15 text-blue-700 dark:text-blue-300 border-blue-500/30';

                        return (
                          <div
                            key={ba.id}
                            className="flex items-center justify-between gap-3 p-3 rounded-lg border border-[var(--border-color)] bg-[var(--bg-body)] hover:border-[var(--border-focus)] transition-colors"
                          >
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-mono text-xs font-bold text-[var(--text-primary)]">
                                  {ba.ba_number}
                                </span>
                                <span
                                  className={`px-1.5 py-0.5 rounded text-[10px] font-semibold border ${statusStyle}`}
                                >
                                  {ba.status}
                                </span>
                                {regSigners.length > 0 && (
                                  <span className="text-[11px] text-[var(--text-muted)]">
                                    • {signedCount}/{regSigners.length} TTD
                                  </span>
                                )}
                              </div>
                              <p className="text-xs text-[var(--text-secondary)] truncate mt-0.5">
                                {ba.subject_name} — {ba.external_party_name} ({ba.period_label})
                              </p>
                            </div>
                            {onOpenBa && (
                              <button
                                type="button"
                                onClick={() => {
                                  setIsModalOpen(false);
                                  onOpenBa(ba.id);
                                }}
                                className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-[var(--border-color)] bg-[var(--bg-surface)] hover:bg-[var(--bg-secondary)] text-xs font-medium text-[var(--accent-color)] transition-colors"
                              >
                                Buka BA <ExternalLink className="w-3 h-3" />
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* Activity Log */}
              {editingItem && (
                <div className="mt-8">
                  <h3 className="text-sm font-bold text-[var(--text-primary)] mb-4 flex items-center gap-2 uppercase">
                    <svg className="w-4 h-4 text-[var(--text-secondary)]" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                    </svg>
                    Activity Log
                  </h3>
                  <div className="space-y-4">
                    {activities.length === 0 ? (
                      <p className="text-sm text-[var(--text-muted)] pb-4">No activity recorded yet.</p>
                    ) : (
                      activities.map((activity, index) => (
                        <div key={activity.id} className="relative pl-6">
                           {index !== activities.length - 1 && (
                             <div className="absolute left-[7px] top-[24px] bottom-[-20px] w-px bg-[var(--border-color)]"></div>
                           )}
                           <div className="absolute left-0 top-1.5 w-4 h-4 rounded-full bg-[var(--bg-surface)] border-2 border-[var(--border-color)] flex items-center justify-center shadow-sm">
                             <div className="w-1.5 h-1.5 rounded-full bg-[var(--accent-color)]"></div>
                           </div>
                           <div className="text-sm">
                             <span className="font-bold text-[var(--text-primary)]">{activity.user}</span>
                             <span className="text-[var(--text-secondary)] ml-1">{activity.action}</span>
                           </div>
                           {activity.details && (
                             <div className="text-sm text-[var(--text-secondary)] mt-1 whitespace-pre-wrap">{activity.details}</div>
                           )}
                           <div className="text-xs text-[var(--text-muted)] mt-1">
                             {formatDateSafely(activity.created_at, true)}
                           </div>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>

            <div className="flex-none p-6 border-t border-[var(--border-color)] flex items-center justify-between gap-3 bg-[var(--bg-secondary)] rounded-b-xl">
              <div>
                {editingItem && onCreateBa && (
                  <button
                    type="button"
                    onClick={() => {
                      const claimVal = Number(formData.claim_value) || 0;
                      const taxVal = Number(formData.tax) || 0;
                      const dueVal = claimVal + taxVal;
                      const successVal = Number(formData.success_claim) || 0;
                      const pctVal = dueVal > 0 ? Math.round((successVal / dueVal) * 10000) / 100 : (editingItem.percent_success || 0);
                      const target: DataListKlaim = {
                        ...editingItem,
                        ...formData,
                        due: dueVal,
                        percent_success: pctVal
                      };
                      setIsModalOpen(false);
                      onCreateBa(target);
                    }}
                    disabled={isSaving}
                    className="px-3.5 py-2 border border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 rounded hover:bg-emerald-500/20 transition-colors text-sm font-semibold flex items-center gap-1.5 disabled:opacity-50"
                    title="Buat Berita Acara dari data Klaim ini"
                  >
                    <FileText className="w-4 h-4" />
                    Buat BA
                  </button>
                )}
              </div>
              <div className="flex items-center gap-3">
                <button 
                  onClick={() => setIsModalOpen(false)} 
                  className="btn-secondary px-4 py-2"
                  disabled={isSaving}
                >
                  Cancel
                </button>
                <button 
                  onClick={handleSave} 
                  disabled={isSaving || !formData.claim_type || !formData.whp_name || !formData.partner || !formData.subsidiary}
                  className="btn-primary px-6 py-2 rounded flex items-center gap-2 disabled:opacity-50"
                >
                  {isSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
                  {isSaving ? 'Saving...' : 'Save Klaim'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
});

export default DataListKlaimView;
