import React, { useState } from 'react';
import { ArrowLeft, Eye, EyeOff, Lock, Loader2, ScanLine } from 'lucide-react';
import logo2 from '../assets/images/logo2.png';
import { verifyAdminPassword } from '../lib/auth';

interface OfficeAttendanceGateProps {
  onSuccess: () => void;
  onBack: () => void;
}

export default function OfficeAttendanceGate({ onSuccess, onBack }: OfficeAttendanceGateProps) {
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError('');
    if (!password.trim()) {
      setError('অফিস এট্টেনডেন্স পাসওয়ার্ড দিন।');
      return;
    }
    setLoading(true);
    try {
      if (await verifyAdminPassword(password)) {
        onSuccess();
      } else {
        setError('ভুল পাসওয়ার্ড। আবার চেষ্টা করুন।');
      }
    } catch {
      setError('পাসওয়ার্ড যাচাই করা যায়নি। আবার চেষ্টা করুন।');
    } finally {
      setLoading(false);
    }
  };

  return (
    <main className="min-h-screen w-full flex flex-col items-center justify-center bg-gradient-to-br from-[#2c332d] via-[#3d4d41] to-[#4a5d4e] px-4 py-8">
      <div className="w-full max-w-sm">
        <button
          type="button"
          onClick={onBack}
          className="mb-4 flex items-center gap-1.5 text-xs text-stone-200/80 hover:text-white"
        >
          <ArrowLeft className="h-4 w-4" /> Back
        </button>
        <form onSubmit={submit} className="overflow-hidden rounded-2xl border border-stone-200 bg-white shadow-2xl">
          <div className="bg-[#4a5d4e] px-5 py-5 text-center text-white">
            <img src={logo2} alt="Samdania Madrasah Logo" className="mx-auto mb-3 h-14 w-14 object-contain" />
            <div className="mx-auto mb-2 flex h-9 w-9 items-center justify-center rounded-full bg-white/10">
              <ScanLine className="h-5 w-5 text-[#d9c5b2]" />
            </div>
            <h1 className="text-lg font-serif font-bold">অফিস এট্টেনডেন্স</h1>
            <p className="mt-1 text-[11px] text-stone-200/80">Office Attendance · Password Protected</p>
          </div>
          <div className="space-y-4 p-5">
            <label className="block text-[11px] font-bold text-stone-700">
              পাসওয়ার্ড
              <span className="relative mt-1 block">
                <Lock className="absolute left-3 top-2.5 h-4 w-4 text-stone-400" />
                <input
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  autoFocus
                  autoComplete="current-password"
                  placeholder="অফিস পাসওয়ার্ড"
                  className="w-full rounded-lg border border-stone-200 bg-stone-50 py-2.5 pl-9 pr-10 text-sm focus:border-[#4a5d4e] focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((visible) => !visible)}
                  className="absolute right-2.5 top-2.5 text-stone-400 hover:text-stone-600"
                  aria-label={showPassword ? 'পাসওয়ার্ড লুকান' : 'পাসওয়ার্ড দেখান'}
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </span>
            </label>
            {error && (
              <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs font-semibold text-red-700">
                {error}
              </p>
            )}
            <button
              type="submit"
              disabled={loading}
              className="flex w-full items-center justify-center gap-2 rounded-lg border border-[#3d4d41] bg-[#4a5d4e] px-4 py-3 text-sm font-bold text-white shadow active:scale-[0.98] disabled:opacity-70"
            >
              {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <ScanLine className="h-4 w-4" />}
              {loading ? 'যাচাই করা হচ্ছে...' : 'Attendance Scanner খুলুন'}
            </button>
          </div>
        </form>
      </div>
    </main>
  );
}
