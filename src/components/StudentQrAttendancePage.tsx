import React, { useEffect, useState } from 'react';
import { ArrowLeft, CheckCircle2, Clock3, LogOut, UserRound, XCircle } from 'lucide-react';
import type { TeacherAccount, StaffAccount } from '../types';
import QrScanner from './QrScanner';
import { playBeep, formatAttendanceTime, type AttendanceScanResult } from '../lib/attendance';

type AttendanceReply = {
  status: 'checked_in' | 'waiting' | 'checked_out' | 'already_checked_out' | 'wrong_time';
  checkInTime: string | null;
  checkOutTime: string | null;
  smsError: string | null;
  student: { id: string; name: string; className: string; photoUrl: string };
};

type PortalUser = {
  id: string;
  email: string;
  password: string;
  fullName: string;
};

interface StudentQrAttendancePageProps {
  account: TeacherAccount | StaffAccount;
  accountType: 'teacher' | 'staff';
  onBack: () => void;
  onOwnAttendanceScan?: (raw: string) => AttendanceScanResult;
  onTeacherAttendanceScan?: (raw: string) => AttendanceScanResult | null;
}

export default function StudentQrAttendancePage({ account, accountType, onBack, onOwnAttendanceScan, onTeacherAttendanceScan }: StudentQrAttendancePageProps) {
  const [cameraOpen, setCameraOpen] = useState(true);
  const [scanKey, setScanKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [reply, setReply] = useState<AttendanceReply | null>(null);
  const [ownAttendanceResult, setOwnAttendanceResult] = useState<AttendanceScanResult | null>(null);
  const [error, setError] = useState('');
  const portalUser: PortalUser = {
    id: account.id,
    email: account.email,
    password: account.password,
    fullName: 'fullName' in account ? account.fullName : '',
  };

  const handleScan = async (raw: string) => {
    if (busy) return;
    setBusy(true);
    setError('');
    setReply(null);
    setOwnAttendanceResult(null);
    playBeep();
    if (raw.trim() === portalUser.id && onOwnAttendanceScan) {
      const result = onOwnAttendanceScan(raw);
      setOwnAttendanceResult(result);
      setCameraOpen(false);
      setBusy(false);
      return;
    }
    if (onTeacherAttendanceScan) {
      const teacherResult = onTeacherAttendanceScan(raw);
      if (teacherResult) {
        setOwnAttendanceResult(teacherResult);
        setCameraOpen(false);
        setBusy(false);
        return;
      }
    }
    try {
      const response = await fetch('/api/attendance', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
        body: JSON.stringify({
          accountType,
          accountId: portalUser.id,
          email: portalUser.email,
          password: portalUser.password,
          studentId: raw.trim(),
        }),
      });
      const result = await response.json() as AttendanceReply | { message?: string };
      if (!response.ok) throw new Error('message' in result && result.message ? result.message : 'Attendance could not be recorded.');
      setReply(result as AttendanceReply);
      setCameraOpen(false);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'Attendance request failed. Please try again.');
      setCameraOpen(false);
    } finally {
      setBusy(false);
    }
  };

  const beginNextScan = () => {
    setReply(null);
    setError('');
    setScanKey((key) => key + 1);
    setCameraOpen(true);
  };

  useEffect(() => {
    if (!reply && !ownAttendanceResult) return;
    const timer = window.setTimeout(() => {
      setReply(null);
      setOwnAttendanceResult(null);
      setError('');
      setScanKey((key) => key + 1);
      setCameraOpen(true);
    }, 1800);
    return () => window.clearTimeout(timer);
  }, [reply, ownAttendanceResult]);

  const statusLabels = {
    checked_in: 'Checked In · উপস্থিত',
    waiting: 'হাজিরা ইতিমধ্যে কাউন্ট হয়েছে',
    checked_out: 'Checked Out · ছুটি',
    already_checked_out: 'Already Checked Out Today',
    wrong_time: 'আপনি সঠিক সময়ে আসুন',
  };
  const statusStyle = reply?.status === 'checked_in' || reply?.status === 'checked_out'
    ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
    : 'border-amber-200 bg-amber-50 text-amber-800';

  return (
    <main className="min-h-screen bg-[#f8f7f4] px-4 py-5 sm:px-6">
      <div className="mx-auto max-w-lg">
        <header className="mb-5 flex items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-serif font-bold text-[#2c332d]">Unified Attendance Scanner</h1>
            <p className="text-xs text-stone-500">শিক্ষক ও শিক্ষার্থী উপস্থিতি · {portalUser.fullName}</p>
          </div>
          <button onClick={onBack} className="flex items-center gap-1 rounded-lg border border-stone-200 bg-white px-3 py-2 text-xs font-bold text-stone-600">
            <ArrowLeft className="h-4 w-4" /> Back
          </button>
        </header>

        {cameraOpen && !busy && (
          <QrScanner key={scanKey} onResult={handleScan} onClose={() => { setCameraOpen(false); setError('Scanner was closed.'); }} />
        )}

        {busy && (
          <div role="status" className="rounded-xl border border-stone-200 bg-white p-5 text-center text-sm font-semibold text-stone-600">
            Recording attendance…
          </div>
        )}

        {ownAttendanceResult && (
          <section aria-live="polite" className="overflow-hidden rounded-2xl border border-stone-200 bg-white shadow-sm">
            <div className={`flex items-center gap-3 border-b p-4 ${
              ownAttendanceResult.status === 'arrived' || ownAttendanceResult.status === 'departed'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                : 'border-amber-200 bg-amber-50 text-amber-800'
            }`}>
              {ownAttendanceResult.status === 'arrived' ? <CheckCircle2 className="h-6 w-6 shrink-0" /> :
                ownAttendanceResult.status === 'departed' ? <LogOut className="h-6 w-6 shrink-0" /> :
                  <Clock3 className="h-6 w-6 shrink-0" />}
              <p className="text-sm font-bold">
                {ownAttendanceResult.status === 'arrived'
                  ? 'শিক্ষক উপস্থিতি — আগমন'
                  : ownAttendanceResult.status === 'departed'
                    ? 'শিক্ষক উপস্থিতি — প্রস্থান'
                    : ownAttendanceResult.status === 'wrongtime'
                      ? 'আপনি সঠিক সময়ে আসুন'
                      : ownAttendanceResult.status === 'onleave'
                        ? 'এই শিক্ষক আজ ছুটিতে আছেন'
                        : ownAttendanceResult.status === 'already'
                          ? 'শিক্ষক উপস্থিতি ইতিমধ্যে রেকর্ড হয়েছে'
                          : 'শিক্ষক উপস্থিতি যাচাই করা যায়নি'}
              </p>
            </div>
          </section>
        )}

        {reply && (
          <section aria-live="polite" className="overflow-hidden rounded-2xl border border-stone-200 bg-white shadow-sm">
            <div className={`flex items-center gap-3 border-b p-4 ${statusStyle}`}>
              {reply.status === 'checked_in' ? <CheckCircle2 className="h-6 w-6 shrink-0" /> :
                reply.status === 'checked_out' ? <LogOut className="h-6 w-6 shrink-0" /> :
                  <Clock3 className="h-6 w-6 shrink-0" />}
              <p className="text-sm font-bold">{statusLabels[reply.status]}</p>
            </div>
            <div className="flex items-center gap-4 p-5">
              {reply.student.photoUrl ? (
                <img src={reply.student.photoUrl} alt="" className="h-20 w-20 rounded-xl object-cover" />
              ) : (
                <div className="flex h-20 w-20 items-center justify-center rounded-xl bg-stone-100 text-stone-400"><UserRound className="h-8 w-8" /></div>
              )}
              <div>
                <h2 className="text-lg font-bold text-[#2c332d]">{reply.student.name}</h2>
                <p className="text-sm text-stone-600">{reply.student.className} · ID {reply.student.id}</p>
                {reply.status === 'checked_in' && reply.checkInTime && <p className="mt-1 text-xs text-stone-500">Check-in: {formatAttendanceTime(reply.checkInTime)}</p>}
                {reply.status === 'checked_out' && reply.checkOutTime && <p className="mt-1 text-xs text-stone-500">Check-out: {formatAttendanceTime(reply.checkOutTime)}</p>}
              </div>
            </div>
                {(reply.status === 'checked_in' || reply.status === 'checked_out') && !reply.smsError && (
                  <p role="status" className="mx-5 mb-4 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs font-semibold text-emerald-800">
                    Attendance saved. Guardian SMS sent automatically.
                  </p>
                )}
                {reply.smsError && <p role="alert" className="mx-5 mb-4 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">Attendance saved. SMS was not confirmed: {reply.smsError}</p>}
            <div className="p-5 pt-0">
              <button onClick={beginNextScan} className="w-full rounded-xl bg-[#4a5d4e] px-4 py-3 text-sm font-bold text-white">Ready for Next Scan</button>
            </div>
          </section>
        )}

        {error && (
          <section role="alert" className="rounded-2xl border border-red-200 bg-red-50 p-5 text-red-800">
            <div className="mb-2 flex items-center gap-2 font-bold"><XCircle className="h-5 w-5" /> Scan failed</div>
            <p className="text-sm">{error}</p>
            <button onClick={beginNextScan} className="mt-4 w-full rounded-xl bg-red-700 px-4 py-3 text-sm font-bold text-white">Try Again</button>
          </section>
        )}
      </div>
    </main>
  );
}
