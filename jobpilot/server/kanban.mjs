// C7 (approved by Mohamed 2026-12-05): the 11 Kanban columns are a DISPLAY MAPPING of the tracker statuses.
// The tracker statuses are never changed by this mapping. "No response" is shown under Submitted with a
// "no reply" badge and is NEVER treated or counted as a rejection.
export const COLUMNS = ['new', 'under_review', 'preparing', 'awaiting_approval', 'approved', 'submitted', 'replied', 'interview', 'offer', 'rejected', 'withdrawn'];

const APP = {
  'Draft': ['preparing'],
  'Awaiting approval': ['awaiting_approval'],
  'Approved': ['approved'],
  'Applied': ['submitted'],
  'No response': ['submitted', 'no_reply'],
  'Acknowledged': ['replied', 'acknowledged'],
  'Screening': ['replied', 'screening'],
  'Assessment': ['replied', 'assessment'],
  'Interview': ['interview'],
  'Offer': ['offer'],
  'Accepted': ['offer', 'accepted'],
  'Rejected': ['rejected', 'by_employer'],
  'Declined by Mohamed': ['rejected', 'by_you'],
  'Withdrawn': ['withdrawn'],
  'Closed - project on hold': ['withdrawn', 'on_hold'],
  'Closed before applying': ['withdrawn', 'not_applied'],
};
// Vacancies without an application.
const VAC = {
  'Discovered': ['new', 'unverified'],
  'Verified': ['new'],
  'Shortlisted': ['new', 'shortlisted'],
  'Approved': ['under_review'],
  'Dismissed': ['rejected', 'by_you'],
  'Applied': null,                 // shown through its application
  'Expired': ['hidden', 'expired'],
  'Unverified (legacy)': ['hidden', 'legacy'],
};

export function mapApplication(status) {
  const m = APP[status];
  return m ? { column: m[0], badge: m[1] || null } : { column: 'unmapped', badge: status || '(empty)' };
}
export function mapVacancy(status) {
  if (!(status in VAC)) return { column: 'unmapped', badge: status || '(empty)' };
  const m = VAC[status];
  return m ? { column: m[0], badge: m[1] || null } : null;
}
export const SUBMITTED_STATUSES = ['Applied', 'No response', 'Acknowledged', 'Screening', 'Assessment', 'Interview', 'Offer', 'Accepted', 'Rejected', 'Withdrawn'];
