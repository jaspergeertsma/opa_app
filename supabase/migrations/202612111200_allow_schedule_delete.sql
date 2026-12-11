-- Allow deleting schedules (and their dates) that already have notification logs.
-- Logs are kept as history; their link to the deleted date is cleared.
alter table public.notification_logs
  drop constraint if exists notification_logs_schedule_date_id_fkey;

alter table public.notification_logs
  add constraint notification_logs_schedule_date_id_fkey
  foreign key (schedule_date_id) references public.schedule_dates(id) on delete set null;
