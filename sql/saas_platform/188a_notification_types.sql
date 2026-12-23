-- saas 188a: notification types used by saas 188 (ported from Main 195a/196a/199a).
alter type public.notification_type add value if not exists 'schedule_posted';
alter type public.notification_type add value if not exists 'schedule_changed';
alter type public.notification_type add value if not exists 'prayer_request';
alter type public.notification_type add value if not exists 'join_request';
alter type public.notification_type add value if not exists 'finance_request';
alter type public.notification_type add value if not exists 'request_update';
alter type public.notification_type add value if not exists 'survey';
alter type public.notification_type add value if not exists 'task_assigned';
