export interface BackupConfig {
  enabled: boolean;
  intervals?: {
    tasks: number;
    jadwal: number;
    klaim: number;
    links: number;
  };
  intervalMinutes?: number;
}

export interface User {
  id: string;
  name: string;
  email: string;
  role: 'admin' | 'user';
  created_at: string;
}

export interface Comment {
  id: string | number;
  task_id: string | number;
  author: string;
  content: string;
  created_at: string;
  updated_at?: string;
}

export interface Attachment {
  id: string | number;
  task_id: string | number;
  filename: string;
  original_name: string;
  mime_type: string;
  size: number;
  created_at: string;
  url?: string;
}

export interface SubTask {
  id: string;
  title: string;
  completed: boolean;
  due_date?: string;
  assignee?: string;
}

export interface Template {
  id: string | number;
  name: string;
  description: string;
  category: string;
  brand: string;
  priority: 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT';
  subtasks: { title: string }[];
}

export interface ActivityLog {
  id: string | number;
  task_id: string | number;
  user: string;
  action: string;
  details: string;
  created_at: string;
}

export interface Task {
  id: string | number;
  display_id?: string;
  task_number?: number;
  title: string;
  description: string;
  status: 'TODO' | 'IN_PROGRESS' | 'REVIEW' | 'DONE' | 'CLOSED';
  priority: 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT';
  assignee: string;
  request_date: string;
  due_date: string;
  category: string;
  brand: string;
  requestor: string;
  division: string;
  created_at: string;
  authorName?: string;
  subtasks?: SubTask[];
  comment_count?: number;
  attachment_count?: number;
  recurring_pattern?: 'none' | 'daily' | 'weekly' | 'monthly';
  updated_at?: string;
  email_thread_id?: string;
  email_message_id?: string;
  email_subject?: string;
  email_from?: string;
  email_to?: string;
  email_cc?: string;
  email_reply_all_sent_at?: string;
}

export interface DataListJadwal {
  id: string;
  display_id?: string;
  date: string;
  type: string;
  category: string;
  wh_code: string;
  wh_name: string;
  wh_partner: string;
  remark: string;
  subject_email: string;
  status_btb_wh: 'None' | 'Open' | 'In Progress' | 'Done';
  subject_email_btb_brand: string;
  status_btb_brand: 'None' | 'Open' | 'In Progress' | 'Done';
  notified_h1?: boolean;
  created_at?: any;
  updated_at?: any;
}

export interface DataListLink {
  id: string;
  display_id?: number | string; // Optionally we can use a sequence or just use document ID
  category: string;
  link_name: string;
  link_url: string;
  description: string;
  note: string;
  clickCount?: number;
  created_at?: string;
  updated_at?: string;
}

export interface DataListKlaim {
  id: string;
  display_id?: string;
  claim_type: string;
  invoice_date: string;
  invoice_no: string;
  description: string;
  subject_email: string;
  link_data: string;
  whp_name: string;
  partner: string;
  claim_value: number;
  tax: number;
  due: number;
  subsidiary: string;
  status: 'Open' | 'In Progress' | 'Waiting Approval' | 'Pending Finance' | 'Done';
  remark: string;
  success_claim?: number;
  percent_success?: number;
  note?: string;
  created_at?: any;
  updated_at?: any;
}

export type TaskStatus = Task['status'];
export type TaskPriority = Task['priority'];

export type LinkType = 'blocks' | 'is_blocked_by' | 'relates_to' | 'duplicates' | 'is_duplicated_by';

export interface TaskLink {
  id: string | number;
  source_task_id: string | number;
  target_task_id: string | number;
  link_type: LinkType;
  created_at: string;
  target_task_title?: string;
  target_task_status?: TaskStatus;
  target_task_display_id?: string;
}

export interface EmbedDashboard {
  id: string;
  title: string;
  url: string;
  type: 'looker' | 'google_sites' | 'other';
  created_at?: any;
  updated_at?: any;
}

export interface BeritaAcaraPartyGroup {
  id: string;
  label: string;
  membersText: string;
}

