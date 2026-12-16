# Samdania Talimul Islam Madrasah — School Management

React (Vite) school software with a Supabase data store. The public website lives in `main-madrasah/`.

## Run locally

1. `npm install`
2. Copy `.env.example` to `.env` and fill in the values (Supabase, and the SMS settings below).
3. `npm run dev` — the app, `/api/sms`, and `/api/attendance` endpoints run together on one port. No second server is needed.

Other commands: `npm run build`, `npm run lint` (type-check), `npm test`.

## Database

All data is stored in the Supabase table `kv_store` (create it with `SQLs/01_kv_store.sql`). The software loads everything from Supabase at start-up and refuses to save anything until that load has succeeded, so a bad connection can never overwrite real records with an empty list. A red banner appears while the database is unreachable and the software keeps retrying on its own.

## SMS (fee receipts, salary, absence and notices)

The browser calls this app's own `/api/sms`: `npm run dev` serves it locally and the `api/` folder serves it on Vercel. The SMS.net.bd key is read only on the server.

Set these as server environment variables — in `.env` locally and under **Vercel → Project → Settings → Environment Variables** for production, then restart / redeploy:

| Variable | Needed for |
| --- | --- |
| `SMS_NET_BD_API_KEY` | always |
| `SMS_NET_BD_SENDER_ID` | only if the provider approved a sender ID |
| `SMS_NET_BD_CONTENT_ID` | only when sending to more than one number (notices) |

Never add a `VITE_` prefix to these — `VITE_` values are copied into the public browser bundle.

Only a Supabase Auth user flagged as website admin may send SMS: create a user with the same email and password as the software login, and set its `app_metadata` to `{"main_madrasah_admin": true}`. The software signs into it silently when you log in. If SMS reports "not authorized" or "sign in again", this is the thing to check.

A fee, salary or absence SMS is sent after the record is saved. If the SMS fails, the record stays saved and a **Retry SMS** button appears; nothing is entered twice.

## Student QR check-in / check-out

Run `SQLs/06_student_qr_attendance.sql` in the Supabase SQL editor after `SQLs/01_kv_store.sql`. This creates `student_attendance` with the unique `(student_id, attendance_date)` key, `check_in_time`, `check_out_time`, and `absent_sms_sent`, plus database functions that serialize scans and absence claims. The existing app data remains in `kv_store`; the new attendance records are relational to protect against concurrent scans and duplicate SMS.

Set these additional **server-only** environment variables locally and in Vercel:

| Variable | Needed for |
| --- | --- |
| `SUPABASE_URL` | Server-side attendance API (same Supabase project URL) |
| `SUPABASE_SERVICE_ROLE_KEY` | Atomic attendance RPCs; keep secret and never prefix with `VITE_` |
| `CRON_SECRET` | Authenticates Vercel's scheduled absence run |

The existing `SMS_NET_BD_API_KEY` is also required. Vercel schedules `/api/attendance?operation=absent` at the first five-minute interval after 10:00 AM Bangladesh time (10:01 AM by default). The five-minute schedule uses UTC hours 04–17; changing the cut-off in Settings takes effect at the next scheduled five-minute check. Manual processing is available in **Students → Attendance → Send Absent SMS Now** and requires a Supabase website-admin session. Repeated manual/cron runs are idempotent for each student/day.

Each SMS attempt is claimed atomically before contacting the provider, so simultaneous scans or cron/manual runs cannot duplicate it. A provider timeout or failure is surfaced to the operator but is not retried automatically because the provider may already have accepted the message; check the SMS provider portal before taking further action.

Teachers must be verified and staff must be approved to use `/attendance/qr-scanner`. This route is linked from the teacher/staff attendance card. Student ID cards in the student directory encode the student's unique `ST-…` ID as a high-resolution QR.

### Test checklist

Use a test student with a valid guardian phone number; each confirmed message uses SMS credit.

1. **First scan:** Open the scanner as an approved teacher/staff member and scan a student ID card. Confirm `Present`/check-in time, student name/class/photo, and one guardian check-in SMS.
2. **Repeated scan before 30 minutes:** Scan the same card again within 30 minutes (repeat as often as desired). Confirm the screen says **Already Checked In (Wait 30 mins for Check-Out)**, no check-out time is stored, and no SMS is sent.
3. **Check-out at/after 30 minutes:** At 30 minutes or later from check-in, scan again. Confirm check-out time and one guardian check-out SMS. Scan once more and confirm **Already Checked Out Today** with no additional SMS.
4. **Absent after cut-off:** Leave a different active student unscanned. After the configured Bangladesh-time cut-off, allow the cron to run or click **Send Absent SMS Now**. Confirm an `Absent` row and one absent SMS. Click the manual button again and confirm that student's SMS is not repeated. The cron defaults to 10:01 AM Bangladesh time.

To try alternate cut-off times, use a five-minute increment in **Settings → Attendance Times**. Because Vercel Cron runs on UTC, the scheduled window checks between 10:01 AM and 11:56 PM Bangladesh time; if a school configures a cut-off outside that window, update the `crons` schedule in `vercel.json` accordingly.
