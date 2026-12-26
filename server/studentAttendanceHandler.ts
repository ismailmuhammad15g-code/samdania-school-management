import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { sendTrustedSchoolSms } from './smsHandler.js';

type StoredStudent = {
  id?: string;
  name?: string;
  class?: string;
  contact?: string;
  photoUrl?: string;
  photo_url?: string;
  enrollmentStatus?: string;
};

type PortalAccount = {
  id?: string;
  email?: string;
  password?: string;
  registered?: boolean;
  status?: string;
  fullName?: string;
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Cache-Control': 'no-store',
      'Content-Type': 'application/json; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

function env(name: string): string | undefined {
  return process.env[name]?.trim() || undefined;
}

function supabaseClient(): SupabaseClient {
  const url = env('SUPABASE_URL') ?? env('VITE_SUPABASE_URL');
  const key = env('SUPABASE_SERVICE_ROLE_KEY') ?? env('SUPABASE_ANON_KEY') ?? env('VITE_SUPABASE_ANON_KEY');
  if (!url || !key) throw new Error('Set SUPABASE_URL and SUPABASE_ANON_KEY or SUPABASE_SERVICE_ROLE_KEY on the server.');
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

async function readKv<T>(client: SupabaseClient, key: string, fallback: T): Promise<T> {
  const { data, error } = await client.from('kv_store').select('value').eq('key', key).maybeSingle();
  if (error) throw new Error(`Could not load ${key} from Supabase: ${error.message}`);
  if (!data?.value) return fallback;
  try {
    return JSON.parse(data.value) as T;
  } catch {
    throw new Error(`Supabase key ${key} contains invalid JSON.`);
  }
}

function bangladeshDate(date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Dhaka',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((item) => item.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}

function bangladeshTime(date = new Date()): string {
  return new Intl.DateTimeFormat('bn-BD', {
    timeZone: 'Asia/Dhaka',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(date);
}

function dhakaMinutes(date = new Date()): number {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Dhaka',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const hour = Number(parts.find((part) => part.type === 'hour')?.value || '0');
  const minute = Number(parts.find((part) => part.type === 'minute')?.value || '0');
  return hour * 60 + minute;
}

function parseAttendanceTime(value: unknown, fallback: string): number {
  const time = typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value) ? value : fallback;
  const [hour, minute] = time.split(':').map(Number);
  return hour * 60 + minute;
}

function isWithinAttendanceWindow(scannedAt: Date, targetTime: string, toleranceMinutes = 15): boolean {
  const targetMinutes = parseAttendanceTime(targetTime, targetTime);
  return Math.abs(dhakaMinutes(scannedAt) - targetMinutes) <= toleranceMinutes;
}

function validMobileContact(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isActiveStudent(student: StoredStudent): boolean {
  return student.enrollmentStatus !== 'left' && student.enrollmentStatus !== 'transferred';
}

async function verifyPortalAccount(
  client: SupabaseClient,
  input: Record<string, unknown>,
): Promise<boolean> {
  const kind = input.accountType;
  if (kind !== 'teacher' && kind !== 'staff') return false;
  if (typeof input.accountId !== 'string' || typeof input.email !== 'string' || typeof input.password !== 'string') return false;
  const accountId = input.accountId;
  const email = input.email;
  const password = input.password;

  const key = kind === 'teacher' ? 'samdani_teacher_accounts' : 'samdani_staff_accounts';
  const accounts = await readKv<PortalAccount[]>(client, key, []);
  const account = accounts.find((item) =>
    item.id === accountId &&
    item.email?.toLowerCase() === email.toLowerCase() &&
    item.password === password
  );
  if (!account) return false;
  const status = account.status || (kind === 'teacher' && account.registered ? 'verified' : undefined);
  return kind === 'teacher'
    ? account.registered === true && status === 'verified'
    : status === 'approved' || (status === undefined && await readKv<Array<{ role?: string; email?: string }>>(client, 'samdani_teachers_staff', [])
      .then((roster) => roster.some((record) =>
        record.role === 'Staff' && record.email?.toLowerCase() === email.toLowerCase()
      )));
}

async function recordScan(request: Request, client: SupabaseClient): Promise<Response> {
  let input: Record<string, unknown>;
  try {
    input = await request.json() as Record<string, unknown>;
  } catch {
    return json({ message: 'Attendance request must be valid JSON.' }, 400);
  }

  if (!await verifyPortalAccount(client, input)) {
    return json({ message: 'Only an approved, signed-in teacher or staff member may scan student attendance.' }, 401);
  }
  if (typeof input.studentId !== 'string' || !input.studentId.trim()) {
    return json({ message: 'The scanned QR code does not contain a student ID.' }, 400);
  }

  const students = await readKv<StoredStudent[]>(client, 'samdani_students', []);
  const student = students.find((item) => item.id === input.studentId);
  if (!student || !isActiveStudent(student)) return json({ message: 'Student was not found or is no longer active.' }, 404);
  const scannedAt = new Date();
  let policy: { studentArrivalTime?: string; studentDepartureTime?: string } = {};
  try {
    policy = await readKv<{ studentArrivalTime?: string; studentDepartureTime?: string }>(
      client,
      'samdani_attendance_policy',
      {},
    );
  } catch {
    policy = {};
  }
  const attendanceDate = bangladeshDate(scannedAt);
  let existing: { check_in_time?: string | null; check_out_time?: string | null } | null = null;
  try {
    const result = await client
      .from('student_attendance')
      .select('check_in_time,check_out_time')
      .eq('student_id', student.id)
      .eq('attendance_date', attendanceDate)
      .maybeSingle();
    existing = result.data as typeof existing;
  } catch {
    existing = null;
  }
  const isDeparture = Boolean(existing?.check_in_time && !existing?.check_out_time);
  const targetTime = isDeparture
    ? (typeof policy.studentDepartureTime === 'string' ? policy.studentDepartureTime : '14:00')
    : (typeof policy.studentArrivalTime === 'string' ? policy.studentArrivalTime : '08:00');
  if (!isWithinAttendanceWindow(scannedAt, targetTime, 15)) {
    return json({ status: 'wrong_time', message: 'আপনি সঠিক সময়ে আসুন' }, 422);
  }

  const { data, error } = await client.rpc('record_student_attendance_scan', {
    p_student_id: student.id,
    p_attendance_date: bangladeshDate(scannedAt),
    p_student_name: student.name || '',
    p_class_name: student.class || '',
    p_scanned_at: scannedAt.toISOString(),
  });
  if (error) throw new Error(`Could not record attendance: ${error.message}`);
  const result = Array.isArray(data) ? data[0] : data;
  if (!result?.scan_status) throw new Error('Attendance database returned an incomplete scan result.');

  let smsError: string | null = null;
  if (result.send_sms === true) {
    if (!validMobileContact(student.contact)) {
      smsError = 'Guardian phone number is missing or invalid; attendance was saved but SMS was not sent.';
    } else {
      const message = result.scan_status === 'checked_in'
        ? `আসসালামু আলাইকুম, আপনার সন্তান ${student.name || ''} আজ ${bangladeshTime(scannedAt)}-এ মাদ্রাসায় উপস্থিত হয়েছে।\nসামদানিয়া তালিমূল ইসলাম মাদ্রাসা`
        : `আসসালামু আলাইকুম, আপনার সন্তান ${student.name || ''} আজ ${bangladeshTime(scannedAt)}-এ মাদ্রাসা থেকে ছুটি নিয়ে বের হয়েছে।\nসামদানিয়া তালিমূল ইসলাম মাদ্রাসা`;
      try {
        await sendTrustedSchoolSms(student.contact, message);
      } catch (error) {
        smsError = error instanceof Error ? error.message : 'SMS provider did not confirm the message.';
      }
    }
  }

  return json({
    status: result.scan_status,
    checkInTime: result.recorded_check_in,
    checkOutTime: result.recorded_check_out,
    smsError,
    student: {
      id: student.id,
      name: student.name || '',
      className: student.class || '',
      photoUrl: student.photoUrl || student.photo_url || '',
    },
  });
}

async function authorizeAdmin(request: Request): Promise<boolean> {
  const token = request.headers.get('authorization')?.match(/^Bearer\s+(.+)$/i)?.[1];
  const url = env('SUPABASE_URL') ?? env('VITE_SUPABASE_URL');
  const anonKey = env('SUPABASE_ANON_KEY') ?? env('VITE_SUPABASE_ANON_KEY');
  if (!token || !url || !anonKey) return false;
  const response = await fetch(`${url.replace(/\/+$/, '')}/auth/v1/user`, {
    headers: { apikey: anonKey, Authorization: `Bearer ${token}` },
    cache: 'no-store',
    signal: AbortSignal.timeout(8_000),
  });
  if (!response.ok) return false;
  const user = await response.json() as { app_metadata?: Record<string, unknown> };
  return user.app_metadata?.main_madrasah_admin === true;
}

async function processAbsences(client: SupabaseClient, scheduled: boolean): Promise<Response> {
  const date = bangladeshDate();
  const { data: shouldRun, error: runError } = await client.rpc('begin_student_absence_run', {
    p_attendance_date: date,
  });
  if (runError) throw new Error(`Could not start the daily absence run: ${runError.message}`);
  if (scheduled && shouldRun !== true) return json({ date, claimed: 0, sent: 0, errors: [], skipped: true });

  const students = await readKv<StoredStudent[]>(client, 'samdani_students', []);
  let claimed = 0;
  let sent = 0;
  const errors: string[] = [];
  const activeStudents = students.filter((student): student is StoredStudent & { id: string } =>
    Boolean(student.id) && isActiveStudent(student)
  );

  for (let offset = 0; offset < activeStudents.length; offset += 5) {
    await Promise.all(activeStudents.slice(offset, offset + 5).map(async (student) => {
      const { data, error } = await client.rpc('claim_student_absence', {
        p_student_id: student.id,
        p_attendance_date: date,
        p_student_name: student.name || '',
        p_class_name: student.class || '',
      });
      if (error) throw new Error(`Could not mark ${student.id} absent: ${error.message}`);
      if (data !== true) return;

      claimed += 1;
      if (!validMobileContact(student.contact)) {
        errors.push(`${student.name || student.id}: guardian phone number is missing.`);
        return;
      }
      const message = `আসসালামু আলাইকুম, আপনার সন্তান ${student.name || ''} আজ এখনো মাদ্রাসায় উপস্থিত হয়নি।\nসামদানিয়া তালিমূল ইসলাম মাদ্রাসা`;
      try {
        await sendTrustedSchoolSms(student.contact, message);
        sent += 1;
      } catch (error) {
        errors.push(`${student.name || student.id}: ${error instanceof Error ? error.message : 'SMS provider did not confirm.'}`);
      }
    }));
  }

  const { error: completeError } = await client.rpc('complete_student_absence_run', {
    p_attendance_date: date,
  });
  if (completeError) throw new Error(`Could not complete the daily absence run: ${completeError.message}`);
  return json({ date, claimed, sent, errors, skipped: false });
}

export async function handleStudentAttendanceRequest(request: Request): Promise<Response> {
  if (request.method !== 'POST' && request.method !== 'GET') return json({ message: 'Method not allowed.' }, 405);
  try {
    const client = supabaseClient();
    const operation = new URL(request.url).searchParams.get('operation');
    if (operation === 'records') {
      if (request.method !== 'GET') return json({ message: 'Method not allowed.' }, 405);
      if (!await authorizeAdmin(request)) return json({ message: 'Reading student attendance requires an authorized school admin.' }, 401);
      const { data, error } = await client
        .from('student_attendance')
        .select('student_id,student_name,class_name,attendance_date,status,check_in_time,check_out_time,updated_at')
        .order('attendance_date', { ascending: false })
        .order('class_name', { ascending: true });
      if (error) throw new Error(`Could not read student attendance: ${error.message}`);
      return json({ records: data || [] });
    }
    if (operation === 'clear') {
      if (request.method !== 'POST') return json({ message: 'Method not allowed.' }, 405);
      if (!await authorizeAdmin(request)) return json({ message: 'Clearing student QR attendance requires an authorized school admin.' }, 401);
      const { error } = await client.rpc('clear_student_qr_attendance');
      if (error) throw new Error(`Could not clear student QR attendance: ${error.message}`);
      return json({ cleared: true });
    }
    if (operation === 'absent') {
      const cronSecret = env('ATTENDANCE_CRON_SECRET') ?? env('CRON_SECRET');
      const cronAuthorized = Boolean(cronSecret && request.headers.get('authorization') === `Bearer ${cronSecret}`);
      if (cronAuthorized) {
        return json({ message: 'Automatic absence SMS is disabled. Send absent SMS manually from the attendance panel.' }, 403);
      }
      const manualAuthorized = !cronAuthorized && await authorizeAdmin(request);
      if (!cronAuthorized && !manualAuthorized) return json({ message: 'Attendance absence processing requires the cron secret or an authorized school admin.' }, 401);

      if (cronAuthorized) {
        const policy = await readKv<{ studentCutoffTime?: string }>(client, 'samdani_attendance_policy', {});
        const cutoff = /^([01]\d|2[0-3]):([0-5]\d)$/.test(policy.studentCutoffTime || '')
          ? policy.studentCutoffTime!
          : '10:00';
        const now = new Date();
        const localTime = new Intl.DateTimeFormat('en-GB', {
          timeZone: 'Asia/Dhaka',
          hour: '2-digit',
          minute: '2-digit',
          hourCycle: 'h23',
        }).format(now);
        if (localTime < cutoff) return json({ message: `Attendance cutoff is ${cutoff} Bangladesh time; scheduled run is too early.` }, 409);

        const nightParts = new Intl.DateTimeFormat('en-GB', {
          timeZone: 'Asia/Dhaka',
          hour: '2-digit',
          minute: '2-digit',
          hourCycle: 'h23',
        }).format(now);
        if (nightParts >= '22:00') {
          const { data: closedCount, error: closeError } = await client.rpc(
            'close_student_attendance_checkouts',
            { p_attendance_date: bangladeshDate(now) },
          );
          if (closeError) throw new Error(`Could not close missing student check-outs: ${closeError.message}`);
          return json({ date: bangladeshDate(now), closedCheckouts: closedCount ?? 0 });
        }
      }
      return await processAbsences(client, cronAuthorized);
    }

    if (request.method !== 'POST') return json({ message: 'Method not allowed.' }, 405);
    return await recordScan(request, client);
  } catch (error) {
    console.error('Student attendance request failed.', error);
    return json({ message: error instanceof Error ? error.message : 'Student attendance request failed.' }, 500);
  }
}
