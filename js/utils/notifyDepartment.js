// Thin, reusable wrapper around the send-push edge function (sql/078)
// for "tell this department's members something happened" — used
// after posting a schedule/duty roster in any department, so nobody
// has to go check manually. Always best-effort: the save it's called
// after has already succeeded, so a push failure (function not
// deployed yet, nobody subscribed, network hiccup) must never surface
// as an error to the person who just saved something.
//
// options.kind 'schedule' (with date / focusId) makes it a saved
// notification instead (sql/195): it shows in everyone's Notifications
// list with the department's name, and tapping it opens that
// department's schedule on that day.
export function notifyDepartment(supabase, departmentId, title, body, options = {}) {
  const { kind, date, focusId } = options;
  supabase.functions.invoke('send-push', {
    body: { department_id: departmentId, title, body, kind, date, focus_id: focusId },
  }).catch(() => {});
}