export interface BeritaAcaraSigner {
  id: string;
  role_label: string;
  party_side: 'SIRCLO' | 'EXTERNAL';
  name: string;
  title: string;
  user_email?: string;
  user_name?: string;
  signature_image?: string;
  signed_at?: string;
  signed_at_display?: string;
  signed_by_uid?: string;
  signed_by_email?: string;
  is_certified?: boolean;
  signature_scale?: number;
  signature_offset_x?: number;
  signature_offset_y?: number;
}

export interface UserSignature {
  uid: string;
  email: string;
  user_name: string;
  signature_image: string;
  updated_at?: any;
}

export interface BeritaAcaraTableBlock {
  id: string;
  title?: string;
  headers: string[];
  rows: string[][];
  highlight_total_row?: boolean;
}

export interface BeritaAcaraImageItem {
  id: string;
  name: string;
  data_url: string;
  caption?: string;
}

export interface BeritaAcaraDropdownOption {
  name: string;
  code: string;
}

export type BeritaAcaraStatus = 'DRAFT' | 'FINAL' | 'REVISION_REQUESTED' | 'VOID';

export type BeritaAcaraLinkedSourceType = 'task' | 'jadwal' | 'klaim';

export interface BeritaAcaraPreset {
  id: string;
  name: string;
  subject_name: string;
  subject_code?: string;
  external_party_type?: string;
  external_party_name: string;
  external_party_code?: string;
  sirclo_parties: BeritaAcaraPartyGroup[];
  external_parties: BeritaAcaraPartyGroup[];
  signers: BeritaAcaraSigner[];
  signature_columns?: 1 | 2 | 3 | 4;
  signature_align?: 'left' | 'center' | 'right';
  signature_scale?: number;
  signature_top_spacing?: number;
  intro_purpose_text?: string;
  closing_text?: string;
  created_by?: string;
  updated_at?: string;
}

export interface BeritaAcaraPrefillData {
  key: string;
  process_name?: string;
  subject_name?: string;
  subject_code?: string;
  external_party_type?: string;
  external_party_name?: string;
  external_party_code?: string;
  ba_date?: string;
  reconciliation_start_date?: string;
  reconciliation_end_date?: string;
  intro_purpose_text?: string;
  email_subject?: string;
  summary_tables?: BeritaAcaraTableBlock[];
  linked_source_type?: BeritaAcaraLinkedSourceType;
  linked_source_id?: string;
  linked_source_display_id?: string;
  linked_source_label?: string;
  linked_klaim_id?: string;
  linked_klaim_display_id?: string;
}

export interface BeritaAcara {
  id: string;
  ba_number: string;
  sequence_number: number;
  process_name: string;
  subject_name: string;
  subject_code: string;
  external_party_type: string;
  external_party_name: string;
  external_party_code: string;
  period_month: number;
  period_year: number;
  period_label: string;
  ba_date: string;
  location: string;
  reconciliation_start_date: string;
  reconciliation_end_date: string;
  intro_purpose_text?: string;
  closing_text?: string;
  sirclo_parties: BeritaAcaraPartyGroup[];
  external_parties: BeritaAcaraPartyGroup[];
  signers: BeritaAcaraSigner[];
  signature_columns?: 1 | 2 | 3 | 4;
  signature_align?: 'left' | 'center' | 'right';
  signature_scale?: number;
  signature_top_spacing?: number;
  summary_mode: 'table' | 'image' | 'both';
  summary_tables: BeritaAcaraTableBlock[];
  summary_images: BeritaAcaraImageItem[];
  attachment_mode: 'table' | 'image' | 'both';
  attachment_tables: BeritaAcaraTableBlock[];
  attachment_images: BeritaAcaraImageItem[];
  has_external_media?: boolean;
  email_subject: string;
  status: BeritaAcaraStatus;
  revision_note?: string;
  revision_requested_by?: string;
  revision_requested_by_email?: string;
  revision_requested_at?: string;
  void_reason?: string;
  voided_at?: string;
  voided_by?: string;
  linked_source_type?: BeritaAcaraLinkedSourceType;
  linked_source_id?: string;
  linked_source_display_id?: string;
  linked_source_label?: string;
  linked_klaim_id?: string;
  linked_klaim_display_id?: string;
  authorId: string;
  created_by: string;
  created_at?: any;
  updated_at?: any;
}
