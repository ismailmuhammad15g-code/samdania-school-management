import React, { useState, useEffect, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Student, FeePayment, MONTHS, StudentAttendanceRecord } from '../types';
import { toDataURL as qrToDataURL } from 'qrcode';
import { generateFeeReceiptPDF } from './PDFGenerator';
import PasswordConfirmModal from './PasswordConfirmModal';
import { parseNumberWithBengaliSupport, normalizeForComparison, isClassMatch, formatBangladeshMobile } from '../lib/digitUtils';
import { useLiveStudentSearch } from '../lib/useLiveStudentSearch';
import { uploadStudentPhoto } from '../lib/imgbb';
import { BENGALI_MONTHS, sendSchoolSms } from '../lib/sms';
import { getAuthClient } from '../lib/auth';
import logo2 from '../assets/images/logo2.png';
const idCardFrontTemplate = '/front-bg.jpg';
const idCardBackTemplate = '/back-bg.jpg';
import { 
  Users, 
  Search, 
  Filter, 
  Plus, 
  CreditCard, 
  History, 
  Briefcase, 
  FileText, 
  Printer, 
  CheckCircle, 
  DollarSign, 
  Trash2,
  Edit2,
  Lock,
  UserCheck,
  CalendarCheck,
  Loader2,
  RefreshCw,
  Clock,
  XCircle,
  LogOut,
  QrCode,
  ChevronDown,
  ChevronUp
} from 'lucide-react';

const feeNum = (v: unknown): number => {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  const n = parseNumberWithBengaliSupport(v);
  return Number.isFinite(n) ? n : 0;
};

const formatBanglaDeadlineDate = (dateStr: string): string => {
  if (!dateStr) return '';
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!match) return dateStr;

  const [, year, month, day] = match;
  const monthNames = [
    'জানুয়ারি', 'ফেব্রুয়ারি', 'মার্চ', 'এপ্রিল', 'মে', 'জুন',
    'জুলাই', 'আগস্ট', 'সেপ্টেম্বর', 'অক্টোবর', 'নভেম্বর', 'ডিসেম্বর',
  ];
  const monthIndex = Number(month) - 1;
  const toBanglaDigits = (value: string) => value.replace(/\d/g, (digit) => '০১২৩৪৫৬৭৮৯'[Number(digit)]);

  return `${toBanglaDigits(String(Number(day)))} ${monthNames[monthIndex] || ''} ${toBanglaDigits(year)}`;
};

const getNextMonth = (month: string): string => {
  const index = MONTHS.indexOf(month);
  return MONTHS[index < 0 ? 0 : (index + 1) % MONTHS.length];
};

interface PendingSms {
  recipient: string;
  text: string;
  successMessage: string;
  failureMessage: string;
}

const formatFeeSmsClass = (className: string): string => ({
  'প্রথম': '১ম',
  'দ্বিতীয়': '২য়',
  'দ্বিতীয়': '২য়',
  'তৃতীয়': '৩য়',
  'তৃতীয়': '৩য়',
  'চতুর্থ': '৪র্থ',
  'পঞ্চম': '৫ম',
}[className.trim()] || className.trim());

interface FeesModuleProps {
  students: Student[];
  payments: FeePayment[];
  academicClasses: string[];
  admins: string[];
  onAddStudent: (student: Omit<Student, 'id'>) => void;
  onEditStudent: (student: Student) => void;
  onEditStudentRolls: (rolls: { id: string; roll: string }[]) => void;
  onDeleteStudent: (id: string) => void;
  onCollectPayment: (payment: Omit<FeePayment, 'id' | 'receiptNo' | 'invoiceNo' | 'recordedBy'>) => void;
  isCollectOpen: boolean;
  setIsCollectOpen: (open: boolean) => void;
  pendingCollectStudentId?: string | null;
  onClearPendingCollect?: () => void;
  pendingEditStudentId?: string | null;
  onClearPendingEdit?: () => void;
  studentAttendanceRecords: StudentAttendanceRecord[];
  onDeletePayment?: (id: string) => void;
  onEditPayment?: (payment: FeePayment) => void;
  readOnly?: boolean;
}

