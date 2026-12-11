-- SaaS port (Dec 2026): notification types used by live alerts, messages
-- and meetings. Runs on its own before 177 (new enum values must be
-- committed before they are used).
alter type public.notification_type add value if not exists 'live_started';
alter type public.notification_type add value if not exists 'message_request';
alter type public.notification_type add value if not exists 'direct_message';
alter type public.notification_type add value if not exists 'group_message';
alter type public.notification_type add value if not exists 'meeting_invite';
alter type public.notification_type add value if not exists 'meeting_starting';
