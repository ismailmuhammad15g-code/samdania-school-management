-- Run in Supabase SQL Editor after SQLs/01_kv_store.sql.
-- Student attendance is relational so date/student uniqueness and scan transitions
-- are atomic across concurrent scanners, the manual trigger, and the scheduled job.

create table if not exists public.student_attendance (
  student_id text not null,
  attendance_date date not null,
  student_name text not null,
  class_name text not null,
  status text not null check (status in ('Present', 'Absent', 'Not Checked Out')),
  check_in_time timestamptz,
  check_out_time timestamptz,
  absent_sms_sent boolean not null default false,
  check_in_sms_claimed boolean not null default false,
  check_out_sms_claimed boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (student_id, attendance_date),
  check (check_out_time is null or check_in_time is not null)
);

create index if not exists student_attendance_date_idx
  on public.student_attendance (attendance_date, status);

alter table public.student_attendance
  drop constraint if exists student_attendance_status_check;
alter table public.student_attendance
  add constraint student_attendance_status_check
  check (status in ('Present', 'Absent', 'Not Checked Out'));

create or replace function public.close_student_attendance_checkouts(
  p_attendance_date date
)
returns integer
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  affected_rows integer;
begin
  update public.student_attendance
  set status = 'Not Checked Out',
      updated_at = now()
  where attendance_date = p_attendance_date
    and status = 'Present'
    and check_in_time is not null
    and check_out_time is null;

  get diagnostics affected_rows = row_count;
  return affected_rows;
end;
$$;

grant execute on function public.record_student_attendance_scan(text, date, text, text, timestamptz) to anon, authenticated;
grant execute on function public.close_student_attendance_checkouts(date) to anon, authenticated, service_role;

create table if not exists public.student_attendance_absence_runs (
  attendance_date date primary key,
  started_at timestamptz not null default now(),
  completed_at timestamptz
);

alter table public.student_attendance enable row level security;
alter table public.student_attendance_absence_runs enable row level security;

create or replace function public.record_student_attendance_scan(
  p_student_id text,
  p_attendance_date date,
  p_student_name text,
  p_class_name text,
  p_scanned_at timestamptz
)
returns table (scan_status text, recorded_check_in timestamptz, recorded_check_out timestamptz, send_sms boolean)
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  attendance_row public.student_attendance%rowtype;
  affected_rows integer;
begin
  perform pg_advisory_xact_lock(hashtext(p_student_id), hashtext(p_attendance_date::text));

  insert into public.student_attendance (
    student_id, attendance_date, student_name, class_name, status,
    check_in_time, check_in_sms_claimed
  ) values (
    p_student_id, p_attendance_date, p_student_name, p_class_name, 'Present',
    p_scanned_at, true
  )
  on conflict (student_id, attendance_date) do nothing;
  get diagnostics affected_rows = row_count;

  if affected_rows > 0 then
    return query select 'checked_in', p_scanned_at, null::timestamptz, true;
    return;
  end if;

  select * into attendance_row
  from public.student_attendance
  where student_id = p_student_id and attendance_date = p_attendance_date
  for update;

  if attendance_row.check_in_time is null then
    update public.student_attendance
    set student_name = p_student_name,
        class_name = p_class_name,
        status = 'Present',
        check_in_time = p_scanned_at,
        check_in_sms_claimed = true,
        updated_at = now()
    where student_id = p_student_id and attendance_date = p_attendance_date
    returning * into attendance_row;
    return query select 'checked_in', attendance_row.check_in_time, attendance_row.check_out_time, true;
    return;
  end if;

  if attendance_row.check_out_time is not null then
    return query select 'already_checked_out', attendance_row.check_in_time, attendance_row.check_out_time, false;
    return;
  end if;

  if p_scanned_at < attendance_row.check_in_time + interval '30 minutes' then
    return query select 'waiting', attendance_row.check_in_time, null::timestamptz, false;
    return;
  end if;

  update public.student_attendance
  set check_out_time = p_scanned_at,
      check_out_sms_claimed = true,
      updated_at = now()
  where student_id = p_student_id and attendance_date = p_attendance_date
  returning * into attendance_row;

  return query select 'checked_out', attendance_row.check_in_time, attendance_row.check_out_time, true;
end;
$$;

create or replace function public.claim_student_absence(
  p_student_id text,
  p_attendance_date date,
  p_student_name text,
  p_class_name text
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  affected_rows integer;
begin
  perform pg_advisory_xact_lock(hashtext(p_student_id), hashtext(p_attendance_date::text));

  insert into public.student_attendance (
    student_id, attendance_date, student_name, class_name, status, absent_sms_sent
  ) values (
    p_student_id, p_attendance_date, p_student_name, p_class_name, 'Absent', true
  )
  on conflict (student_id, attendance_date) do nothing;

  if found then
    return true;
  end if;

  update public.student_attendance
  set absent_sms_sent = true,
      student_name = p_student_name,
      class_name = p_class_name,
      updated_at = now()
  where student_id = p_student_id
    and attendance_date = p_attendance_date
    and check_in_time is null
    and status = 'Absent'
    and absent_sms_sent = false;

  get diagnostics affected_rows = row_count;
  return affected_rows > 0;
end;
$$;

create or replace function public.begin_student_absence_run(p_attendance_date date)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  run_row public.student_attendance_absence_runs%rowtype;
begin
  insert into public.student_attendance_absence_runs (attendance_date)
  values (p_attendance_date)
  on conflict (attendance_date) do nothing;

  select * into run_row
  from public.student_attendance_absence_runs
  where attendance_date = p_attendance_date
  for update;

  return run_row.completed_at is null;
end;
$$;

create or replace function public.complete_student_absence_run(p_attendance_date date)
returns void
language sql
security definer
set search_path = pg_catalog, public
as $$
  update public.student_attendance_absence_runs
  set completed_at = coalesce(completed_at, now())
  where attendance_date = p_attendance_date;
$$;

create or replace function public.clear_student_qr_attendance()
returns void
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  delete from public.student_attendance;
  delete from public.student_attendance_absence_runs;
end;
$$;

revoke all on function public.record_student_attendance_scan(text, date, text, text, timestamptz) from public;
revoke all on function public.claim_student_absence(text, date, text, text) from public;
revoke all on function public.begin_student_absence_run(date) from public;
revoke all on function public.complete_student_absence_run(date) from public;
revoke all on function public.clear_student_qr_attendance() from public;
grant execute on function public.record_student_attendance_scan(text, date, text, text, timestamptz) to service_role;
grant execute on function public.claim_student_absence(text, date, text, text) to service_role;
grant execute on function public.begin_student_absence_run(date) to service_role;
grant execute on function public.complete_student_absence_run(date) to service_role;
grant execute on function public.clear_student_qr_attendance() to service_role;