export default function FeesModule({
  students,
  payments,
  academicClasses,
  admins,
  onAddStudent,
  onEditStudent,
  onEditStudentRolls,
  onDeleteStudent,
  onCollectPayment,
  isCollectOpen,
  setIsCollectOpen,
  pendingCollectStudentId,
  onClearPendingCollect,
  pendingEditStudentId,
  onClearPendingEdit,
  studentAttendanceRecords,
  onDeletePayment,
  onEditPayment,
  readOnly,
}: FeesModuleProps) {
  
  // Tab states inside Fees module
  const [activeSubTab, setActiveSubTab] = useState<'directory' | 'collect' | 'classes' | 'history' | 'attendance' | 'other'>('directory');
  // Monthly attendance invoice selector
  const [attendanceMonth, setAttendanceMonth] = useState<number>(new Date().getMonth());
  const [attendanceYear, setAttendanceYear] = useState<number>(new Date().getFullYear());
  const [attendancePrintMenuOpen, setAttendancePrintMenuOpen] = useState(false);
  const [attendancePrintMode, setAttendancePrintMode] = useState<'absent' | 'present' | 'all'>('all');
  const [smsFeedback, setSmsFeedback] = useState('');
  const [sendingAbsenceSmsId, setSendingAbsenceSmsId] = useState('');
  const [failedSms, setFailedSms] = useState<PendingSms | null>(null);
  const [smsSending, setSmsSending] = useState(false);
  const [absentListOpen, setAbsentListOpen] = useState(false);
  const [absentSendingId, setAbsentSendingId] = useState('');
  const [absentSmsResult, setAbsentSmsResult] = useState('');
  type QrAttendanceRecord = {
    student_id: string;
    student_name: string;
    class_name: string;
    attendance_date: string;
    status: 'Present' | 'Absent' | 'Not Checked Out';
    check_in_time: string | null;
    check_out_time: string | null;
  };
  const [qrAttendanceRecords, setQrAttendanceRecords] = useState<QrAttendanceRecord[]>([]);
  const [qrAttendanceLoading, setQrAttendanceLoading] = useState(false);
  const [qrAttendanceError, setQrAttendanceError] = useState('');

  useEffect(() => {
    let cancelled = false;
    const loadQrAttendance = async () => {
      setQrAttendanceLoading(true);
      setQrAttendanceError('');
      try {
        const { data } = await getAuthClient().auth.getSession();
        const token = data.session?.access_token;
        if (!token) {
          throw new Error('Admin session is required to load QR attendance.');
        }
        const response = await fetch('/api/attendance?operation=records', {
          headers: { Authorization: `Bearer ${token}` },
          cache: 'no-store',
        });
        const result = await response.json() as { records?: QrAttendanceRecord[]; message?: string };
        if (!response.ok) throw new Error(result.message || 'QR attendance could not be loaded.');
        if (!cancelled) setQrAttendanceRecords(Array.isArray(result.records) ? result.records : []);
      } catch (error) {
        if (!cancelled) setQrAttendanceError(error instanceof Error ? error.message : 'QR attendance could not be loaded.');
      } finally {
        if (!cancelled) setQrAttendanceLoading(false);
      }
    };
    void loadQrAttendance();
    const interval = window.setInterval(loadQrAttendance, 15_000);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, []);

  const attendanceToday = (() => {
    const now = new Date();
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Dhaka',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(now);
    const value = (type: 'year' | 'month' | 'day') => parts.find((part) => part.type === type)?.value || '';
    return `${value('year')}-${value('month')}-${value('day')}`;
  })();
  const presentStudentIds = new Set(
    qrAttendanceRecords
      .filter((record) => record.attendance_date === attendanceToday && record.status !== 'Absent')
      .map((record) => record.student_id)
  );
  const absentStudentsToday = students
    .filter((student) => student.enrollmentStatus !== 'left' && student.enrollmentStatus !== 'transferred')
    .filter((student) => !presentStudentIds.has(student.id))
    .sort((a, b) => String(a.roll ?? '').localeCompare(String(b.roll ?? ''), undefined, { numeric: true, sensitivity: 'base' }));

  const sendAbsentSmsToStudent = async (student: Student) => {
    setAbsentSmsResult('');
    setAbsentSendingId(student.id);
    try {
      const recipient = formatBangladeshMobile(student.contact);
      if (!recipient) throw new Error(`${student.name} এর guardian phone number নেই।`);
      const message = `আসসালামু আলাইকুম, আপনার সন্তান ${student.name} আজ ${attendanceToday}-এ মাদ্রাসায় উপস্থিত হয়নি।\nসামদানিয়া তালিমূল ইসলাম মাদ্রাসা`;
      const sms = await sendSchoolSms([recipient], message);
      setAbsentSmsResult(`${student.name}: SMS sent (request ${sms.requestId}).`);
    } catch (error) {
      setAbsentSmsResult(`${student.name}: ${error instanceof Error ? error.message : 'SMS পাঠানো যায়নি।'}`);
    } finally {
      setAbsentSendingId('');
    }
  };
  const sortedStudentAttendance = [...studentAttendanceRecords].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const attendanceByClass = useMemo(() => {
    const groups = new Map<string, StudentAttendanceRecord[]>();
    for (const rec of sortedStudentAttendance) {
      const list = groups.get(rec.className);
      if (list) list.push(rec);
      else groups.set(rec.className, [rec]);
    }
    const out: { className: string; records: StudentAttendanceRecord[] }[] = [];
    for (const [className, records] of groups) {
      records.sort((a, b) => b.date.localeCompare(a.date));
      out.push({ className, records });
    }
    out.sort((a, b) => a.className.localeCompare(b.className));
    return out;
  }, [sortedStudentAttendance]);

  const attendanceMonthPrefix = `${attendanceYear}-${String(attendanceMonth + 1).padStart(2, '0')}`;
  const attendanceMonthRecords = useMemo(
    () => studentAttendanceRecords.filter((r) => r.date.startsWith(attendanceMonthPrefix)),
    [studentAttendanceRecords, attendanceMonthPrefix]
  );
  const attendancePrintRows = useMemo(() => {
    const allowedClass = (value: string) => /^(shishu|শিশু|play|nursery|class\s*[1-5]|ক্লাস\s*[১-৫])$/i.test(value.trim());
    const latestStatus = new Map<string, boolean>();
    [...attendanceMonthRecords]
      .sort((a, b) => b.date.localeCompare(a.date))
      .forEach((record) => record.statuses.forEach((status) => {
        if (!latestStatus.has(status.studentId)) latestStatus.set(status.studentId, status.present);
      }));
    return students
      .filter((student) => allowedClass(student.class))
      .map((student) => ({ ...student, present: latestStatus.get(student.id) === true }))
      .filter((student) => attendancePrintMode === 'all' || (attendancePrintMode === 'present' ? student.present : !student.present));
  }, [students, attendanceMonthRecords, attendancePrintMode]);

  const printAttendance = (mode: 'absent' | 'present' | 'all') => {
    setAttendancePrintMode(mode);
    setAttendancePrintMenuOpen(false);
    document.body.classList.add('printing-attendance');
    window.addEventListener('afterprint', () => document.body.classList.remove('printing-attendance'), { once: true });
    window.setTimeout(() => window.print(), 0);
  };
  
  // Live search — fetches fresh from Supabase on every query (no stale cache UI)
  const {
    query: searchTerm,
    setQuery: setSearchTerm,
    classFilter,
    setClassFilter,
    results: filteredStudents,
    loading: searchLoading,
    renderKey: searchRenderKey,
    totalCount: searchTotalCount,
    refresh: refreshSearch,
  } = useLiveStudentSearch({
    storageKey: 'samdani_students',
    fallbackStudents: students,
  });
  const [rollEditStudents, setRollEditStudents] = useState<Student[] | null>(null);
  const [rollDrafts, setRollDrafts] = useState<Record<string, string>>({});
  const [rollUpdateMessage, setRollUpdateMessage] = useState('');
  const directoryStudents = rollEditStudents ?? filteredStudents;

  const toggleRollEditing = (enabled: boolean) => {
    setRollUpdateMessage('');
    if (enabled) {
      setRollEditStudents(filteredStudents);
      setRollDrafts(filteredStudents.reduce<Record<string, string>>((drafts, student) => {
        drafts[student.id] = student.roll;
        return drafts;
      }, {}));
    } else {
      setRollEditStudents(null);
      setRollDrafts({});
    }
  };

  const handleUpdateRolls = () => {
    if (!rollEditStudents) return;
    const originalRollById = new Map(rollEditStudents.map((student) => [student.id, student.roll]));
    const editedRolls = rollEditStudents
      .map((student) => ({ id: student.id, roll: (rollDrafts[student.id] ?? '').trim() }))
      .filter(({ id, roll }) => roll !== originalRollById.get(id));

    if (editedRolls.some(({ roll }) => !roll)) {
      setRollUpdateMessage('রোল খালি রাখা যাবে না।');
      return;
    }
    if (editedRolls.length === 0) {
      setRollUpdateMessage('কোনো রোল পরিবর্তন করা হয়নি।');
      return;
    }

    const proposedRollById = new Map(editedRolls.map(({ id, roll }) => [id, roll]));
    const rosterById = new Map(students.map((student) => [student.id, student]));
    rollEditStudents.forEach((student) => rosterById.set(student.id, student));
    const roster = [...rosterById.values()];
    const duplicate = editedRolls.find(({ id, roll }) => {
      const student = rosterById.get(id);
      if (!student) return false;
      const normalizedRoll = normalizeForComparison(roll);
      return roster.some((other) =>
        other.id !== id &&
        isClassMatch(other.class, student.class) &&
        normalizeForComparison(proposedRollById.get(other.id) ?? other.roll) === normalizedRoll
      );
    });
    if (duplicate) {
      const student = rosterById.get(duplicate.id);
      setRollUpdateMessage(`রোল "${duplicate.roll}" ${student?.class || ''} শ্রেণিতে আগে থেকেই আছে।`);
      return;
    }

    setGuardAction({
      label: `Update rolls for ${editedRolls.length} students`,
      onConfirm: () => {
        onEditStudentRolls(editedRolls);
        setRollEditStudents(null);
        setRollDrafts({});
        setRollUpdateMessage(`${editedRolls.length} জন শিক্ষার্থীর রোল আপডেট হয়েছে।`);
      },
    });
  };

    const [isModalOpen, setIsModalOpen] = useState(false);
  const [deadlineDate, setDeadlineDate] = useState('');
  const [selectedClasses, setSelectedClasses] = useState<string[]>([]);
  const [isGenerating, setIsGenerating] = useState(false);
  const [generatedSlips, setGeneratedSlips] = useState<Student[]>([]);
  const [selectedSlipIds, setSelectedSlipIds] = useState<Set<string>>(new Set());
  const [editedSlipAmounts, setEditedSlipAmounts] = useState<Record<string, number>>({});
  const [editingSlipId, setEditingSlipId] = useState<string | null>(null);
  const [slipAmountDraft, setSlipAmountDraft] = useState('');
  const [showPreview, setShowPreview] = useState(false);
  const [isPrinting, setIsPrinting] = useState(false);
  const [generationMessage, setGenerationMessage] = useState('');

  // Calculate total due for a student with waiver and advance paid logic
  const calculateTotalDue = (student: Student): number => {
    const totalPayable = student.previousDue + student.currentMonthFee + student.examFee + 
                         student.transport + student.electricity + student.water;
    const totalDue = totalPayable - student.waiver - student.advancePaid;
    return Math.max(0, totalDue);
  };

  const printableSlips = generatedSlips.filter((student) => selectedSlipIds.has(student.id));
  const getSlipTotalDue = (student: Student): number =>
    editedSlipAmounts[student.id] ?? calculateTotalDue(student);

  // Fetch students with dues > 0 based on selected classes
  const fetchStudentsWithDues = async () => {
    setIsGenerating(true);
    setGenerationMessage('');

    try {
      await new Promise(resolve => setTimeout(resolve, 1500));
      const filteredStudents = students.filter(student => {
        const matchesClass = selectedClasses.includes('All Classes') || selectedClasses.includes(student.class);
        return matchesClass && calculateTotalDue(student) > 0;
      });

      setGeneratedSlips(filteredStudents);
      setSelectedSlipIds(new Set(filteredStudents.map((student) => student.id)));
      setEditedSlipAmounts({});
      setEditingSlipId(null);
      setShowPreview(true);
      setIsModalOpen(false);
      setGenerationMessage('Slips generated successfully!');
    } catch (error) {
      console.error('Could not generate due slips:', error);
      setGenerationMessage('Could not generate slips. Please try again.');
    } finally {
      setIsGenerating(false);
    }
  };

  // Close modal and reset
  const closeModal = () => {
    setIsModalOpen(false);
    setDeadlineDate('');
    setSelectedClasses([]);
  };

  // Payment Form State (Exact breakdown required!)
  const [guardAction, setGuardAction] = useState<{ label: string; onConfirm: () => void } | null>(null);
  const [showReceiptEditControls, setShowReceiptEditControls] = useState(false);
  const receiptEditClickCountRef = useRef(0);
  const receiptEditClickTimerRef = useRef<number | null>(null);
  const receiptEditLastClickRef = useRef(0);
  const [editingPaymentId, setEditingPaymentId] = useState<string | null>(null);
  const [isStudentFormOpen, setIsStudentFormOpen] = useState(false);
  const [editingStudent, setEditingStudent] = useState<Student | null>(null);
  const [editingStudentId, setEditingStudentId] = useState<string | null>(null);
  const [selectedStudent, setSelectedStudent] = useState<Student | null>(null);
  const [idCardStudent, setIdCardStudent] = useState<Student | null>(null);
  const [idCardPickerOpen, setIdCardPickerOpen] = useState(false);
  const [idCardPickerSearch, setIdCardPickerSearch] = useState('');
  const [idCardBatchPrinting, setIdCardBatchPrinting] = useState(false);
  const [idCardQr, setIdCardQr] = useState('');
  const [idCardQrError, setIdCardQrError] = useState('');
  const [receivedByOpen, setReceivedByOpen] = useState(false);
  const [studentPhotoUrl, setStudentPhotoUrl] = useState('');
  const [studentPhotoLink, setStudentPhotoLink] = useState('');

  useEffect(() => {
    let active = true;
    if (!idCardStudent) {
      setIdCardQr('');
      setIdCardQrError('');
      return;
    }
    setIdCardQrError('');
    qrToDataURL(idCardStudent.id, {
      width: 640,
      margin: 2,
      scale: 8,
      color: { dark: '#17251a', light: '#ffffff' },
      errorCorrectionLevel: 'H',
    }).then((url) => {
      if (active) setIdCardQr(url);
    }).catch((error) => {
      console.error('Could not generate the student ID QR code.', error);
      if (active) {
        setIdCardQr('');
        setIdCardQrError('QR generation failed. Close this card and try again.');
      }
    });
    return () => { active = false; };
  }, [idCardStudent]);

  const printStudentIdCard = () => {
    if (!idCardStudent || !idCardQr) return;
    const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (char) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[char] || char));
    const student = idCardStudent;
    const photo = student.photoUrl || student.photo_url || '';
    const printWindow = window.open('', '_blank', 'width=600,height=720');
    if (!printWindow) {
      alert('Allow pop-ups to print this student ID card.');
      return;
    }
    printWindow.document.write(`<!doctype html><html><head><title>Student ID Card</title><style>
      @font-face{font-family:'SolaimanLipi';src:url('/fonts/SolaimanLipi.ttf') format('truetype');font-style:normal;font-weight:normal;font-display:block}
      @font-face{font-family:'SolaimanLipi';src:url('/fonts/SolaimanLipi.ttf') format('truetype');font-style:normal;font-weight:bold;font-display:block}
      *{box-sizing:border-box}body{font-family:'SolaimanLipi','Kalpurush',sans-serif;margin:0;padding:8mm;color:#17251a}
      .card,.name-box,.info-box,.photo-circle,.back-qr{font-family:'SolaimanLipi','Kalpurush',sans-serif}
      .sheet{display:flex;flex-wrap:wrap;gap:8mm;align-items:flex-start;justify-content:center}
      .card{position:relative;width:54mm;height:86mm;overflow:hidden;background:#fff}
      .template{position:absolute;inset:0;width:100%;height:100%;background-size:100% 100%;object-fit:fill}
      .photo-circle{position:absolute;z-index:2;left:50%;top:20.5%;width:44.5%;aspect-ratio:1;transform:translateX(-50%);border-radius:50%;overflow:hidden;background:#fff;clip-path:circle(50%)}
      .photo-circle img{width:100%;height:100%;object-fit:cover;object-position:top center}
      .name-box{position:absolute;z-index:10;left:5%;top:56%;width:90%;height:auto;margin:0;display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;text-align:center;padding:0;font-size:15px;line-height:1.15;font-weight:900;color:#17251a}
      .info-box{position:absolute;z-index:2;left:10%;top:63%;width:80%;font-size:12.5px;line-height:1.55;font-weight:600;color:#17251a;text-align:left}
      .info-row{display:block}
      .back-qr{position:absolute;z-index:10;left:50%;top:64.5%;width:31%;aspect-ratio:1;transform:translateX(-50%);margin:0;display:block;background:#fff;padding:1.5mm;overflow:hidden}
      .back-qr img{width:100%;height:100%;object-fit:contain;image-rendering:pixelated}
      @media print{@page{size:A4 portrait;margin:10mm}html,body{-webkit-print-color-adjust:exact!important;print-color-adjust:exact!important}body{padding:0}.sheet{gap:4mm}.card{width:54mm;height:86mm;break-inside:avoid;page-break-inside:avoid}}
    </style></head><body><main class="sheet">
      <article class="card">
        <img class="template" src="${escapeHtml(idCardFrontTemplate)}" alt="">
        <div class="photo-circle">${photo ? `<img src="${escapeHtml(photo)}" alt="">` : ''}</div>
        <div class="name-box">নাম: ${escapeHtml(student.name)}</div>
        <div class="info-box">
          <span class="info-row">শিক্ষার্থী আইডি: ${escapeHtml(student.id)}</span>
          <span class="info-row">শ্রেণি: ${escapeHtml(student.class)}</span>
          <span class="info-row">রোল: ${escapeHtml(String(student.roll))}</span>
          <span class="info-row">পিতা: ${escapeHtml(student.fatherName || '—')}</span>
          <span class="info-row">মাতা: ${escapeHtml(student.motherName || '—')}</span>
          <span class="info-row">মোবাইল: ${escapeHtml(student.contact || '—')}</span>
        </div>
      </article>
      <article class="card">
        <img class="template" src="${escapeHtml(idCardBackTemplate)}" alt="">
        <div class="back-qr"><img src="${idCardQr}" alt="Student QR code"></div>
      </article>
      </main>
      <script>window.onload=()=>window.print();</script></body></html>`);
    printWindow.document.close();
  };

  const printStudentIdCardsA4 = async () => {
    if (!students.length || idCardBatchPrinting) return;
    const printWindow = window.open('', '_blank', 'width=900,height=700');
    if (!printWindow) {
      alert('Allow pop-ups to print student ID cards.');
      return;
    }
    setIdCardBatchPrinting(true);
    try {
      const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (char) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
      }[char] || char));
      const cards = await Promise.all(students.map(async (student) => ({
        student,
        qr: await qrToDataURL(student.id, {
          width: 320,
          margin: 2,
          scale: 8,
          color: { dark: '#17251a', light: '#ffffff' },
          errorCorrectionLevel: 'H',
        }),
      })));
      const pages: typeof cards[] = [];
      for (let index = 0; index < cards.length; index += 9) pages.push(cards.slice(index, index + 9));
      const renderCard = (card: typeof cards[number] | null, side: 'front' | 'back') => {
        if (!card) return '<div class="blank"></div>';
        const { student, qr } = card;
        if (side === 'back') {
          return `<article class="card back">
            <img class="template" src="${escapeHtml(idCardBackTemplate)}" alt="">
            <div class="back-qr"><img src="${qr}" alt="Student QR"></div>
          </article>`;
        }
        const photo = student.photoUrl || student.photo_url || '';
        return `<article class="card front">
          <img class="template" src="${escapeHtml(idCardFrontTemplate)}" alt="">
          <div class="photo-circle">${photo ? `<img src="${escapeHtml(photo)}" alt="">` : ''}</div>
          <div class="name-box">নাম: ${escapeHtml(student.name)}</div>
          <div class="info-box">
            <span class="info-row">শিক্ষার্থী আইডি: ${escapeHtml(student.id)}</span>
            <span class="info-row">শ্রেণি: ${escapeHtml(student.class)}</span>
            <span class="info-row">রোল: ${escapeHtml(String(student.roll))}</span>
            <span class="info-row">পিতা: ${escapeHtml(student.fatherName || '—')}</span>
            <span class="info-row">মাতা: ${escapeHtml(student.motherName || '—')}</span>
            <span class="info-row">মোবাইল: ${escapeHtml(student.contact || '—')}</span>
          </div>
        </article>`;
      };
      const renderPage = (page: typeof cards[number][], side: 'front' | 'back') => {
        const padded = [...page, ...Array.from({ length: 9 - page.length }, () => null)];
        const ordered = side === 'back'
          ? padded.flatMap((_, index) => index % 3 === 0
              ? [padded[index + 2], padded[index + 1], padded[index]]
              : [])
          : padded;
        return `<section class="sheet ${side}">${ordered.map((card) => renderCard(card, side)).join('')}</section>`;
      };

      printWindow.document.write(`<!doctype html><html><head><title>Student ID Cards - A4</title><style>
        @font-face{font-family:'SolaimanLipi';src:url('/fonts/SolaimanLipi.ttf') format('truetype');font-style:normal;font-weight:normal;font-display:block}
        @font-face{font-family:'SolaimanLipi';src:url('/fonts/SolaimanLipi.ttf') format('truetype');font-style:normal;font-weight:bold;font-display:block}
        *{box-sizing:border-box}
        @page{size:A4 portrait;margin:10mm}
        html,body{margin:0;padding:0;font-family:'SolaimanLipi','Kalpurush',sans-serif;color:#17251a;-webkit-print-color-adjust:exact!important;print-color-adjust:exact!important}
        .sheet{width:190mm;min-height:277mm;padding:0;display:grid;grid-template-columns:repeat(3,54mm);grid-template-rows:repeat(3,86mm);column-gap:14mm;row-gap:4mm;align-content:start;justify-content:start;page-break-after:always;break-after:page}
        .card,.blank{position:relative;width:54mm;height:86mm;overflow:hidden;background:#fff;break-inside:avoid;page-break-inside:avoid}
        .card{outline:.25mm dashed #9b9b9b;outline-offset:-.25mm}
        .template{position:absolute;inset:0;width:100%;height:100%;background-size:100% 100%;object-fit:fill}
        .photo-circle{position:absolute;z-index:2;left:50%;top:20.5%;width:44.5%;aspect-ratio:1;transform:translateX(-50%);border-radius:50%;overflow:hidden;background:#fff;clip-path:circle(50%)}
        .photo-circle img{width:100%;height:100%;object-fit:cover;object-position:top center}
        .name-box{position:absolute;z-index:10;left:5%;top:56%;width:90%;height:auto;margin:0;display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;text-align:center;padding:0;font-size:15px;line-height:1.15;font-weight:900;color:#17251a}
        .info-box{position:absolute;z-index:2;left:10%;top:63%;width:80%;font-size:12.5px;line-height:1.55;font-weight:600;color:#17251a;text-align:left}
        .info-row{display:block}
        .back-qr{position:absolute;z-index:10;left:50%;top:64.5%;width:31%;aspect-ratio:1;transform:translateX(-50%);margin:0;display:block;background:#fff;padding:1.2mm;overflow:hidden}
        .back-qr img{width:100%;height:100%;object-fit:contain;image-rendering:pixelated}
        @media print{@page{size:A4 portrait;margin:10mm}html,body{-webkit-print-color-adjust:exact!important;print-color-adjust:exact!important}.sheet:last-child{page-break-after:auto;break-after:auto}.card{width:54mm;height:86mm}.no-print,button,nav,header{display:none!important}}
      </style></head><body>${pages.map((page) => `${renderPage(page, 'front')}${renderPage(page, 'back')}`).join('')}
      <script>window.onload=()=>window.print();</script></body></html>`);
      printWindow.document.close();
    } catch (error) {
      printWindow.close();
      console.error('Could not generate A4 student ID cards.', error);
      alert('Student ID cards could not be generated. Please try again.');
    } finally {
      setIdCardBatchPrinting(false);
    }
  };
  const [photoUploading, setPhotoUploading] = useState(false);
  const [studentFormData, setStudentFormData] = useState({
    name: '',
    roll: '',
    class: academicClasses[0] || '',
    contact: '',
    fatherName: '',
    motherName: '',
    extraInfo: '',
    previousDue: '',
    currentMonthFee: '0',
    examFee: '0',
    examName: '',
    transport: '0',
    electricity: '0',
    water: '0',
    waiver: '0',
    advancePaid: '0',
  });
  const [paymentFormData, setPaymentFormData] = useState({
    date: new Date().toISOString().split('T')[0],
    month: MONTHS[new Date().getMonth()],
    previousDue: '',
    currentMonthFee: '0',
    examFee: '0',
    examName: '',
    transport: '0',
    electricity: '0',
    water: '0',
    waiver: '0',
    advancePaid: '0',
    nextMonthAdvance: '0',
    nextMonthAdvanceMonth: getNextMonth(MONTHS[new Date().getMonth()]),
    receivedBy: '', // Admin who physically received the cash (required)
    amountPaid: '', // The raw cash amount collected
  });

  const numVal = (v: string | number) => {
    const n = parseNumberWithBengaliSupport(v);
    return isNaN(n) ? 0 : n;
  };

  // Calculate dynamic payable for the form
  const calculatedPayable = (
    numVal(paymentFormData.previousDue) +
    numVal(paymentFormData.currentMonthFee) +
    numVal(paymentFormData.examFee) +
    numVal(paymentFormData.transport) +
    numVal(paymentFormData.electricity) +
    numVal(paymentFormData.water)
  ) - numVal(paymentFormData.waiver) - numVal(paymentFormData.advancePaid) +
    numVal(paymentFormData.nextMonthAdvance);

  // Sync payments tab opening
  useEffect(() => {
    if (isCollectOpen) {
      setActiveSubTab('collect');
    }
  }, [isCollectOpen]);

  // Jump-to-student from Student Summary → open Collect Fee form for that student
  useEffect(() => {
    if (pendingCollectStudentId) {
      const student = students.find((s) => s.id === pendingCollectStudentId);
      if (student) handleInitiatePayment(student);
      onClearPendingCollect?.();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingCollectStudentId]);

  // Jump-to-student from Student Summary → open Edit Profile form for that student
  useEffect(() => {
    if (pendingEditStudentId) {
      const student = students.find((s) => s.id === pendingEditStudentId);
      if (student) handleOpenEditStudent(student);
      onClearPendingEdit?.();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingEditStudentId]);

  // Open Collect fee form pre-populated for a specific student
  const handleInitiatePayment = (student: Student) => {
    setSelectedStudent(student);
    setEditingPaymentId(null);
    setPaymentFormData({
      date: new Date().toISOString().split('T')[0],
      month: MONTHS[new Date().getMonth()],
      previousDue: student.previousDue > 0 ? student.previousDue.toString() : '',
      currentMonthFee: student.currentMonthFee.toString(),
      examFee: student.digitInputs?.examFee ?? student.examFee.toString(),
      examName: '',
      transport: student.digitInputs?.transport ?? student.transport.toString(),
      electricity: student.digitInputs?.electricity ?? student.electricity.toString(),
      water: student.digitInputs?.water ?? student.water.toString(),
      waiver: student.digitInputs?.waiver ?? student.waiver.toString(),
      advancePaid: student.digitInputs?.advancePaid ?? student.advancePaid.toString(),
      nextMonthAdvance: '0',
      nextMonthAdvanceMonth: getNextMonth(MONTHS[new Date().getMonth()]),
      receivedBy: '', // must be selected by user
      amountPaid: '', // default empty to fill
    });
    setActiveSubTab('collect');
    setIsCollectOpen(true);
  };

  const handleEditReceipt = (payment: FeePayment) => {
    const student = students.find((item) => item.id === payment.studentId);
    if (!student) {
      alert('এই রসিদের শিক্ষার্থী পাওয়া যায়নি।');
      return;
    }
    setEditingPaymentId(payment.id);
    setSelectedStudent(student);
    setPaymentFormData({
      date: payment.date,
      month: payment.month,
      previousDue: String(payment.previousDue),
      currentMonthFee: String(payment.currentMonthFee),
      examFee: String(payment.examFee),
      examName: payment.examName || '',
      transport: String(payment.transport),
      electricity: String(payment.electricity),
      water: String(payment.water),
      waiver: String(payment.waiver),
      advancePaid: String(payment.advancePaid),
      nextMonthAdvance: String(payment.nextMonthAdvance || 0),
      nextMonthAdvanceMonth: payment.nextMonthAdvanceMonth || getNextMonth(payment.month),
      receivedBy: payment.receivedBy || '',
      amountPaid: String(payment.amountPaid),
    });
    setActiveSubTab('collect');
    setIsCollectOpen(true);
  };

  // Open Add Student Form
  const handleOpenAddStudent = () => {
    setEditingStudent(null);
    setEditingStudentId(null);
    setStudentFormData({
      name: '',
      roll: '',
      class: academicClasses[0] || '',
      contact: '',
      fatherName: '',
      motherName: '',
      extraInfo: '',
      previousDue: '',
      currentMonthFee: '0',
      examFee: '0',
      examName: '',
      transport: '0',
      electricity: '0',
      water: '0',
      waiver: '0',
      advancePaid: '0',
    });
    setStudentPhotoUrl('');
    setStudentPhotoLink('');
    setIsStudentFormOpen(true);
  };

  // Open Edit Student Form
  const handleOpenEditStudent = (student: Student) => {
    setEditingStudent(student);
    setEditingStudentId(student.id);
    setStudentFormData({
      name: student.name,
      roll: student.roll, // Already a string, preserve exactly as is
      class: student.class,
      contact: student.contact,
      fatherName: student.fatherName || '',
      motherName: student.motherName || '',
      extraInfo: student.extraInfo || '',
      previousDue: student.previousDue > 0 ? student.previousDue.toString() : '',
      currentMonthFee: student.digitInputs?.currentMonthFee ?? (student.monthlyTuition ?? student.currentMonthFee).toString(),
      examFee: student.digitInputs?.examFee ?? student.examFee.toString(),
      examName: '',
      transport: student.digitInputs?.transport ?? student.transport.toString(),
      electricity: student.digitInputs?.electricity ?? student.electricity.toString(),
      water: student.digitInputs?.water ?? student.water.toString(),
      waiver: student.digitInputs?.waiver ?? student.waiver.toString(),
      advancePaid: student.digitInputs?.advancePaid ?? student.advancePaid.toString(),
    });
    setStudentPhotoUrl(student.photoUrl || student.photo_url || '');
    setStudentPhotoLink(student.photoUrl || student.photo_url || '');
    setIsStudentFormOpen(true);
  };

  const handleStudentPhotoChange = async (file?: File) => {
    if (!file) return;
    setPhotoUploading(true);
    try {
      const url = await uploadStudentPhoto(file);
      setStudentPhotoUrl(url);
      setStudentPhotoLink(url);
    } catch (error) {
      alert(error instanceof Error ? error.message : 'Photo upload failed.');
    } finally {
      setPhotoUploading(false);
    }
  };

  // Student Form Submit (Add/Edit)
  const handleStudentSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!studentFormData.name || !String(studentFormData.roll ?? '').trim()) {
      alert('Please fill out student name and roll.');
      return;
    }

    // Preserve the roll exactly as typed (string, no conversion)
    const rollStr = String(studentFormData.roll ?? '').trim();

    // Validate unique roll number within the same class
    const duplicateRoll = students.find(
      s => isClassMatch(s.class, studentFormData.class) && normalizeForComparison(s.roll) === normalizeForComparison(rollStr) && s.id !== editingStudentId
    );
    if (duplicateRoll) {
      alert(`Roll number "${rollStr}" already exists in ${studentFormData.class} (assigned to "${duplicateRoll.name}"). Please use a unique roll number.`);
      return;
    }

    const currentEditingStudent = editingStudentId
      ? students.find((student) => student.id === editingStudentId) || editingStudent
      : null;
    const monthlyTuition = parseNumberWithBengaliSupport(studentFormData.currentMonthFee) || 0;
    const payload = {
      name: studentFormData.name,
      roll: rollStr, // Store as string exactly as typed
      class: studentFormData.class,
      contact: studentFormData.contact,
      fatherName: studentFormData.fatherName,
      motherName: studentFormData.motherName,
      extraInfo: studentFormData.extraInfo,
      photoUrl: studentPhotoLink.trim() || studentPhotoUrl || undefined,
      photo_url: studentPhotoLink.trim() || studentPhotoUrl || undefined,
      previousDue: parseNumberWithBengaliSupport(studentFormData.previousDue) || 0,
      currentMonthFee: currentEditingStudent
        ? currentEditingStudent.currentMonthFee
        : monthlyTuition,
      monthlyTuition,
      examFee: parseNumberWithBengaliSupport(studentFormData.examFee) || 0,
      transport: parseNumberWithBengaliSupport(studentFormData.transport) || 0,
      electricity: parseNumberWithBengaliSupport(studentFormData.electricity) || 0,
      water: parseNumberWithBengaliSupport(studentFormData.water) || 0,
      waiver: parseNumberWithBengaliSupport(studentFormData.waiver) || 0,
      advancePaid: parseNumberWithBengaliSupport(studentFormData.advancePaid) || 0,
      digitInputs: {
        previousDue: studentFormData.previousDue,
        currentMonthFee: studentFormData.currentMonthFee,
        examFee: studentFormData.examFee,
        transport: studentFormData.transport,
        electricity: studentFormData.electricity,
        water: studentFormData.water,
        waiver: studentFormData.waiver,
        advancePaid: studentFormData.advancePaid,
      },
    };

    if (editingStudentId && currentEditingStudent) {
      onEditStudent({ ...currentEditingStudent, ...payload, id: editingStudentId });
    } else {
      onAddStudent(payload);
    }

    setIsStudentFormOpen(false);
    setEditingStudent(null);
    setEditingStudentId(null);
  };

  // Collect Payment Form Submit
  const handlePaymentSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedStudent) {
      alert('Please select a student first.');
      return;
    }
    const enteredCash = parseNumberWithBengaliSupport(paymentFormData.amountPaid);
    if (isNaN(enteredCash) || enteredCash < 0) {
      alert('Please enter a valid amount paid.');
      return;
    }

    if (!paymentFormData.receivedBy) {
      alert('Please select who received the payment (Received By) before confirming.');
      return;
    }

    const payment = {
      studentId: selectedStudent.id,
      studentName: selectedStudent.name,
      class: selectedStudent.class,
      month: paymentFormData.month,
      date: paymentFormData.date,
      previousDue: numVal(paymentFormData.previousDue),
      currentMonthFee: numVal(paymentFormData.currentMonthFee),
      examFee: numVal(paymentFormData.examFee),
      examName: paymentFormData.examName,
      transport: numVal(paymentFormData.transport),
      electricity: numVal(paymentFormData.electricity),
      water: numVal(paymentFormData.water),
      waiver: numVal(paymentFormData.waiver),
      advancePaid: numVal(paymentFormData.advancePaid),
      nextMonthAdvance: numVal(paymentFormData.nextMonthAdvance),
      nextMonthAdvanceMonth: paymentFormData.nextMonthAdvanceMonth,
      totalPayable: calculatedPayable,
      amountPaid: enteredCash,
      receivedBy: paymentFormData.receivedBy,
      digitInputs: {
        previousDue: paymentFormData.previousDue,
        currentMonthFee: paymentFormData.currentMonthFee,
        examFee: paymentFormData.examFee,
        transport: paymentFormData.transport,
        electricity: paymentFormData.electricity,
        water: paymentFormData.water,
        waiver: paymentFormData.waiver,
        advancePaid: paymentFormData.advancePaid,
        nextMonthAdvance: paymentFormData.nextMonthAdvance,
        amountPaid: paymentFormData.amountPaid,
      },
    };
    if (editingPaymentId && onEditPayment) {
      const original = payments.find((item) => item.id === editingPaymentId);
      if (!original) {
        alert('এই রসিদটি আর পাওয়া যায়নি।');
        return;
      }
      onEditPayment({
        ...original,
        ...payment,
        id: original.id,
        receiptNo: original.receiptNo,
        invoiceNo: original.invoiceNo,
        recordedBy: original.recordedBy,
      });
    } else {
      onCollectPayment(payment);
    }
    const studentForSms = editingPaymentId ? null : selectedStudent;

    // Reset payment states
    setSelectedStudent(null);
    setEditingPaymentId(null);
    setPaymentFormData({
      date: new Date().toISOString().split('T')[0],
      month: MONTHS[new Date().getMonth()],
      previousDue: '0',
      currentMonthFee: '0',
      examFee: '0',
      examName: '',
      transport: '0',
      electricity: '0',
      water: '0',
      waiver: '0',
      advancePaid: '0',
      nextMonthAdvance: '0',
      nextMonthAdvanceMonth: getNextMonth(MONTHS[new Date().getMonth()]),
      receivedBy: '',
      amountPaid: '',
    });
    setIsCollectOpen(false);
    setActiveSubTab('history');
    setSmsFeedback('');

    if (!studentForSms) return;

    const recipient = formatBangladeshMobile(studentForSms.contact);
    if (!recipient) {
      setSmsFeedback('Payment was recorded, but no valid Bangladesh guardian phone number is saved for this student.');
      return;
    }
    const monthIndex = MONTHS.indexOf(payment.month);
    const paymentDate = new Date(`${payment.date}T00:00:00`);
    const due = Math.max(0, payment.totalPayable - payment.amountPaid);
    const className = formatFeeSmsClass(payment.class);
    const roll = studentForSms.roll.replace(/\d/g, (digit) => '০১২৩৪৫৬৭৮৯'[Number(digit)]);
    const smsText = [
      payment.studentName,
      `${className}${roll ? `-${roll}` : ''}`,
      `${BENGALI_MONTHS[monthIndex] || payment.month}-${paymentDate.getFullYear().toLocaleString('bn-BD')}`,
      `মোট-${payment.totalPayable.toLocaleString('bn-BD')}`,
      `জমা-${payment.amountPaid.toLocaleString('bn-BD')}`,
      `বকেয়া-${due.toLocaleString('bn-BD')}`,
      'সামদানিয়া তালিমুল ইসলাম',
      'মাদ্রাসার পক্ষ থেকে ধন্যবাদ',
    ].join('\n');
    await deliverSms({
      recipient,
      text: smsText,
      successMessage: 'Payment recorded and SMS submitted',
      failureMessage: 'Payment was recorded, but SMS could not be sent',
    });
  };

  // Sends one SMS and reports the outcome. A failed message is kept so it can be
  // retried with one click — the payment itself is already saved and never repeated.
  const deliverSms = async (sms: PendingSms) => {
    setSmsSending(true);
    setFailedSms(null);
    try {
      const result = await sendSchoolSms([sms.recipient], sms.text);
      setSmsFeedback(`${sms.successMessage} (request ${result.requestId}).`);
    } catch (error) {
      setFailedSms(sms);
      setSmsFeedback(`${sms.failureMessage}: ${error instanceof Error ? error.message : 'Unknown SMS error'}`);
    } finally {
      setSmsSending(false);
    }
  };

  const sendAbsenceSms = async (item: StudentAttendanceRecord['statuses'][number], date: string, className: string) => {
    const student = students.find((entry) => entry.id === item.studentId);
    const recipient = student ? formatBangladeshMobile(student.contact) : null;
    if (!recipient) {
      setSmsFeedback(`Could not send absence SMS: no valid guardian phone is saved for ${item.studentName}.`);
      return;
    }
    if (!window.confirm(`Send an absence SMS to the guardian of ${item.studentName}?`)) return;
    setSendingAbsenceSmsId(item.id);
    setSmsFeedback('');
    const smsText = `প্রিয় অভিভাবক, আপনার সন্তান ${item.studentName}, রোল ${student.roll || '—'}, শ্রেণি ${className}, তারিখ ${date}-এ মাদ্রাসায় অনুপস্থিত ছিল। সামদানিয়া তালিমূল ইসলাম মাদ্রাসার পক্ষ থেকে জানানো হচ্ছে।`;
    await deliverSms({
      recipient,
      text: smsText,
      successMessage: `Absence SMS submitted for ${item.studentName}`,
      failureMessage: 'Absence SMS could not be sent',
    });
    setSendingAbsenceSmsId('');
  };

  // Dynamic list of all available classes (from settings + students)
  const availableClasses = useMemo(() => {
    const list = [...academicClasses];
    students.forEach((s) => {
      const cls = (s.class || '').trim();
      if (cls && !list.some((c) => isClassMatch(c, cls))) {
        list.push(cls);
      }
    });
    return list;
  }, [academicClasses, students]);

  // Class dues breakdown calculations
  const classDuesList = availableClasses.map((cls) => {
    const classStudents = students.filter((s) => isClassMatch(s.class, cls));
    const totalStudents = classStudents.length;
    const totalPreviousDue = classStudents.reduce((sum, s) => sum + feeNum(s.previousDue), 0);
    const totalCurrentFees = classStudents.reduce((sum, s) => sum + feeNum(s.currentMonthFee), 0);
    const totalWaivers = classStudents.reduce((sum, s) => sum + feeNum(s.waiver), 0);
    
    // Total payable = (Prev + Curr + Exam + Transport + Elec + Water) - Waiver - Advance
    const totalPayable = classStudents.reduce((sum, s) => {
      return sum + ((feeNum(s.previousDue) + feeNum(s.currentMonthFee) + feeNum(s.examFee) + feeNum(s.transport) + feeNum(s.electricity) + feeNum(s.water)) - feeNum(s.waiver) - feeNum(s.advancePaid));
    }, 0);

    return {
      className: cls,
      studentCount: totalStudents,
      previousDue: totalPreviousDue,
      currentFee: totalCurrentFees,
      waivers: totalWaivers,
      netDue: Math.max(0, totalPayable),
    };
  });

  return (
    <>
    <div className="space-y-6">
      
      {/* Title banner */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div>
          <h2 className="text-xl font-serif font-bold text-[#2c332d] tracking-tight flex items-center gap-2">
            <Users className="h-5 w-5 text-[#4a5d4e]" />
            Student Tuition & Fee Portals
          </h2>
          <p className="text-xs text-stone-500 mt-1">
            Log monthly academic collections, adjust specific charge heads (Waivers, Exams, Utilities), and export receipts.
          </p>
        </div>

          <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row">
            <button
              type="button"
              onClick={() => { setIdCardPickerSearch(''); setIdCardPickerOpen(true); }}
              className="w-full rounded-lg border border-[#4a5d4e] bg-white px-4 py-2.5 text-xs font-bold text-[#4a5d4e] transition-all hover:bg-emerald-50 sm:w-auto"
            >
              <span className="inline-flex items-center justify-center gap-1.5"><QrCode className="h-4 w-4" /> Student ID Card</span>
            </button>
            <button
              type="button"
              onClick={() => void printStudentIdCardsA4()}
              disabled={idCardBatchPrinting || students.length === 0}
              className="w-full rounded-lg border border-[#4a5d4e] bg-[#4a5d4e] px-4 py-2.5 text-xs font-bold text-white transition-all hover:bg-[#3d4d41] disabled:cursor-wait disabled:opacity-60 sm:w-auto"
            >
              {idCardBatchPrinting ? 'Preparing A4 Cards…' : `Print / Save as PDF (${students.length})`}
            </button>
          {!readOnly && (
            <button
              onClick={handleOpenAddStudent}
              className="w-full sm:w-auto bg-[#4a5d4e] hover:bg-[#3d4d41] text-white text-xs font-bold px-4 py-2.5 rounded-lg transition-all flex items-center justify-center gap-1.5 shadow active:scale-95 cursor-pointer border border-[#3d4d41]"
            >
              <Plus className="h-4 w-4 text-[#d9c5b2]" />
              Register Student
            </button>
          )}
          </div>
      </div>
      {smsFeedback && (
        <div className={`flex flex-wrap items-center gap-3 rounded-lg border px-4 py-3 text-xs ${smsFeedback.includes('could not') || smsFeedback.includes('no valid') ? 'border-amber-200 bg-amber-50 text-amber-900' : 'border-emerald-200 bg-emerald-50 text-emerald-800'}`} role="status">
          <span className="min-w-0 flex-1">{smsFeedback}</span>
          {failedSms && (
            <button
              type="button"
              disabled={smsSending}
              onClick={() => void deliverSms(failedSms)}
              className="rounded-lg bg-amber-700 px-3 py-1.5 font-bold text-white disabled:opacity-50 cursor-pointer"
            >
              {smsSending ? 'Sending…' : 'Retry SMS'}
            </button>
          )}
        </div>
      )}

      {/* Nested Sub-Tabs Navigation */}
      <div className="border-b border-stone-100 flex flex-wrap gap-2">
        <button
          onClick={() => setActiveSubTab('directory')}
          className={`px-3 py-2 text-xs font-bold transition-all border-b-2 flex items-center gap-1.5 cursor-pointer ${
            activeSubTab === 'directory'
              ? 'border-[#4a5d4e] text-[#4a5d4e] font-extrabold'
              : 'border-transparent text-stone-500 hover:text-[#2c332d]'
          }`}
        >
          <Users className="h-4 w-4" />
          Student Directory ({students.length})
        </button>
        
        <button
          onClick={() => setActiveSubTab('collect')}
          className={`px-3 py-2 text-xs font-bold transition-all border-b-2 flex items-center gap-1.5 cursor-pointer ${
            activeSubTab === 'collect'
              ? 'border-[#4a5d4e] text-[#4a5d4e] font-extrabold'
              : 'border-transparent text-stone-500 hover:text-[#2c332d]'
          }`}
        >
          <CreditCard className="h-4 w-4" />
          Collect Fee Form
        </button>

        <button
          onClick={() => setActiveSubTab('classes')}
          className={`px-3 py-2 text-xs font-bold transition-all border-b-2 flex items-center gap-1.5 cursor-pointer ${
            activeSubTab === 'classes'
              ? 'border-[#4a5d4e] text-[#4a5d4e] font-extrabold'
              : 'border-transparent text-stone-500 hover:text-[#2c332d]'
          }`}
        >
          <Briefcase className="h-4 w-4" />
          Class Outstanding Dues
        </button>

        <button
          onClick={() => setActiveSubTab('history')}
          className={`px-3 py-2 text-xs font-bold transition-all border-b-2 flex items-center gap-1.5 cursor-pointer ${
            activeSubTab === 'history'
              ? 'border-[#4a5d4e] text-[#4a5d4e] font-extrabold'
              : 'border-transparent text-stone-500 hover:text-[#2c332d]'
          }`}
        >
          <History className="h-4 w-4" />
          Fee Receipts Archive ({payments.length})
        </button>

        <button
          onClick={() => setActiveSubTab('attendance')}
          className={`px-3 py-2 text-xs font-bold transition-all border-b-2 flex items-center gap-1.5 cursor-pointer ${
            activeSubTab === 'attendance'
              ? 'border-[#4a5d4e] text-[#4a5d4e] font-extrabold'
              : 'border-transparent text-stone-500 hover:text-[#2c332d]'
          }`}
        >
          <CalendarCheck className="h-4 w-4" />
          Class Attendance (ক্লাস উপস্থিতি)
        </button>
        <button
          onClick={() => setActiveSubTab('other')}
          className={`px-3 py-2 text-xs font-bold transition-all border-b-2 flex items-center gap-1.5 cursor-pointer ${
            activeSubTab === 'other'
              ? 'border-[#4a5d4e] text-[#4a5d4e] font-extrabold'
              : 'border-transparent text-stone-500 hover:text-[#2c332d]'
          }`}
        >
          <FileText className="h-4 w-4" />
          Other Options (অন্যান্য অপশন)
        </button>
      </div>

      {/* VIEW PANEL 1: STUDENT DIRECTORY */}
      {activeSubTab === 'directory' && (
        <div className="space-y-4">
          
          {/* Filters & Search */}
          <div className="flex flex-col sm:flex-row items-center gap-4 bg-[#f5f2ed]/55 p-4 rounded-xl border border-stone-200">
            <div className="relative w-full sm:w-1/2">
              <Search className="absolute left-3 top-2.5 h-4 w-4 text-stone-400" />
              <input
                type="search"
                autoComplete="off"
                spellCheck={false}
                placeholder="Search by Name, Roll, ID, or Phone — live from cloud..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                disabled={rollEditStudents !== null}
                className="w-full bg-white text-xs border border-stone-200 rounded-lg pl-9 pr-9 py-2 focus:outline-none focus:border-[#4a5d4e] focus:ring-1 focus:ring-[#4a5d4e]"
              />
              {searchLoading ? (
                <Loader2 className="absolute right-3 top-2.5 h-4 w-4 text-[#4a5d4e] animate-spin" />
              ) : searchTerm ? (
                <button
                  type="button"
                  onClick={() => setSearchTerm('')}
                  disabled={rollEditStudents !== null}
                  className="absolute right-3 top-2 text-[10px] font-bold text-stone-400 hover:text-[#4a5d4e] cursor-pointer"
                >
                  Clear
                </button>
              ) : null}
            </div>

            <div className="w-full sm:w-1/2 flex items-center gap-2 justify-end">
              <span className="text-xs text-stone-500 font-medium">Class:</span>
              <select
                value={classFilter}
                onChange={(e) => setClassFilter(e.target.value)}
                disabled={rollEditStudents !== null}
                className="bg-white text-xs border border-stone-200 rounded px-2.5 py-1.5 focus:outline-none focus:border-[#4a5d4e]"
              >
                <option value="All">All Classes</option>
                {availableClasses.map((cls) => <option key={cls} value={cls}>{cls}</option>)}
              </select>
              <button
                type="button"
                onClick={refreshSearch}
                disabled={rollEditStudents !== null}
                title="Refresh from cloud"
                className="p-1.5 rounded-lg border border-stone-200 bg-white text-stone-500 hover:text-[#4a5d4e] hover:border-[#4a5d4e] cursor-pointer"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${searchLoading ? 'animate-spin' : ''}`} />
              </button>
              {rollEditStudents !== null && !readOnly && (
                <button
                  type="button"
                  onClick={handleUpdateRolls}
                  className="rounded-lg bg-[#4a5d4e] px-3 py-2 text-xs font-bold text-white transition-all hover:bg-[#3d4d41]"
                >
                  Update Roll
                </button>
              )}
            </div>
          </div>
          {rollUpdateMessage && (
            <p className="text-xs font-semibold text-[#4a5d4e]" role="status">{rollUpdateMessage}</p>
          )}

          {/* Directory Grid/Table — key forces remount so results always paint immediately */}
          <div className="bg-white rounded-xl border border-stone-200 shadow-sm overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="bg-[#4a5d4e] text-stone-100 uppercase font-semibold">
                    <th className="py-3 px-4">Student ID</th>
                    <th className="py-3 px-4">Name</th>
                    <th className="py-3 px-4">Class</th>
                    <th className="py-3 px-4 text-center">
                      <label className="inline-flex items-center justify-center gap-1.5">
                        {!readOnly && (
                          <input
                            type="checkbox"
                            checked={rollEditStudents !== null}
                            onChange={(event) => toggleRollEditing(event.target.checked)}
                            aria-label="Edit all displayed student rolls"
                            className="h-3.5 w-3.5 accent-[#d9c5b2]"
                          />
                        )}
                        Roll
                      </label>
                    </th>
                    <th className="py-3 px-4">Monthly Fee</th>
                    <th className="py-3 px-4">Previous Due</th>
                    <th className="py-3 px-4">Transport</th>
                    <th className="py-3 px-4">Total Payable</th>
                    <th className="py-3 px-4">Received By</th>
                    <th className="py-3 px-4 text-center">Actions</th>
                  </tr>
                </thead>
                <tbody key={searchRenderKey} className="divide-y divide-stone-100">
                  {searchLoading ? (
                    Array.from({ length: 6 }).map((_, i) => (
                      <tr key={`sk-${i}`} className="animate-pulse">
                        <td className="py-3 px-4"><div className="h-3 w-16 bg-stone-200 rounded" /></td>
                        <td className="py-3 px-4 space-y-1.5">
                          <div className="h-3 w-28 bg-stone-200 rounded" />
                          <div className="h-2.5 w-20 bg-stone-100 rounded" />
                        </td>
                        <td className="py-3 px-4"><div className="h-5 w-14 bg-stone-200 rounded" /></td>
                        <td className="py-3 px-4"><div className="h-3 w-8 bg-stone-200 rounded mx-auto" /></td>
                        <td className="py-3 px-4"><div className="h-3 w-14 bg-stone-200 rounded" /></td>
                        <td className="py-3 px-4"><div className="h-3 w-14 bg-stone-200 rounded" /></td>
                        <td className="py-3 px-4"><div className="h-3 w-12 bg-stone-200 rounded" /></td>
                        <td className="py-3 px-4"><div className="h-3 w-14 bg-stone-200 rounded" /></td>
                        <td className="py-3 px-4"><div className="h-3 w-12 bg-stone-200 rounded" /></td>
                        <td className="py-3 px-4"><div className="h-6 w-20 bg-stone-200 rounded mx-auto" /></td>
                      </tr>
                    ))
                  ) : directoryStudents.length === 0 ? (
                    <tr>
                      <td colSpan={10} className="py-12 text-center text-stone-500 italic">
                        {searchTerm.trim() || classFilter !== 'All'
                          ? 'No students match your search. Try another ID, roll, or phone.'
                          : 'No students registered yet.'}
                      </td>
                    </tr>
                  ) : (
                    directoryStudents.map((s, idx) => {
                      const totalPayable =
                        (feeNum(s.previousDue) + feeNum(s.currentMonthFee) + feeNum(s.examFee) + feeNum(s.transport) + feeNum(s.electricity) + feeNum(s.water)) -
                        feeNum(s.waiver) - feeNum(s.advancePaid);
                      const lastReceived = [...payments]
                        .filter(p => p.studentId === s.id)
                        .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime())[0]?.receivedBy;
                      return (
                        <tr key={`${s.id}__${idx}`} className="hover:bg-[#f5f2ed]/50 transition-all">
                          <td className="py-3 px-4 font-mono font-bold text-[#4a5d4e]">{s.id}</td>
                          <td className="py-3 px-4">
                            <div>
                              <p className="font-bold text-[#2c332d]">{s.name}</p>
                              <p className="text-[10px] text-stone-500 mt-0.5">Ph: {s.contact || 'No contact'}</p>
                            </div>
                          </td>
                          <td className="py-3 px-4 whitespace-nowrap">
                            <span className="bg-[#f5f2ed] text-[#2c332d] font-bold px-2 py-0.5 rounded border border-stone-200/50">
                              {s.class}
                            </span>
                          </td>
                          <td className="py-3 px-4 text-center font-bold font-mono">
                            {rollEditStudents !== null ? (
                              <input
                                type="text"
                                value={rollDrafts[s.id] ?? ''}
                                onChange={(event) => {
                                  setRollDrafts((current) => ({
                                    ...current,
                                    [s.id]: event.target.value,
                                  }));
                                  setRollUpdateMessage('');
                                }}
                                aria-label={`Roll for ${s.name}`}
                                className="w-20 rounded border border-stone-300 bg-white px-2 py-1 text-center font-mono focus:border-[#4a5d4e] focus:outline-none focus:ring-1 focus:ring-[#4a5d4e]"
                              />
                            ) : s.roll}
                          </td>
                          <td className="py-3 px-4 whitespace-nowrap font-mono font-bold text-stone-700">৳ {feeNum(s.currentMonthFee).toFixed(2)}</td>
                          <td className="py-3 px-4 whitespace-nowrap font-mono font-bold text-[#b27d6d]">
                            {feeNum(s.previousDue) > 0 ? `৳ ${feeNum(s.previousDue).toFixed(2)}` : ''}
                          </td>
                          <td className="py-3 px-4 whitespace-nowrap font-mono text-stone-500">৳ {feeNum(s.transport).toFixed(2)}</td>
                          <td className="py-3 px-4 whitespace-nowrap">
                            <span className={`font-mono font-bold text-sm ${totalPayable > 0 ? 'text-[#b27d6d]' : 'text-[#4a5d4e]'}`}>
                              ৳ {totalPayable.toFixed(2)}
                            </span>
                          </td>
                          <td className="py-3 px-4 whitespace-nowrap font-mono text-[11px] font-bold text-[#4a5d4e]">{lastReceived || '—'}</td>
                          <td className="py-3 px-4">
                            <div className="flex items-center justify-center gap-2">
                              <button
                                onClick={() => setIdCardStudent(s)}
                                className="inline-flex items-center gap-1 whitespace-nowrap rounded-md border border-[#4a5d4e] px-2 py-1 text-[10px] font-bold text-[#4a5d4e] transition-all hover:bg-emerald-50"
                                title="View or print student QR ID card"
                                aria-label={`View ID card for ${s.name}`}
                              >
                                <QrCode className="h-3.5 w-3.5" />
                                ID Card
                              </button>
                              {!readOnly && (
                                <button
                                  onClick={() => setGuardAction({ label: `Collect fees for ${s.name}`, onConfirm: () => handleInitiatePayment(s) })}
                                  className="bg-[#4a5d4e] hover:bg-[#3d4d41] text-white text-[10px] font-bold px-2.5 py-1 rounded shadow-sm transition-all flex items-center gap-1 active:scale-95 cursor-pointer border border-[#3d4d41]"
                                  title="Collect Fee Payment"
                                >
                                  <CreditCard className="h-3 w-3 text-[#d9c5b2]" />
                                  Collect Fees
                                </button>
                              )}
                              {!readOnly && (
                                <button
                                  onClick={() => setGuardAction({ label: `Edit student ${s.name}`, onConfirm: () => handleOpenEditStudent(s) })}
                                  className="text-stone-500 hover:text-[#4a5d4e] p-1.5 hover:bg-stone-100 rounded-full transition-all"
                                  title="Edit student"
                                >
                                  <Edit2 className="h-3.5 w-3.5" />
                                </button>
                              )}
                              {!readOnly && (
                                <button
                                  onClick={() => setGuardAction({ label: `Delete student ${s.name}`, onConfirm: () => onDeleteStudent(s.id) })}
                                  className="text-red-500 hover:text-red-700 p-1.5 hover:bg-red-50 rounded-full transition-all"
                                  title="Delete student"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
            
            <div className="bg-[#f5f2ed]/40 p-3 px-4 border-t border-stone-100 text-stone-400 text-[10px] flex justify-between items-center font-mono">
              <span>
                {searchLoading
                  ? 'Fetching live results from cloud…'
                  : `Showing ${directoryStudents.length} of ${searchTotalCount} students.`}
              </span>
              <span className="flex items-center gap-1">
                {searchLoading && <Loader2 className="h-3 w-3 animate-spin" />}
                Live · Supabase
              </span>
            </div>
          </div>
        </div>
      )}

      {/* VIEW PANEL 2: COLLECT FEE FORM WORKSPACE */}
       {activeSubTab === 'collect' && !readOnly && (
        <div className="max-w-3xl mx-auto bg-white rounded-xl border border-stone-200 shadow-sm overflow-hidden">
          <div className="p-4 bg-[#4a5d4e] text-stone-100 border-b border-[#3d4d41] flex justify-between items-center">
            <h3 className="text-sm font-serif font-bold flex items-center gap-1.5">
              <CreditCard className="h-4.5 w-4.5 text-[#d9c5b2]" />
              {editingPaymentId ? 'Edit Fee Receipt (রশিদ সংশোধন)' : 'Collect Fee Payment Form (আদায় রশিদ এন্ট্রি)'}
            </h3>
            {selectedStudent && (
              <span className="text-[10px] bg-[#3d4d41] border border-[#2c332d] rounded px-2 py-0.5">
                Paying: {selectedStudent.name} ({selectedStudent.id})
              </span>
            )}
          </div>

          {!selectedStudent ? (
            <div className="p-12 text-center text-stone-500 flex flex-col items-center justify-center gap-3">
              <Users className="h-8 w-8 text-[#4a5d4e] bg-[#4a5d4e]/10 p-2 rounded-full" />
              <p className="font-bold text-sm text-[#2c332d]">No Student Selected</p>
              <p className="text-xs text-stone-400 max-w-sm">
                Please select a student first from the <strong>Student Directory</strong> tab and click the <strong>"Collect Fees"</strong> button to fill this workspace.
              </p>
              <button
                onClick={() => setActiveSubTab('directory')}
                className="bg-[#4a5d4e] hover:bg-[#3d4d41] text-white text-xs px-4 py-2 rounded-lg mt-2 font-bold cursor-pointer border border-[#3d4d41]"
              >
                Browse Student Directory
              </button>
            </div>
          ) : (
            <form onSubmit={handlePaymentSubmit} className="p-6 space-y-6">
              
              {/* Meta selectors */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <label className="block text-[11px] font-bold text-stone-700 mb-1">Receipt Date *</label>
                  <input
                    type="date"
                    required
                    value={paymentFormData.date}
                    onChange={(e) => {
                      const date = e.target.value;
                      if (!date) {
                        setPaymentFormData({ ...paymentFormData, date });
                        return;
                      }
                      const [, monthNumber] = date.split('-');
                      const monthIndex = Number(monthNumber) - 1;
                      const month = MONTHS[monthIndex] || paymentFormData.month;
                      setPaymentFormData({
                        ...paymentFormData,
                        date,
                        month,
                        nextMonthAdvanceMonth: getNextMonth(month),
                      });
                    }}
                    className="w-full bg-stone-50 text-xs border border-stone-200 rounded-lg px-3 py-2 focus:outline-none focus:border-[#4a5d4e] focus:ring-1 focus:ring-[#4a5d4e]"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-stone-700 mb-1">Fee Month *</label>
                  <select
                    value={paymentFormData.month}
                    onChange={(e) => setPaymentFormData({
                      ...paymentFormData,
                      month: e.target.value,
                      nextMonthAdvanceMonth: getNextMonth(e.target.value),
                    })}
                    className="w-full bg-stone-50 text-xs border border-stone-200 rounded-lg px-3 py-2 focus:outline-none focus:border-[#4a5d4e]"
                  >
                    {MONTHS.map((m) => <option key={m} value={m}>{m}</option>)}
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-[#4a5d4e] mb-1">Class (Read-only)</label>
                  <input
                    type="text"
                    disabled
                    value={selectedStudent.class}
                    className="w-full bg-stone-100 text-xs border border-stone-200 rounded-lg px-3 py-2 select-none font-bold"
                  />
                </div>
              </div>

              {/* Exact user requested itemized fee breakdown fields */}
              <div>
                <h4 className="text-xs font-serif font-bold text-[#2c332d] uppercase border-b border-stone-100 pb-2 mb-4">
                  Fee breakdown Fields (ফি আদায়ের বিবরণী)
                </h4>
                
                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4">
                  {/* Previous Due */}
                  <div>
                    <label className="block text-[11px] font-bold text-stone-600 mb-1">Previous Due (পূর্ব বকেয়া)</label>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={paymentFormData.previousDue}
                      onChange={(e) => setPaymentFormData({ ...paymentFormData, previousDue: e.target.value })}
                      className="w-full bg-white text-xs border border-stone-200 rounded px-2 py-1.5 focus:outline-none focus:border-[#4a5d4e] font-mono font-bold"
                    />
                  </div>

                  {/* Current Month Fee */}
                  <div>
                    <label className="block text-[11px] font-bold text-stone-600 mb-1">Current Month Fee (বর্তমান মাস)</label>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={paymentFormData.currentMonthFee}
                      onChange={(e) => setPaymentFormData({ ...paymentFormData, currentMonthFee: e.target.value })}
                      className="w-full bg-white text-xs border border-stone-200 rounded px-2 py-1.5 focus:outline-none focus:border-[#4a5d4e] font-mono font-bold"
                    />
                  </div>

                  {/* Exam Fee */}
                  <div>
                    <label className="block text-[11px] font-bold text-stone-600 mb-1">Exam Fee (পরীক্ষার ফি)</label>
                    <div className="flex gap-2">
                      <select
                        value={paymentFormData.examName}
                        onChange={(e) => setPaymentFormData({ ...paymentFormData, examName: e.target.value })}
                        aria-label="পরীক্ষার নাম"
                        className="min-w-0 w-1/2 bg-white text-xs border border-stone-200 rounded px-2 py-1.5 focus:outline-none focus:border-[#4a5d4e]"
                      >
                        <option value="">পরীক্ষার নাম</option>
                        <option value="১ম সাময়িক">১ম সাময়িক</option>
                        <option value="২য় সাময়িক">২য় সাময়িক</option>
                        <option value="বার্ষিক">বার্ষিক</option>
                        <option value="অর্ধ বার্ষিক">অর্ধ বার্ষিক</option>
                        <option value="মাসিক">মাসিক</option>
                        <option value="মডেল টেস্ট">মডেল টেস্ট</option>
                      </select>
                      <input
                        type="text"
                        inputMode="decimal"
                        value={paymentFormData.examFee}
                        onChange={(e) => setPaymentFormData({ ...paymentFormData, examFee: e.target.value })}
                        aria-label="পরীক্ষার ফি"
                        className="min-w-0 w-1/2 bg-white text-xs border border-stone-200 rounded px-2 py-1.5 focus:outline-none focus:border-[#4a5d4e] font-mono font-bold"
                      />
                    </div>
                  </div>

                  {/* Advance Paid */}
                  <div>
                    <label className="block text-[11px] font-bold text-stone-600 mb-1">Advance Paid (অগ্রিম)</label>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={paymentFormData.advancePaid}
                      onChange={(e) => setPaymentFormData({ ...paymentFormData, advancePaid: e.target.value })}
                      className="w-full bg-white text-xs border border-stone-200 rounded px-2 py-1.5 focus:outline-none focus:border-[#4a5d4e] font-mono font-bold"
                    />
                  </div>

                  {/* Advance payment for a selected upcoming month */}
                  <div>
                    <label className="block text-[11px] font-bold text-stone-600 mb-1">Next Month Advance (পরবর্তী মাসের অগ্রিম)</label>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        inputMode="decimal"
                        value={paymentFormData.nextMonthAdvance}
                        onChange={(e) => setPaymentFormData({ ...paymentFormData, nextMonthAdvance: e.target.value })}
                        aria-label="Next month advance amount"
                        className="min-w-0 w-1/2 bg-white text-xs border border-stone-200 rounded px-2 py-1.5 focus:outline-none focus:border-[#4a5d4e] font-mono font-bold"
                      />
                      <select
                        value={paymentFormData.nextMonthAdvanceMonth}
                        onChange={(e) => setPaymentFormData({ ...paymentFormData, nextMonthAdvanceMonth: e.target.value })}
                        aria-label="Month for advance payment"
                        className="min-w-0 w-1/2 bg-white text-xs border border-stone-200 rounded px-2 py-1.5 focus:outline-none focus:border-[#4a5d4e]"
                      >
                        {MONTHS.map((month) => <option key={month} value={month}>{month}</option>)}
                      </select>
                    </div>
                  </div>

                  {/* Transport */}
                  <div>
                    <label className="block text-[11px] font-bold text-stone-600 mb-1">Transport/Car Rent (গাড়ি ভাড়া)</label>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={paymentFormData.transport}
                      onChange={(e) => setPaymentFormData({ ...paymentFormData, transport: e.target.value })}
                      className="w-full bg-white text-xs border border-stone-200 rounded px-2 py-1.5 focus:outline-none focus:border-[#4a5d4e] font-mono font-bold"
                    />
                  </div>

                  {/* Electricity Bill */}
                  <div>
                    <label className="block text-[11px] font-bold text-stone-600 mb-1">Electricity Bill (কারেন্ট বিল) ( বছরে ১বার )</label>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={paymentFormData.electricity}
                      onChange={(e) => setPaymentFormData({ ...paymentFormData, electricity: e.target.value })}
                      className="w-full bg-white text-xs border border-stone-200 rounded px-2 py-1.5 focus:outline-none focus:border-[#4a5d4e] font-mono font-bold"
                    />
                  </div>

                  {/* Water Bill */}
                  <div>
                    <label className="block text-[11px] font-bold text-stone-600 mb-1">Water Bill (পানি বিল) ( বছরে ১বার )</label>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={paymentFormData.water}
                      onChange={(e) => setPaymentFormData({ ...paymentFormData, water: e.target.value })}
                      className="w-full bg-white text-xs border border-stone-200 rounded px-2 py-1.5 focus:outline-none focus:border-[#4a5d4e] font-mono font-bold"
                    />
                  </div>

                  {/* Waiver/Discount */}
                  <div>
                    <label className="block text-[11px] font-bold text-[#b88c5d] mb-1">Waiver/Discount (মওকুফ) *</label>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={paymentFormData.waiver}
                      onChange={(e) => setPaymentFormData({ ...paymentFormData, waiver: e.target.value })}
                      className="w-full bg-amber-50 text-xs border border-amber-200 text-[#b88c5d] rounded px-2 py-1.5 focus:outline-none focus:border-[#b88c5d] font-mono font-bold"
                    />
                  </div>

                  {/* Received By */}
                  <div className="relative">
                    <label className="block text-[11px] font-bold text-[#4a5d4e] mb-1">Received By () *</label>
                    <button
                      type="button"
                      onClick={() => setReceivedByOpen((v) => !v)}
                      className="w-full flex items-center justify-between bg-white text-xs border border-stone-200 rounded px-2 py-1.5 focus:outline-none focus:border-[#4a5d4e] font-mono font-bold"
                    >
                      <span className={paymentFormData.receivedBy ? 'text-[#2c332d]' : 'text-stone-400'}>
                        {paymentFormData.receivedBy || 'Select admin…'}
                      </span>
                      <span className="text-stone-400 text-[10px]">▾</span>
                    </button>
                    {receivedByOpen && (
                      <div className="absolute z-20 mt-1 w-full bg-white border border-stone-200 rounded-lg shadow-lg max-h-48 overflow-y-auto">
                        {admins.length === 0 ? (
                          <p className="text-[11px] text-stone-500 p-3">No admins yet. Add one in Settings → Current Admins.</p>
                        ) : (
                          admins.map((a) => (
                            <button
                              key={a}
                              type="button"
                              onClick={() => { setPaymentFormData({ ...paymentFormData, receivedBy: a }); setReceivedByOpen(false); }}
                              className="w-full text-left px-3 py-2 text-xs hover:bg-[#f5f2ed] font-bold text-[#2c332d]"
                            >
                              {a}
                            </button>
                          ))
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* Dynamic calculations area */}
              <div className="bg-[#f5f2ed] p-5 rounded-lg border border-stone-200/60 flex flex-col md:flex-row items-center justify-between gap-4">
                <div>
                  <span className="text-[10px] text-[#4a5d4e] uppercase font-bold">Automatic Calculation</span>
                  <p className="text-xs text-stone-500 mt-1">
                    Total Payable = (Prev Due + Current Month + Exam + Transport + Elec + Water + Next Month Advance) - Waiver - Advance Paid.
                  </p>
                  <div className="text-xl font-black text-[#2c332d] mt-2 font-mono">
                    Total Payable: ৳ {calculatedPayable.toFixed(2)}
                  </div>
                </div>

                <div className="w-full md:w-1/3">
                  <label className="block text-xs font-bold text-[#2c332d] mb-1.5">Amount Paid (নগদ আদায়) *</label>
                  <div className="relative">
                    <span className="absolute left-3.5 top-2.5 text-xs text-stone-400 font-bold">৳</span>
                    <input
                      type="text"
                      inputMode="decimal"
                      required
                      placeholder="0.00"
                      value={paymentFormData.amountPaid}
                      onChange={(e) => setPaymentFormData({ ...paymentFormData, amountPaid: e.target.value })}
                      className="w-full bg-white text-sm font-bold border border-stone-300 rounded-lg pl-8 pr-3.5 py-2.5 focus:outline-none focus:border-[#4a5d4e] focus:ring-1 focus:ring-[#4a5d4e]/30 font-mono"
                    />
                  </div>
                </div>
              </div>

              {/* Actions */}
              <div className="flex justify-end gap-3 pt-4 border-t border-stone-100">
                <button
                  type="button"
                  onClick={() => {
                    setSelectedStudent(null);
                    setEditingPaymentId(null);
                    setIsCollectOpen(false);
                    setActiveSubTab('directory');
                  }}
                  className="bg-white hover:bg-stone-50 border border-stone-200 text-stone-700 text-xs px-4 py-2 rounded-lg cursor-pointer font-medium"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={!paymentFormData.receivedBy}
                  className="bg-[#4a5d4e] hover:bg-[#3d4d41] disabled:bg-[#6a7d6e] disabled:cursor-not-allowed text-white text-xs font-bold px-6 py-2.5 rounded-lg shadow-sm active:scale-95 cursor-pointer border border-[#3d4d41]"
                  title={!paymentFormData.receivedBy ? 'Select "Received By" first' : ''}
                >
                  {editingPaymentId ? 'Update Receipt & Apply Balance' : 'Confirm Aday & Generate Receipt'}
                </button>
              </div>

            </form>
          )}
        </div>
      )}

      {/* VIEW PANEL 3: CLASS-WISE OUTSTANDING DUES SUMMARY */}
      {activeSubTab === 'classes' && (
        <div className="space-y-4">
          <div className="bg-white rounded-xl border border-stone-200 shadow-sm overflow-hidden">
            <div className="p-4 bg-[#f5f2ed]/50 border-b border-stone-200/60">
              <h3 className="text-xs font-serif font-bold text-[#2c332d] uppercase">Class-wise Audit Reports</h3>
            </div>
            
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="bg-[#4a5d4e] text-stone-100 uppercase font-semibold">
                    <th className="py-3 px-4">Class</th>
                    <th className="py-3 px-4 text-center">Student Headcount</th>
                    <th className="py-3 px-4">Historical dues</th>
                    <th className="py-3 px-4">Monthly Fee Base</th>
                    <th className="py-3 px-4">Active Waivers</th>
                    <th className="py-3 px-4">Estimated Outstandings</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100">
                  {classDuesList.map((c) => (
                    <tr key={c.className} className="hover:bg-[#f5f2ed]/50">
                      <td className="py-3 px-4 font-bold text-[#2c332d]">{c.className}</td>
                      <td className="py-3 px-4 text-center font-bold font-mono text-stone-700">{c.studentCount}</td>
                      <td className="py-3 px-4 whitespace-nowrap font-mono text-stone-500">৳ {c.previousDue.toFixed(2)}</td>
                      <td className="py-3 px-4 whitespace-nowrap font-mono text-stone-700">৳ {c.currentFee.toFixed(2)}</td>
                      <td className="py-3 px-4 whitespace-nowrap font-mono text-[#b27d6d]">-৳ {c.waivers.toFixed(2)}</td>
                      <td className="py-3 px-4 whitespace-nowrap font-bold font-mono text-[#b27d6d] text-sm">
                        ৳ {c.netDue.toFixed(2)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* VIEW PANEL 4: RECEIPT HISTORY ARCHIVE */}
      {activeSubTab === 'history' && (
        <div className="space-y-4">
          <div className="bg-white rounded-xl border border-stone-200 shadow-sm overflow-hidden">
            <div className="p-4 bg-[#f5f2ed]/50 border-b border-stone-200/60">
              <div className="flex items-center justify-between gap-3">
                <h3 className="text-xs font-serif font-bold text-[#2c332d] uppercase">Aday Receipts Archive</h3>
                {!readOnly && onEditPayment && (
                  <label className="flex items-center gap-2 text-xs font-bold text-[#4a5d4e] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={showReceiptEditControls}
                      readOnly
                      onClick={(event) => {
                        event.preventDefault();
                        const now = Date.now();
                        if (now - receiptEditLastClickRef.current > 700) {
                          receiptEditClickCountRef.current = 0;
                        }
                        receiptEditLastClickRef.current = now;
                        receiptEditClickCountRef.current += 1;

                        if (receiptEditClickTimerRef.current !== null) {
                          window.clearTimeout(receiptEditClickTimerRef.current);
                        }
                        receiptEditClickTimerRef.current = window.setTimeout(() => {
                          receiptEditClickCountRef.current = 0;
                        }, 700);

                        if (receiptEditClickCountRef.current >= 3) {
                          setShowReceiptEditControls((current) => !current);
                          receiptEditClickCountRef.current = 0;
                          receiptEditLastClickRef.current = 0;
                          if (receiptEditClickTimerRef.current !== null) {
                            window.clearTimeout(receiptEditClickTimerRef.current);
                            receiptEditClickTimerRef.current = null;
                          }
                        }
                      }}
                      className="h-4 w-4 accent-[#4a5d4e]"
                      title="ইডিট মোড চালু করতে বক্সে ৩ বার ক্লিক করুন"
                    />
                    সন
                  </label>
                )}
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="bg-[#4a5d4e] text-stone-100 font-semibold uppercase">
                    <th className="py-3 px-4">Receipt No</th>
                    <th className="py-3 px-4">Date</th>
                    <th className="py-3 px-4">Student Name (ID)</th>
                    <th className="py-3 px-4">Class</th>
                    <th className="py-3 px-4">Billing Month</th>
                    <th className="py-3 px-4">Charged</th>
                    <th className="py-3 px-4">Collected (Paid)</th>
                    <th className="py-3 px-4">Received By</th>
                    <th className="py-3 px-4 text-center">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100">
                  {payments.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="py-12 text-center text-stone-500 italic">No receipts generated yet.</td>
                    </tr>
                  ) : (
                    payments.map((p) => (
                      <tr key={p.id} className="hover:bg-[#f5f2ed]/50 transition-all">
                        <td className="py-3 px-4 font-mono font-bold text-[#4a5d4e]">{p.invoiceNo}</td>
                        <td className="py-3 px-4 font-mono text-stone-500 whitespace-nowrap">{p.date}</td>
                        <td className="py-3 px-4 font-bold text-[#2c332d]">
                          {p.studentName} <span className="text-[10px] text-stone-400 font-mono">({p.studentId})</span>
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap">
                          <span className="bg-[#f5f2ed] text-[#2c332d] px-1.5 py-0.5 rounded font-bold border border-stone-200/50">{p.class}</span>
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap font-bold text-[#4a5d4e]">{p.month}</td>
                        <td className="py-3 px-4 font-mono font-bold text-stone-500">৳ {p.totalPayable.toFixed(2)}</td>
                        <td className="py-3 px-4 font-mono font-bold text-[#4a5d4e] text-sm">৳ {p.amountPaid.toFixed(2)}</td>
                        <td className="py-3 px-4 whitespace-nowrap font-mono text-[11px] font-bold text-[#4a5d4e]">{p.receivedBy || '—'}</td>
                        <td className="py-3 px-4 text-center">
                          <div className="flex items-center justify-center gap-2">
                            <button
                              onClick={async (e) => {
                                const btn = e.currentTarget as HTMLButtonElement;
                                btn.disabled = true;
                                try {
                                  const student = students.find((s) => s.id === p.studentId);
                                  await generateFeeReceiptPDF(p, { download: true, studentRoll: student?.roll, digitInputs: student?.digitInputs });
                                } finally {
                                  btn.disabled = false;
                                }
                              }}
                              className="bg-white hover:bg-[#f5f2ed] border border-stone-200 hover:border-[#4a5d4e] text-[#4a5d4e] text-[10px] font-bold px-2.5 py-1 rounded shadow-sm transition-all flex items-center gap-1 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                            >
                              <FileText className="h-3 w-3 text-[#d9c5b2]" />
                              Download
                            </button>
                            <button
                              onClick={async (e) => {
                                const btn = e.currentTarget as HTMLButtonElement;
                                btn.disabled = true;
                                try {
                                  const student = students.find((s) => s.id === p.studentId);
                                  await generateFeeReceiptPDF(p, { download: false, print: true, studentRoll: student?.roll, digitInputs: student?.digitInputs });
                                } finally {
                                  btn.disabled = false;
                                }
                              }}
                              className="bg-[#4a5d4e] hover:bg-[#3b4a3b] border border-[#4a5d4e] text-white text-[10px] font-bold px-2.5 py-1 rounded shadow-sm transition-all flex items-center gap-1 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                            >
                              <Printer className="h-3 w-3" />
                              Print
                            </button>
                            {showReceiptEditControls && onEditPayment && !readOnly && (
                              <button
                                onClick={() => handleEditReceipt(p)}
                                className="bg-blue-50 hover:bg-blue-100 text-blue-700 text-[10px] font-bold px-2.5 py-1 rounded shadow-sm transition-all border border-blue-200 flex items-center gap-1 cursor-pointer"
                                title="Edit Receipt"
                              >
                                <Edit2 className="h-3 w-3" />
                                Edit
                              </button>
                            )}
                            {onDeletePayment && !readOnly && (
                              <button
                                onClick={() => {
                                  if (window.confirm(`Delete receipt ${p.receiptNo} for ${p.studentName}? This will roll back the student's dues.`)) {
                                    onDeletePayment(p.id);
                                  }
                                }}
                                className="bg-red-50 hover:bg-red-100 text-red-600 text-[10px] font-bold px-2 py-1 rounded shadow-sm transition-all border border-red-200 flex items-center gap-1 cursor-pointer"
                                title="Delete Receipt"
                              >
                                <Trash2 className="h-3 w-3" />
                                Delete
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* VIEW PANEL 5: CLASS ATTENDANCE REPORTS */}
      {activeSubTab === 'attendance' && (
        <div className="space-y-4">
          {/* Header: month selector + monthly invoice download */}
          <div className="bg-white rounded-xl border border-stone-200 shadow-sm p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div>
              <h2 className="text-sm font-serif font-bold text-[#2c332d] flex items-center gap-2">
                <CalendarCheck className="h-4 w-4 text-[#4a5d4e]" />
                Class Attendance Reports (ক্লাস উপস্থিতি)
              </h2>
              <p className="text-[11px] text-stone-500">সব ক্লাসের উপস্থিতির রেকর্ড ও মাসিক ইনভয়েস।</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {!readOnly && (
                <button
                  onClick={() => setAbsentListOpen((open) => !open)}
                  className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-bold text-amber-800 disabled:opacity-60"
                >
                  {absentListOpen ? 'Hide Absent Students' : 'Send Absent SMS Now'}
                </button>
              )}
              <select
                value={attendanceMonth}
                onChange={(e) => setAttendanceMonth(Number(e.target.value))}
                className="border border-stone-200 rounded-lg px-2.5 py-2 text-xs font-semibold text-stone-700 bg-stone-50"
              >
                {MONTHS.map((m, i) => (
                  <option key={m} value={i}>{m}</option>
                ))}
              </select>
              <select
                value={attendanceYear}
                onChange={(e) => setAttendanceYear(Number(e.target.value))}
                className="border border-stone-200 rounded-lg px-2.5 py-2 text-xs font-semibold text-stone-700 bg-stone-50"
              >
                {Array.from(new Set([attendanceYear, new Date().getFullYear(), ...studentAttendanceRecords.map((r) => Number(r.date.slice(0, 4)))])).sort((a, b) => b - a).map((y) => (
                  <option key={y} value={y}>{y}</option>
                ))}
              </select>
              <div className="relative">
                <button
                  onClick={() => setAttendancePrintMenuOpen((open) => !open)}
                  disabled={students.length === 0}
                  className="flex items-center gap-1.5 bg-[#4a5d4e] hover:bg-[#3b4a3b] border border-[#4a5d4e] text-white text-[10px] font-bold px-2.5 py-2 rounded shadow-sm transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <Printer className="h-3 w-3" /> Print <ChevronDown className="h-3 w-3" />
                </button>
                {attendancePrintMenuOpen && (
                  <div className="absolute right-0 top-full mt-1 z-20 w-36 bg-white border border-stone-200 rounded-lg shadow-lg p-1">
                    <button onClick={() => printAttendance('absent')} className="w-full text-left px-3 py-2 rounded text-[10px] font-bold text-red-700 hover:bg-red-50">Absent Print</button>
                    <button onClick={() => printAttendance('present')} className="w-full text-left px-3 py-2 rounded text-[10px] font-bold text-emerald-700 hover:bg-emerald-50">Present Print</button>
                    <button onClick={() => printAttendance('all')} className="w-full text-left px-3 py-2 rounded text-[10px] font-bold text-stone-700 hover:bg-stone-100">All Print</button>
                  </div>
                )}
              </div>
            </div>
          </div>
          {absentSmsResult && <p role="status" className="rounded-lg border border-stone-200 bg-white p-3 text-xs text-stone-700">{absentSmsResult}</p>}
          {absentListOpen && (
            <div className="overflow-hidden rounded-xl border border-amber-200 bg-white shadow-sm">
              <div className="border-b border-amber-100 bg-amber-50 px-4 py-3">
                <h3 className="text-sm font-bold text-amber-900">আজকের অনুপস্থিত শিক্ষার্থী ({attendanceToday})</h3>
                <p className="mt-0.5 text-[10px] text-amber-700">প্রত্যেক শিক্ষার্থীর জন্য আলাদা SMS পাঠান। এই তালিকা QR হাজিরা রেকর্ড দেখে তৈরি হয়েছে।</p>
              </div>
              {absentStudentsToday.length === 0 ? (
                <p className="p-4 text-xs text-stone-500">আজকের অনুপস্থিত শিক্ষার্থী নেই।</p>
              ) : (
                <div className="divide-y divide-stone-100">
                  {absentStudentsToday.map((student, index) => (
                    <div key={student.id} className="flex items-center gap-3 px-4 py-3">
                      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-red-50 text-[10px] font-bold text-red-700">
                        {index + 1}
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-xs font-bold text-[#2c332d]">{student.name}</p>
                        <p className="text-[10px] text-stone-500">{student.class} · রোল {student.roll || '—'} · {student.contact || 'ফোন নম্বর নেই'}</p>
                      </div>
                      <button
                        type="button"
                        disabled={absentSendingId === student.id}
                        onClick={() => void sendAbsentSmsToStudent(student)}
                        className="shrink-0 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-[10px] font-bold text-amber-800 disabled:opacity-60"
                      >
                        {absentSendingId === student.id ? 'Sending…' : 'Send SMS'}
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          <div className="bg-white rounded-xl border border-stone-200 shadow-sm overflow-hidden">
            <div className="flex items-center justify-between gap-3 border-b border-stone-100 px-4 py-3">
              <div>
                <h3 className="text-sm font-bold text-[#2c332d]">QR Student Attendance (QR ছাত্র উপস্থিতি)</h3>
                <p className="text-[10px] text-stone-500">Student ID Card scan থেকে রেকর্ড করা উপস্থিতি</p>
              </div>
              {qrAttendanceLoading && <span className="text-[10px] font-bold text-stone-400">Loading…</span>}
            </div>
            {qrAttendanceError ? (
              <p role="alert" className="p-4 text-xs text-red-700">{qrAttendanceError}</p>
            ) : qrAttendanceRecords.filter((record) => record.attendance_date.startsWith(attendanceMonthPrefix)).length === 0 ? (
              <p className="p-4 text-xs text-stone-500">এই মাসের QR হাজিরা রেকর্ড নেই।</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-xs">
                  <thead className="bg-stone-50 text-stone-600">
                    <tr>
                      <th className="px-4 py-2.5 text-left">তারিখ</th>
                      <th className="px-4 py-2.5 text-left">শিক্ষার্থী</th>
                      <th className="px-4 py-2.5 text-left">ক্লাস</th>
                      <th className="px-4 py-2.5 text-left">স্ট্যাটাস</th>
                      <th className="px-4 py-2.5 text-left">আগমন</th>
                      <th className="px-4 py-2.5 text-left">প্রস্থান</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-stone-100">
                    {qrAttendanceRecords
                      .filter((record) => record.attendance_date.startsWith(attendanceMonthPrefix))
                      .sort((a, b) => b.attendance_date.localeCompare(a.attendance_date) || a.student_name.localeCompare(b.student_name))
                      .map((record) => (
                        <tr key={`${record.student_id}-${record.attendance_date}`}>
                          <td className="whitespace-nowrap px-4 py-2.5 font-mono text-stone-600">{record.attendance_date}</td>
                          <td className="px-4 py-2.5 font-bold text-[#2c332d]">{record.student_name}</td>
                          <td className="px-4 py-2.5 text-stone-600">{record.class_name}</td>
                          <td className="px-4 py-2.5">
                            <span className={`rounded-full px-2 py-1 text-[10px] font-bold ${
                              record.status === 'Present'
                                ? 'bg-emerald-100 text-emerald-700'
                                : record.status === 'Absent'
                                  ? 'bg-red-100 text-red-700'
                                  : 'bg-amber-100 text-amber-700'
                            }`}>
                              {record.status}
                            </span>
                          </td>
                          <td className="whitespace-nowrap px-4 py-2.5 text-stone-600">
                            {record.check_in_time ? new Date(record.check_in_time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '—'}
                          </td>
                          <td className="whitespace-nowrap px-4 py-2.5 text-stone-600">
                            {record.check_out_time ? new Date(record.check_out_time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '—'}
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {attendanceByClass.length === 0 ? (
            <div className="bg-white rounded-xl border border-stone-200 shadow-sm p-5">
              <p className="text-xs text-stone-500">No class attendance records have been submitted yet.</p>
            </div>
          ) : (
            attendanceByClass.map(({ className, records }) => {
              const latest = records[0];
              const total = latest.statuses.length;
              const presentCount = latest.statuses.filter((s) => s.present).length;
              const absentCount = total - presentCount;
              return (
                <div key={className} className="bg-white rounded-xl border border-stone-200 shadow-sm overflow-hidden">
                  {/* Box header — one per class, never duplicated */}
                  <div className="bg-[#4a5d4e] text-stone-100 px-4 py-3 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <CalendarCheck className="h-4 w-4 text-[#d9c5b2]" />
                      <h3 className="text-sm font-serif font-bold">{className}</h3>
                      <span className="text-[10px] bg-white/15 rounded-full px-2 py-0.5">
                        {records.length} day{records.length > 1 ? 's' : ''}
                      </span>
                    </div>
                    <div className="flex items-center gap-2 text-[11px] font-bold">
                      <span className="bg-white/15 rounded-full px-2 py-0.5">সর্বশেষ {latest.date}</span>
                      <span className="bg-emerald-500/25 text-emerald-100 rounded-full px-2 py-0.5">✓ {presentCount} হাজির</span>
                      <span className="bg-red-500/25 text-red-100 rounded-full px-2 py-0.5">✕ {absentCount} অনুপস্থিত</span>
                      <span className="bg-white/15 rounded-full px-2 py-0.5">মোট {total}</span>
                    </div>
                  </div>

                  {/* Per-date detail, all inside the one class box */}
                  <div className="divide-y divide-stone-100">
                    {records.map((rec) => (
                      <div key={rec.id} className="p-3">
                        <div className="flex items-center justify-between mb-2">
                          <p className="text-[11px] font-bold text-stone-500">📅 {rec.date} • {rec.teacherName}</p>
                          <p className="text-[10px] text-stone-400">{rec.statuses.length} students</p>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                          {rec.statuses.map((item) => (
                            <div key={item.id} className="flex items-center justify-between gap-2 rounded-lg border border-stone-200 bg-stone-50 px-2.5 py-1.5">
                              <div className="min-w-0">
                                <p className="text-xs font-bold text-[#2c332d] truncate">{item.studentName}</p>
                                {item.note && <p className="text-[10px] text-stone-500 truncate">📝 {item.note}</p>}
                              </div>
                              <div className="flex items-center gap-1 shrink-0 flex-wrap justify-end">
                                {item.present ? (
                                  <>
                                    <span className="rounded-full bg-emerald-100 text-emerald-700 px-2 py-0.5 text-[10px] font-bold">হাজির</span>
                                    {item.late && <span className="rounded-full bg-amber-100 text-amber-700 px-1.5 py-0.5 text-[10px] font-bold">Late</span>}
                                    {item.dairy && <span className="rounded-full bg-sky-100 text-sky-700 px-1.5 py-0.5 text-[10px] font-bold">Dairy</span>}
                                    {item.uniform && <span className="rounded-full bg-violet-100 text-violet-700 px-1.5 py-0.5 text-[10px] font-bold">Uniform</span>}
                                  </>
                                ) : (
                                  <>
                                    <span className="rounded-full bg-red-100 text-red-700 px-2 py-0.5 text-[10px] font-bold">অনুপস্থিত</span>
                                    {!readOnly && (
                                      <button
                                        type="button"
                                        disabled={sendingAbsenceSmsId === item.id}
                                        onClick={() => void sendAbsenceSms(item, rec.date, rec.className)}
                                        className="rounded-md border border-amber-300 bg-white px-2 py-1 text-[10px] font-bold text-amber-800 disabled:opacity-50"
                                      >
                                        {sendingAbsenceSmsId === item.id ? 'পাঠানো হচ্ছে…' : 'SMS পাঠান'}
                                      </button>
                                    )}
                                  </>
                                )}
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {/* MODAL / OVERLAY: ADD / EDIT STUDENT PROFILE */}
       {isStudentFormOpen && !readOnly && (
        <div className="fixed inset-0 bg-[#2c332d]/45 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-xl border border-stone-200 shadow-xl max-w-2xl w-full max-h-[90vh] overflow-y-auto">
            
            <div className="bg-[#4a5d4e] text-stone-100 p-4 border-b border-[#3d4d41] flex justify-between items-center">
              <h3 className="font-serif font-bold text-sm flex items-center gap-1.5">
                <UserCheck className="h-4.5 w-4.5 text-[#d9c5b2]" />
                {editingStudentId ? 'Edit Student Profile' : 'Register New Student'}
              </h3>
              <button
                onClick={() => setIsStudentFormOpen(false)}
                className="text-stone-200 hover:text-white font-bold"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleStudentSubmit} className="p-6 space-y-5">
              
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-[11px] font-bold text-stone-700 mb-1">Full Student Name *</label>
                  <input
                    type="text"
                    required
                    placeholder="Salman Al-Farsi"
                    value={studentFormData.name}
                    onChange={(e) => setStudentFormData({ ...studentFormData, name: e.target.value })}
                    className="w-full bg-stone-50 border border-stone-200 rounded-lg text-xs px-3 py-2 focus:outline-none focus:border-[#4a5d4e] focus:ring-1 focus:ring-[#4a5d4e]"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-stone-700 mb-1">Class Roll Number * (১ক, 1A, etc.)</label>
                  <input
                    type="text"
                    required
                    placeholder="১ক, 1A, 01, etc."
                    value={studentFormData.roll}
                    onChange={(e) => setStudentFormData({ ...studentFormData, roll: e.target.value })}
                    className="w-full bg-stone-50 border border-stone-200 rounded-lg text-xs px-3 py-2 focus:outline-none focus:border-[#4a5d4e] focus:ring-1 focus:ring-[#4a5d4e] font-mono"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-stone-700 mb-1">Assigned Class *</label>
                  <select
                    value={studentFormData.class}
                    onChange={(e) => setStudentFormData({ ...studentFormData, class: e.target.value })}
                    className="w-full bg-stone-50 border border-stone-200 rounded-lg text-xs px-3 py-2 focus:outline-none focus:border-[#4a5d4e] focus:ring-1 focus:ring-[#4a5d4e]"
                  >
                    {academicClasses.map((cls) => <option key={cls} value={cls}>{cls}</option>)}
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-stone-700 mb-1">Guardian Contact Phone</label>
                  <input
                    type="text"
                    placeholder="01712345678"
                    value={studentFormData.contact}
                    onChange={(e) => setStudentFormData({ ...studentFormData, contact: e.target.value })}
                    className="w-full bg-stone-50 border border-stone-200 rounded-lg text-xs px-3 py-2 focus:outline-none focus:border-[#4a5d4e] focus:ring-1 focus:ring-[#4a5d4e] font-mono"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-stone-700 mb-1">Student Profile Photo</label>
                  <label className="w-full border border-stone-200 rounded-lg px-3 py-2 text-xs text-stone-600 flex items-center justify-between cursor-pointer">
                    <span>{photoUploading ? 'Uploading photo...' : studentPhotoUrl ? 'Photo uploaded' : 'Choose profile photo'}</span>
                    <input type="file" accept="image/*" className="hidden" disabled={photoUploading} onChange={(e) => handleStudentPhotoChange(e.target.files?.[0])} />
                  </label>
                  {studentPhotoUrl && <img src={studentPhotoUrl} alt="Student profile" className="mt-2 h-14 w-14 rounded-lg object-cover border border-stone-200" />}
                  <input aria-label="Student profile image link" type="url" value={studentPhotoLink} onChange={(e) => { setStudentPhotoLink(e.target.value); setStudentPhotoUrl(e.target.value); }} className="mt-2 w-full bg-stone-50 border border-stone-200 rounded-lg text-xs px-3 py-2" />
                </div>

                {/* Parent Information (অভিভাবকের তথ্য) */}
                <div>
                  <h4 className="text-xs font-serif font-bold text-[#2c332d] uppercase border-b border-stone-100 pb-2 mb-3 mt-1">
                    Parent Information (অভিভাবকের তথ্য)
                  </h4>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-[11px] font-bold text-stone-700 mb-1">Father's Name (বাবার নাম)</label>
                      <input
                        type="text"
                        placeholder="Father's full name / carer"
                        value={studentFormData.fatherName}
                        onChange={(e) => setStudentFormData({ ...studentFormData, fatherName: e.target.value })}
                        className="w-full bg-stone-50 border border-stone-200 rounded-lg text-xs px-3 py-2 focus:outline-none focus:border-[#4a5d4e] focus:ring-1 focus:ring-[#4a5d4e]"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold text-stone-700 mb-1">Mother's Name (মায়ের নাম)</label>
                      <input
                        type="text"
                        placeholder="Mother's full name / carer"
                        value={studentFormData.motherName}
                        onChange={(e) => setStudentFormData({ ...studentFormData, motherName: e.target.value })}
                        className="w-full bg-stone-50 border border-stone-200 rounded-lg text-xs px-3 py-2 focus:outline-none focus:border-[#4a5d4e] focus:ring-1 focus:ring-[#4a5d4e]"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="block text-[11px] font-bold text-stone-700 mb-1">Additional Information (অতিরিক্ত তথ্য)</label>
                      <textarea
                        placeholder="Any extra notes about the student (address, siblings, medical notes, etc.)"
                        value={studentFormData.extraInfo}
                        onChange={(e) => setStudentFormData({ ...studentFormData, extraInfo: e.target.value })}
                        className="w-full bg-stone-50 border border-stone-200 rounded-lg text-xs px-3 py-2 focus:outline-none focus:border-[#4a5d4e] focus:ring-1 focus:ring-[#4a5d4e] h-16"
                      />
                    </div>
                  </div>
                </div>
              </div>

              {/* Default Pricing breakdowns setup */}
              <div>
                <h4 className="text-xs font-serif font-bold text-[#2c332d] uppercase border-b border-stone-100 pb-2 mb-3">
                  Default Tuition & Fee Bases
                </h4>
                
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3.5 text-xs">
                  <div>
                    <label className="block text-[10px] text-stone-500 font-bold mb-0.5">Monthly Tuition (৳)</label>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={studentFormData.currentMonthFee}
                      onChange={(e) => setStudentFormData({ ...studentFormData, currentMonthFee: e.target.value })}
                      className="w-full bg-white border border-stone-200 rounded px-2 py-1.5 focus:outline-none focus:border-[#4a5d4e] font-mono"
                    />
                  </div>

                  <div>
                    <label className="block text-[10px] text-stone-500 font-bold mb-0.5">Transport/Car (৳)</label>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={studentFormData.transport}
                      onChange={(e) => setStudentFormData({ ...studentFormData, transport: e.target.value })}
                      className="w-full bg-white border border-stone-200 rounded px-2 py-1.5 focus:outline-none focus:border-[#4a5d4e] font-mono"
                    />
                  </div>

                  <div>
                    <label className="block text-[10px] text-stone-500 font-bold mb-0.5">Electricity (৳) ( বছরে ১বার )</label>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={studentFormData.electricity}
                      onChange={(e) => setStudentFormData({ ...studentFormData, electricity: e.target.value })}
                      className="w-full bg-white border border-stone-200 rounded px-2 py-1.5 focus:outline-none focus:border-[#4a5d4e] font-mono"
                    />
                  </div>

                  <div>
                    <label className="block text-[10px] text-stone-500 font-bold mb-0.5">Water (৳) ( বছরে ১বার )</label>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={studentFormData.water}
                      onChange={(e) => setStudentFormData({ ...studentFormData, water: e.target.value })}
                      className="w-full bg-white border border-stone-200 rounded px-2 py-1.5 focus:outline-none focus:border-[#4a5d4e] font-mono"
                    />
                  </div>

                  <div>
                    <label className="block text-[10px] text-stone-500 font-bold mb-0.5">Previous Due (৳)</label>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={studentFormData.previousDue}
                      onChange={(e) => setStudentFormData({ ...studentFormData, previousDue: e.target.value })}
                      className="w-full bg-white border border-stone-200 rounded px-2 py-1.5 focus:outline-none focus:border-[#4a5d4e] font-mono"
                    />
                  </div>

                  <div>
                    <label className="block text-[10px] text-stone-500 font-bold mb-0.5">Waiver/Discount (৳)</label>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={studentFormData.waiver}
                      onChange={(e) => setStudentFormData({ ...studentFormData, waiver: e.target.value })}
                      className="w-full bg-white border border-stone-200 rounded px-2 py-1.5 focus:outline-none focus:border-[#4a5d4e] font-mono text-[#b88c5d]"
                    />
                  </div>
                </div>
              </div>

              {/* Action buttons */}
              <div className="flex justify-end gap-2.5 pt-4 border-t border-stone-100">
                <button
                  type="button"
                  onClick={() => setIsStudentFormOpen(false)}
                  className="bg-white hover:bg-stone-50 border border-stone-200 text-stone-700 text-xs px-4 py-2 rounded-lg cursor-pointer font-medium"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="bg-[#4a5d4e] hover:bg-[#3d4d41] text-white text-xs font-bold px-5 py-2 rounded-lg shadow-sm active:scale-95 cursor-pointer border border-[#3d4d41]"
                >
                  {editingStudentId ? 'Update Student Profile' : 'Register Profile'}
                </button>
              </div>

            </form>
          </div>
        </div>
      )}

    </div>

    {/* VIEW PANEL 6: OTHER OPTIONS (Other Options for Generating Due Slips) */}
    {activeSubTab === 'other' && (
      <div className="space-y-6">
        <div className="bg-white rounded-xl border border-stone-200 shadow-sm p-6">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-sm font-serif font-bold text-[#2c332d] flex items-center gap-2">
              <FileText className="h-5 w-5 text-[#4a5d4e]" />
              Due Slip Generator (বকেয়া স্লিপ প্রস্তুত)
            </h2>
            <button
              onClick={() => setIsModalOpen(true)}
              className="bg-[#4a5d4e] hover:bg-[#3d4d41] text-white text-xs font-bold px-4 py-2.5 rounded-lg shadow-sm active:scale-95 cursor-pointer border border-[#3d4d41] flex items-center gap-1.5"
            >
              <FileText className="h-4 w-4" />
              Print Students Due
            </button>
          </div>
          <p className="text-xs text-stone-600 mb-4">
            আপনাকে অবশ্যই ৮ জন শিক্ষার্থীকে এক পৃষ্ঠায় যথাযোগ্য স্লিপ তৈরি করে দেয়া হবে।<br/>
            সাবধানঃ শুধু তাদেরই বকেয়া স্লিপ প্রস্তুত করুন যাদের বকেয়া আছে !
          </p>

          {/* Loading State */}
          {isGenerating && (
            <div className="bg-white rounded-xl border border-stone-200 shadow-sm p-8">
              <div className="flex flex-col items-center justify-center space-y-4">
                <Loader2 className="h-12 w-12 text-[#4a5d4e] animate-spin" />
                <h3 className="text-sm font-bold text-[#2c332d]">Calculating dues...</h3>
                <p className="text-xs text-stone-500">Fetching student data and calculating total dues...</p>
              </div>
            </div>
          )}

          {/* Preview Screen */}
          {showPreview && !isGenerating && (
            <div className="bg-white rounded-xl border border-stone-200 shadow-sm p-6">
              <div className="sticky top-0 bg-white border-b border-stone-200 pb-4 mb-4 z-10">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-bold text-[#2c332d]">
                    Preview ({printableSlips.length} of {generatedSlips.length} selected)
                  </h3>
                  <button
                    onClick={() => setShowPreview(false)}
                    className="text-xs text-stone-500 hover:text-[#4a5d4e] cursor-pointer"
                  >
                    Back to Settings
                  </button>
                </div>
                {generationMessage && (
                  <p className="mt-2 text-xs font-semibold text-[#4a5d4e]" role="status">{generationMessage}</p>
                )}
                <label className="mt-3 flex items-center gap-2 text-xs text-stone-600 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={generatedSlips.length > 0 && printableSlips.length === generatedSlips.length}
                    onChange={(e) => setSelectedSlipIds(
                      e.target.checked ? new Set(generatedSlips.map((student) => student.id)) : new Set()
                    )}
                    className="h-4 w-4 accent-[#4a5d4e]"
                  />
                  Select all students
                </label>
                <button
                  onClick={async () => {
                    setIsPrinting(true);
                    try {
                      await document.fonts.ready;
                      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
                      window.print();
                    } catch (error) {
                      console.error('Print failed:', error);
                    } finally {
                      setIsPrinting(false);
                    }
                  }}
                  disabled={printableSlips.length === 0 || isPrinting}
                  className="mt-3 w-full bg-[#4a5d4e] hover:bg-[#3b4a3b] text-white text-xs font-bold py-2.5 rounded-lg shadow-sm active:scale-95 cursor-pointer border border-[#4a5d4e] flex items-center justify-center gap-2"
                >
                  <Printer className="h-3.5 w-3.5" />
                  Print Selected ({printableSlips.length})
                </button>
              </div>

              <div className="space-y-3">
                {generatedSlips.map((student) => {
                  const totalDue = getSlipTotalDue(student);
                  const isSelected = selectedSlipIds.has(student.id);
                  const isEditing = editingSlipId === student.id;
                  return (
                    <div key={student.id} className="flex items-center justify-between gap-3 p-3 bg-[#f5f2ed]/50 rounded-lg border border-stone-200">
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={(e) => setSelectedSlipIds((current) => {
                          const next = new Set(current);
                          if (e.target.checked) next.add(student.id);
                          else next.delete(student.id);
                          return next;
                        })}
                        aria-label={`Select due slip for ${student.name}`}
                        className="h-4 w-4 accent-[#4a5d4e] shrink-0"
                      />
                      <div className="flex-1">
                        <p className="text-xs font-bold text-[#2c332d]">{student.name}</p>
                        <p className="text-[10px] text-stone-500">Class: {student.class} | Roll: {student.roll}</p>
                      </div>
                      <div className="text-right">
                        {isEditing ? (
                          <div className="flex items-center justify-end gap-1">
                            <span className="text-xs font-bold text-[#b27d6d]">৳</span>
                            <input
                              type="text"
                              inputMode="decimal"
                              value={slipAmountDraft}
                              onChange={(e) => setSlipAmountDraft(e.target.value)}
                              aria-label={`Due amount for ${student.name}`}
                              className="w-24 rounded border border-stone-300 bg-white px-2 py-1 text-right text-xs font-mono"
                            />
                            <button
                              onClick={() => {
                                const amount = parseNumberWithBengaliSupport(slipAmountDraft.replace(/,/g, ''));
                                if (!Number.isFinite(amount) || amount < 0) {
                                  alert('Please enter a valid non-negative amount.');
                                  return;
                                }
                                setEditedSlipAmounts((current) => ({ ...current, [student.id]: amount }));
                                setEditingSlipId(null);
                              }}
                              className="rounded p-1 text-[#4a5d4e] hover:bg-stone-200"
                              title="Save amount"
                            >
                              <CheckCircle className="h-4 w-4" />
                            </button>
                            <button
                              onClick={() => setEditingSlipId(null)}
                              className="rounded p-1 text-stone-500 hover:bg-stone-200"
                              title="Cancel editing"
                            >
                              <XCircle className="h-4 w-4" />
                            </button>
                          </div>
                        ) : (
                          <div className="flex items-center justify-end gap-1">
                            <p className="text-xs font-mono font-bold text-[#b27d6d]">৳ {totalDue.toLocaleString()}</p>
                            <button
                              onClick={() => {
                                setSlipAmountDraft(String(totalDue));
                                setEditingSlipId(student.id);
                              }}
                              className="rounded p-1 text-stone-500 hover:bg-stone-200 hover:text-[#4a5d4e]"
                              title="Edit due amount"
                              aria-label={`Edit due amount for ${student.name}`}
                            >
                              <Edit2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        )}
                        <p className="text-[10px] text-stone-400">
                          Previous: ৳ {student.previousDue.toLocaleString()} |
                          Monthly: ৳ {student.currentMonthFee.toLocaleString()} |
                          Exam: ৳ {student.examFee.toLocaleString()}
                        </p>
                      </div>
                    </div>
                  );
                })}
              </div>

            </div>
          )}
            </div>
        </div>
      )}

        {/* Modal for input */}
        {isModalOpen && (
          <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
            <div className="bg-white rounded-xl p-6 w-full max-w-md mx-4">
              <h3 className="text-base font-serif font-bold text-[#2c332d] mb-4">Generate Due Slips (বকেয়া স্লিপ প্রস্তুত)</h3>
              
              <div className="space-y-4">
                <div>
                  <label className="block text-xs text-stone-600 font-bold mb-2">Deadline Date (যে তারিখের মধ্যে তাদের বকেয়া পরিশোধ করতে হবে)</label>
                  <input
                    type="date"
                    value={deadlineDate}
                    onChange={(e) => setDeadlineDate(e.target.value)}
                    className="w-full border border-stone-200 rounded-lg px-3 py-2 text-xs focus:outline-none focus:border-[#4a5d4e]"
                    placeholder="২৪/১০/২০২৬"
                  />
                </div>

                <div>
                  <label className="block text-xs text-stone-600 font-bold mb-2">Class Selection (শ্রেণী নির্বাচন করুন)</label>
                  <div className="space-y-2">
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={selectedClasses.includes('All Classes')}
                        onChange={(e) => {
                          if (e.target.checked) {
                            setSelectedClasses(['All Classes']);
                          } else {
                            setSelectedClasses([]);
                          }
                        }}
                        className="w-4 h-4 text-[#4a5d4e] border-stone-300 rounded focus:ring-[#4a5d4e]"
                      />
                      <span className="text-xs text-stone-700">All Classes (সকল শ্রেণী)</span>
                    </label>
                    {!selectedClasses.includes('All Classes') && (
                      <div className="ml-6 space-y-1 max-h-32 overflow-y-auto">
                        {academicClasses.map((cls) => (
                          <label key={cls} className="flex items-center gap-2 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={selectedClasses.includes(cls)}
                              onChange={(e) => {
                                if (e.target.checked) {
                                  setSelectedClasses([...selectedClasses, cls]);
                                } else {
                                  setSelectedClasses(selectedClasses.filter(c => c !== cls));
                                }
                              }}
                              className="w-3 h-3 text-[#4a5d4e] border-stone-300 rounded focus:ring-[#4a5d4e]"
                            />
                            <span className="text-xs text-stone-600">{cls}</span>
                          </label>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </div>

              <div className="flex justify-end gap-2 mt-6">
                <button
                  onClick={closeModal}
                  className="px-4 py-2 text-xs text-stone-600 hover:text-stone-800 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  onClick={fetchStudentsWithDues}
                  disabled={!deadlineDate || selectedClasses.length === 0}
                  className="bg-[#4a5d4e] hover:bg-[#3d4d41] text-white text-xs font-bold px-4 py-2 rounded-lg shadow-sm active:scale-95 cursor-pointer border border-[#3d4d41] disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-1.5"
                >
                  <Loader2 className={`h-3.5 w-3.5 ${isGenerating ? 'animate-spin' : ''}`} />
                  Generate Due Slips (প্রস্তুত করুন)
                </button>
              </div>
            </div>
          </div>
        )}

    {guardAction && (
      <PasswordConfirmModal
        isOpen={true}
        onClose={() => setGuardAction(null)}
        onConfirm={guardAction.onConfirm}
        actionLabel={guardAction.label}
      />
    )}
    {typeof document !== 'undefined' && createPortal(
      <div id="attendance-print-container" aria-hidden="true">
        <header className="attendance-print-header">
          <img src={logo2} alt="Samdania Madrasah logo" />
          <div className="attendance-print-institution">
            <h1>সামদানীয়া তা'লীমুল ইসলাম মাদ্রাসা</h1>
            <p>المدرسة الصمدانية للتعليم الإسلامي بالغلا جيبة</p>
            <span>Pir Badrul Islam Samdani Complex, Khankah-e-Furfura Sharif, Darul Aman, Word 02, Golachipa, Patuakhali.</span>
          </div>
          <div className="attendance-print-contact">
            <strong>মোবাইল: +8801792776433</strong>
            <span>পীর বদরুল ইসলাম সামদানী কমপ্লেক্স<br />গলাচিপা, পটুয়াখালী</span>
          </div>
        </header>
        <div className="attendance-print-title">Class Attendance - {attendancePrintMode === 'absent' ? 'Absent' : attendancePrintMode === 'present' ? 'Present' : 'All'} Students · {MONTHS[attendanceMonth]} {attendanceYear}</div>
        <div className="attendance-print-list">
          {attendancePrintRows.map((student) => (
            <div className="attendance-print-row" key={student.id}>
              <strong>{student.name}</strong><span>Class: {student.class}</span><span>Roll: {student.roll}</span><span>Phone: {student.contact || '—'}</span><span className={student.present ? 'attendance-present' : 'attendance-absent'}>{student.present ? 'Present' : 'Absent'}</span>
            </div>
          ))}
          {attendancePrintRows.length === 0 && <p>No students found for this attendance filter.</p>}
        </div>
      </div>,
      document.body
    )}
    {typeof document !== 'undefined' && createPortal(
      <div id="print-slips-container" aria-hidden="true">
        {Array.from({ length: Math.ceil(printableSlips.length / 6) }, (_, pageIndex) => (
          <div className="a4-page-wrapper" key={`slip-page-${pageIndex}`}>
            {printableSlips.slice(pageIndex * 6, pageIndex * 6 + 6).map((student) => {
              const finalTotalDue = getSlipTotalDue(student);
              return (
                <div className="due-slip" key={student.id}>
                  <div style={{ textAlign: 'center', lineHeight: 1.4, marginBottom: 2 }}>
                    <p style={{ color: '#006400', fontWeight: 'bold', fontSize: 12, margin: 0 }}>
                      الْمَدْرَسَةُ الصَّمَدَانِيَّةُ لِلتَّعْلِيمِ الْإِسْلَامِيِّ بِغَلَا جِيبَة
                    </p>
                    <h2 style={{ color: '#006400', fontWeight: 'bold', fontSize: 12, margin: '1px 0' }}>
                      সামদানীয়া তা'লীমুল ইসলাম মাদ্রাসা, গলাচিপা
                    </h2>
                    <p style={{ color: '#0000CD', fontSize: 12, margin: '1px 0' }}>
                      নূরানী ও ইবতেদায়ী বিভাগ (আবাসিক-অনাবাসিক) হিফজ বিভাগ (আবাসিক) নাজেরা বিভাগ (আবাসিক)
                    </p>
                    <p style={{ color: '#000', fontSize: 12, margin: 0 }}>
                      (পীর বদরুল ইসলাম সামদানী কমপ্লেক্স) খানকায়ে ফুরফুরা শরীফ, দারুল আমান, ০২নং ওয়ার্ড, গলাচিপা, পটুয়াখালী। স্থাপিতঃ ২০০৬ খ্রিঃ।
                    </p>
                  </div>
                  <table className="due-slip-table" style={{ width: '100%', borderCollapse: 'collapse', border: '1px solid black', fontSize: 12 }}>
                    <tbody>
                      <tr>
                        <td><strong>নাম:</strong> {student.name}</td>
                        <td><strong>শ্রেণি:</strong> {student.class}</td>
                        <td><strong>রোল:</strong> {student.roll}</td>
                      </tr>
                      <tr>
                        {[
                          ['পূর্ব বকেয়া', student.previousDue],
                          ['গাড়ি', student.transport],
                          ['বর্তমান মাস', student.currentMonthFee],
                          ['পরীক্ষা ফি', student.examFee],
                        ].map(([label, amount]) => (
                          <td key={label}>
                            <strong>{label}:</strong>{' '}
                            {Number(amount) > 0 ? Number(amount).toLocaleString('bn-BD') : ''}
                          </td>
                        ))}
                        <td><strong>সর্বমোট:</strong> {finalTotalDue.toLocaleString('bn-BD')}</td>
                      </tr>
                    </tbody>
                  </table>
                  <div className="due-slip-footer-block">
                    <p style={{ fontSize: 12, lineHeight: 1.15, margin: '2px 0' }}>
                      আগামি {formatBanglaDeadlineDate(deadlineDate)} তারিখের মধ্যে আপনার বকেয়া {finalTotalDue.toLocaleString('bn-BD')} টাকা পরিশোধ করুন।
                    </p>
                    <div style={{ textAlign: 'right', paddingRight: 20, fontSize: 12, lineHeight: 1.1 }}>
                      অধ্যক্ষ
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        ))}
      </div>,
      document.body
    )}
    {idCardPickerOpen && (
      <div className="fixed inset-0 z-[85] flex items-center justify-center bg-black/60 p-4">
        <section role="dialog" aria-modal="true" aria-label="Select student for ID card" className="w-full max-w-md rounded-2xl bg-white p-5 shadow-2xl">
          <div className="mb-4 flex items-center justify-between gap-3">
            <div>
              <h2 className="font-serif text-lg font-bold text-[#2c332d]">Student ID Card</h2>
              <p className="text-xs text-stone-500">Choose a student to view or print their card.</p>
            </div>
            <button type="button" onClick={() => setIdCardPickerOpen(false)} className="text-xs font-bold text-stone-500">Close</button>
          </div>
          <input
            type="search"
            autoFocus
            value={idCardPickerSearch}
            onChange={(event) => setIdCardPickerSearch(event.target.value)}
            placeholder="Search student by name, ID, class or roll..."
            className="mb-3 w-full rounded-lg border border-stone-200 px-3 py-2 text-sm outline-none focus:border-[#4a5d4e]"
          />
          <div className="max-h-72 overflow-y-auto rounded-lg border border-stone-100">
            {students
              .filter((student) => `${student.name} ${student.id} ${student.class} ${student.roll}`.toLowerCase().includes(idCardPickerSearch.trim().toLowerCase()))
              .slice(0, 100)
              .map((student) => (
                <button
                  type="button"
                  key={student.id}
                  onClick={() => { setIdCardPickerOpen(false); setIdCardStudent(student); }}
                  className="flex w-full items-center justify-between border-b border-stone-100 px-3 py-2.5 text-left text-xs last:border-0 hover:bg-emerald-50"
                >
                  <span className="font-bold text-[#2c332d]">{student.name}</span>
                  <span className="text-stone-500">{student.class} · {student.roll} · {student.id}</span>
                </button>
              ))}
            {students.filter((student) => `${student.name} ${student.id} ${student.class} ${student.roll}`.toLowerCase().includes(idCardPickerSearch.trim().toLowerCase())).length === 0 && (
              <p className="p-4 text-center text-xs text-stone-500">No matching students found.</p>
            )}
          </div>
        </section>
      </div>
    )}
    {idCardStudent && (
      <div className="fixed inset-0 z-[90] flex items-center justify-center bg-black/60 p-4">
        <section role="dialog" aria-modal="true" aria-label="Student ID card" className="w-full max-w-lg rounded-2xl bg-white p-5 shadow-2xl" style={{ fontFamily: "'SolaimanLipi', 'Kalpurush', sans-serif" }}>
          <div className="mb-4 flex items-start justify-between">
            <div>
              <h2 className="font-serif text-lg font-bold text-[#2c332d]">Student ID Card</h2>
              <p className="text-xs text-stone-500">QR contains the unique student ID: {idCardStudent.id}</p>
            </div>
            <button onClick={() => setIdCardStudent(null)} className="text-xs font-bold text-stone-500">Close</button>
          </div>
          {idCardQrError && <p role="alert" className="mb-3 text-xs text-red-700">{idCardQrError}</p>}
          <div className="grid grid-cols-2 gap-3">
            <article className="relative aspect-[320/510] overflow-hidden rounded-xl bg-white shadow-sm">
              <img src={idCardFrontTemplate} alt="" className="absolute inset-0 h-full w-full object-fill" />
              <div className="absolute left-1/2 top-[20.5%] z-10 aspect-square w-[44.5%] -translate-x-1/2 overflow-hidden rounded-full bg-white [clip-path:circle(50%)]">
                {(idCardStudent.photoUrl || idCardStudent.photo_url) ? (
                  <img src={idCardStudent.photoUrl || idCardStudent.photo_url} alt="" className="h-full w-full object-cover object-top" />
                ) : null}
              </div>
              <div className="absolute left-[5%] top-[56%] z-10 w-[90%] overflow-hidden text-ellipsis whitespace-nowrap text-center text-[15px] font-black leading-tight text-[#17251a]">
                নাম: {idCardStudent.name}
              </div>
              <div className="absolute left-[10%] top-[63%] z-10 w-[80%] px-0 py-0 text-[12.5px] leading-[1.55] font-semibold text-[#17251a]">
                <p>শিক্ষার্থী আইডি: {idCardStudent.id}</p>
                <p>শ্রেণি: {idCardStudent.class}</p>
                <p>রোল: {idCardStudent.roll}</p>
                <p>পিতা: {idCardStudent.fatherName || '—'}</p>
                <p>মাতা: {idCardStudent.motherName || '—'}</p>
                <p>মোবাইল: {idCardStudent.contact || '—'}</p>
              </div>
            </article>
            <article className="relative aspect-[320/510] overflow-hidden rounded-xl bg-white shadow-sm">
              <img src={idCardBackTemplate} alt="" className="absolute inset-0 h-full w-full object-fill" />
              <div className="absolute left-1/2 top-[64.5%] z-10 aspect-square w-[31%] -translate-x-1/2 overflow-hidden bg-white p-1">
                {idCardQr ? <img src={idCardQr} alt={`QR code for ${idCardStudent.id}`} className="h-full w-full" /> : <div className="h-full w-full animate-pulse rounded-full bg-stone-100" />}
              </div>
            </article>
          </div>
          <button
            onClick={printStudentIdCard}
            disabled={!idCardQr}
            className="mt-4 w-full rounded-lg bg-[#4a5d4e] px-4 py-2.5 text-sm font-bold text-white disabled:opacity-50"
          >
            Print ID Card
          </button>
        </section>
      </div>
    )}
    </>
  );
}
