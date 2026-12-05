// Pre-assignment conflict/absence check, shared by every scheduling
// board (Choir's auto-planner, Preaching, Media & Tech, Ecodem, and the
// generic department shift board) — called right before an assignment
// is actually saved. Backed by the get_user_schedule_conflicts() RPC,
// which looks at the OTHER departments (and reported absences) and
// never exposes an absence's reason — only that one was reported.
//
// Same-department double bookings (two Media roles, preacher and
// moderator, two Ecodem groups, two shifts the same day…) are not in
// that RPC, so each board passes them in: either as several entries for
// the same person in `assignments` (each with a jobLabel), or as ready
// lines in `extraLines`.
//
// If the check itself fails (network, database error), the scheduler is
// told so instead of the save going ahead silently as if nobody were busy.
import { t } from '../i18n.js';
import { confirmDialog } from '../components/confirmDialog.js';

function conflictLines(conflicts, date) {
  return conflicts.map((c) => (
    c.department_name
      ? t('schedulingConflict.alreadyAssigned', { department: c.department_name, context: c.context, date })
      : t('schedulingConflict.reportedAbsent', { date })
  ));
}

// "Name — 2 jobs here on <date>: A, B" for anyone listed more than once
// for the same date. `items`: [{ userId, userLabel, date, jobLabel }].
// `onlyUserIds` (optional Set): report only these people (e.g. the ones
// who were just added).
export function sameDayDuplicateLines(items, onlyUserIds = null) {
  const byKey = new Map();
  for (const it of items) {
    if (!it.userId) continue;
    const key = `${it.userId}|${it.date}`;
    if (!byKey.has(key)) byKey.set(key, { ...it, jobs: [] });
    byKey.get(key).jobs.push(it.jobLabel || '?');
  }
  const lines = [];
  for (const v of byKey.values()) {
    if (v.jobs.length < 2) continue;
    if (onlyUserIds && !onlyUserIds.has(v.userId)) continue;
    lines.push(t('schedulingConflict.sameDepartment', { name: v.userLabel, count: v.jobs.length, date: v.date, jobs: v.jobs.join(', ') }));
  }
  return lines;
}

async function rpcConflicts(supabase, userId, date, departmentId) {
  const { data, error } = await supabase.rpc('get_user_schedule_conflicts', {
    p_user_id: userId,
    p_date: date,
    p_exclude_department_id: departmentId,
  });
  if (error) {
    console.error('get_user_schedule_conflicts failed:', error);
    return { failed: true, conflicts: [] };
  }
  return { failed: false, conflicts: data || [] };
}

// One person, one assignment — e.g. Preaching's moderator picker.
// Returns true to proceed (no conflict, or the scheduler confirmed
// anyway), false to cancel.
export async function checkAndConfirmAssignment({ supabase, userId, userLabel, date, departmentId, extraLines = [] }) {
  const { failed, conflicts } = await rpcConflicts(supabase, userId, date, departmentId);
  const lines = [...conflictLines(conflicts, date), ...extraLines];
  if (failed) lines.push(t('schedulingConflict.checkFailed'));
  if (lines.length === 0) return true;

  const message = [
    t('schedulingConflict.intro', { date }),
    ...lines,
    '',
    t('schedulingConflict.confirmSingle', { name: userLabel }),
  ].join('\n');

  return confirmDialog({
    title: t('schedulingConflict.title'),
    message,
    confirmLabel: t('schedulingConflict.confirmLabel'),
  });
}

// Many people assigned at once — checks everyone first and shows ONE
// combined summary rather than one popup per person. Returns true to
// proceed with the whole batch as-is, false to cancel the save.
// `assignments`: [{ userId, userLabel, date, jobLabel? }] — the same
// person may appear several times (several jobs that day); set
// `duplicates: false` when the board reports those itself.
export async function checkAndConfirmBatchAssignment({ supabase, departmentId, assignments, extraLines = [], duplicates = true }) {
  const lines = [];
  let failed = false;
  const seen = new Set();
  for (const { userId, userLabel, date } of assignments) {
    const key = `${userId}|${date}`;
    if (!userId || seen.has(key)) continue;
    seen.add(key);
    const res = await rpcConflicts(supabase, userId, date, departmentId);
    if (res.failed) failed = true;
    for (const line of conflictLines(res.conflicts, date)) lines.push(`${userLabel} — ${line}`);
  }
  if (duplicates) lines.push(...sameDayDuplicateLines(assignments));
  lines.push(...extraLines);
  if (failed) lines.push(t('schedulingConflict.checkFailed'));
  if (lines.length === 0) return true;

  return confirmDialog({
    title: t('schedulingConflict.batchTitle'),
    message: [...lines, '', t('schedulingConflict.confirmBatch')].join('\n'),
    confirmLabel: t('schedulingConflict.confirmLabel'),
  });
}
