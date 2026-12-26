import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { handleStudentAttendanceRequest } from './studentAttendanceHandler.js';

const realFetch = globalThis.fetch;
const SUPABASE = 'https://project.supabase.co';
const originalEnv = {
  supabaseUrl: process.env.SUPABASE_URL,
  supabaseServiceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY,
  smsKey: process.env.SMS_NET_BD_API_KEY,
  smsSenderId: process.env.SMS_NET_BD_SENDER_ID,
};
const TEACHER = {
  id: 'teacher-1',
  email: 'teacher@example.com',
  password: 'password',
  fullName: 'Teacher',
  registered: true,
  status: 'verified',
};
const STUDENT = {
  id: 'ST-101',
  name: 'Amina',
  class: 'Nursery',
  contact: '01712345678',
  photoUrl: 'https://images.example/student.jpg',
  enrollmentStatus: 'active',
};

let calls: Array<{ url: string; init?: RequestInit }> = [];
let teacherStatus = 'verified';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

beforeEach(() => {
  calls = [];
  teacherStatus = 'verified';
  process.env.SUPABASE_URL = SUPABASE;
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-key';
  process.env.SMS_NET_BD_API_KEY = 'provider-key';
  delete process.env.SMS_NET_BD_SENDER_ID;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    if (url.startsWith(SUPABASE)) {
      if (url.includes('/rpc/record_student_attendance_scan')) {
        return jsonResponse([{
          scan_status: 'checked_in',
          recorded_check_in: '2026-12-16T04:30:00.000Z',
          recorded_check_out: null,
          send_sms: true,
        }]);
      }
      const key = new URL(url).searchParams.get('key');
      if (key === 'eq.samdani_teacher_accounts') {
        return jsonResponse([{ value: JSON.stringify([{ ...TEACHER, status: teacherStatus }]) }]);
      }
      if (key === 'eq.samdani_students') {
        return jsonResponse([{ value: JSON.stringify([STUDENT]) }]);
      }
      if (key === 'eq.samdani_attendance_policy') {
        const now = new Intl.DateTimeFormat('en-GB', {
          timeZone: 'Asia/Dhaka',
          hour: '2-digit',
          minute: '2-digit',
          hourCycle: 'h23',
        }).format(new Date());
        return jsonResponse([{ value: JSON.stringify({
          studentArrivalTime: now,
          studentDepartureTime: now,
        }) }]);
      }
      throw new Error(`Unexpected Supabase request: ${url}`);
    }
    return jsonResponse({ error: 0, data: { request_id: 1234 } });
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  for (const [key, value] of Object.entries({
    SUPABASE_URL: originalEnv.supabaseUrl,
    SUPABASE_SERVICE_ROLE_KEY: originalEnv.supabaseServiceRoleKey,
    SMS_NET_BD_API_KEY: originalEnv.smsKey,
    SMS_NET_BD_SENDER_ID: originalEnv.smsSenderId,
  })) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

function scanRequest(password = 'password'): Request {
  return new Request('http://localhost/api/attendance', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      accountType: 'teacher',
      accountId: TEACHER.id,
      email: TEACHER.email,
      password,
      studentId: STUDENT.id,
    }),
  });
}

test('records an approved teacher scan and sends the guardian check-in SMS', async () => {
  const response = await handleStudentAttendanceRequest(scanRequest());
  const result = await response.json() as { status: string; student: { id: string; photoUrl: string }; smsError: string | null };
  assert.equal(response.status, 200);
  assert.equal(result.status, 'checked_in');
  assert.equal(result.student.id, STUDENT.id);
  assert.equal(result.student.photoUrl, STUDENT.photoUrl);

  const rpcCall = calls.find((call) => call.url.includes('/rpc/record_student_attendance_scan'));
  assert.ok(rpcCall);
  assert.match(String(rpcCall.init?.headers && new Headers(rpcCall.init.headers).get('apikey')), /service-role-key/);
  const smsCall = calls.find((call) => call.url.includes('sms.net.bd/sendsms'));
  assert.ok(smsCall);
  const smsBody = new URLSearchParams(String(smsCall.init?.body));
  assert.match(smsBody.get('msg') || '', /আসসালামু আলাইকুম, আপনার সন্তান Amina আজ .*এ মাদ্রাসায় উপস্থিত হয়েছে।\nসামদানিয়া তালিমূল ইসলাম মাদ্রাসা/);
  assert.equal(result.smsError, null);
});

test('rejects a teacher account that is not approved before recording or sending SMS', async () => {
  teacherStatus = 'unverified';
  const response = await handleStudentAttendanceRequest(scanRequest());
  assert.equal(response.status, 401);
  assert.equal(calls.some((call) => call.url.includes('/rpc/record_student_attendance_scan')), false);
  assert.equal(calls.some((call) => call.url.includes('sms.net.bd')), false);
});
