'use strict';
/*
 * Item 36 phase C: Raw data (legacy getWorkRequestTasksData): one row per request x task x assignee x change,
 * every field. Super Admin only (legacy adminOnly). Fields with no source in the new DB stay null
 * (digi comments, about project, change register ids; intimate flags = notify_team / shared with PMT).
 */
const { E } = require('../../utils/errors');
const audit = require('../audit.service');
const G = require('./grid');
const Mdl = require('./model');
const { jobRoleId } = require('./common.service');

const { ist, day, fyOf, monthOf } = Mdl;
const metricsOf = (m) => ({
  no_of_work_pages: null, no_of_options_provided: m.options_provided || 0, no_of_words_written: m.words_written || 0, options_submitted: m.options_submitted || 0,
  concept_work: m.concept_work ? 1 : 0, no_of_concepts: m.concepts || 0, resize_work: m.resize_work ? 1 : 0, no_of_resize: m.resizes || 0, ai: m.media_files ? 1 : 0,
  no_of_ai_page: m.media_files || 0, responsive_screen: m.responsive_screen ? 1 : 0, no_of_responsive_screen: m.responsive_screens || 0, duration_minutes: m.duration_minutes || 0,
  duration_seconds: m.duration_seconds || 0, video_duration: (m.duration_minutes || 0) + Math.round(((m.duration_seconds || 0) / 60) * 100) / 100,
  product_shoot: m.product_shoot ? 1 : 0, no_of_products_shot: m.products_shot || 0, shoot_setup: m.shoot_setup ? 1 : 0,
  no_of_scenes: m.scenes || 0, no_of_voice_overs: m.voice_overs || 0, // item 144
});
const PH = require('../../utils/phase'); // item 107: the one status + second status in the raw Excel too
const yes = (b) => (b ? 'Yes' : 'No');
const pre = (p, o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [`${p}_${k}`, v]));
const userCols = (p, u) => ({ [`${p}_id`]: u ? u.id : null, [`${p}_name`]: u ? u.name : null, [`${p}_email`]: u ? u.email : null, [`${p}_phone`]: u ? u.phone : null,
  [`${p}_department`]: u ? u.department : null, [`${p}_designation`]: u ? u.designation : null, [`${p}_job_role`]: u ? u.role : null, [`${p}_location`]: u ? u.location : null });

async function data(user, q) {
  if ((await jobRoleId(user)) !== 1) throw E.forbidden('Raw data is for the Super Admin only', { code: 'SECURITY.PERMISSION_DENIED', area: 'legacy_admin.raw' });
  const m = await Mdl.load(user, q, true);
  const rows = [];
  for (const w of m.wrs) {
    const req = m.U.get(w.requester_user_id);
    const mgrs = m.managersOf(w.id);
    const wTasks = (m.allTasksByWr.get(w.id) || []).sort((a, b) => a.id - b.id);
    const hW = m.hBy.work_request.get(w.id) || [];
    const acc = hW.find((x) => x.code === 'accept');
    const ends = []; const starts = [];
    wTasks.forEach((t) => (m.revByTask.get(t.id) || []).forEach((r) => { if (r.end_date) ends.push(day(r.end_date)); if (r.start_date) starts.push(day(r.start_date)); }));
    const base = {
      work_request_id: w.id, data_source: m.source(w.request_no), work_request_user_id: w.requester_user_id, project_name: w.title, brand: w.brand,
      request_type_name: (m.RT.get(w.request_type_id) || {}).name || null, request_type_description: null,
      manager_names: m.join(mgrs.map((u) => u.name)), manager_ids: mgrs.map((u) => u.id).join(', ') || null,
      request_creator_id: req ? req.id : null, request_creator_name: req ? req.name : null, request_creator_division: (m.D.get(w.requester_division_id) || {}).name || m.divNames(req) || null,
      request_creator_email: req ? req.email : null, request_creator_phone: req ? req.phone : null, request_creator_department: req ? req.department : null,
      request_creator_designation: req ? req.designation : null, request_creator_job_role: req ? req.role : null, request_creator_location: req ? req.location : null,
      project_type_name: (m.PT.get(w.project_type_id) || {}).name || null, project_type_description: null, priority: w.priority, task_count: wTasks.length,
      issue_task_count: wTasks.reduce((s, t) => s + (m.revByTask.get(t.id) || []).filter((r) => r.revision_no > 1).length, 0),
      requested_at: ist(Mdl.ms(w.requested_at || w.created_at)), project_requested_accept_at_cm: ist(acc ? acc.t : Mdl.ms(w.accepted_at)),
      project_start_date: starts.sort()[0] || null, project_end_date: ends.sort().pop() || (w.status === 'COMPLETED' && w.completed_at ? ist(Mdl.ms(w.completed_at)).slice(0, 10) : null), // item 67
      project_deadline: PH.wrDeadline(w, wTasks).final, project_execution_date: day(w.execution_date), project_review: null, project_stage: null, // item 144: latest task / change deadline
      brief_received_by_manager: m.briefOf(w.id),
      work_request_status: w.lstatus, work_request_current_status: PH.LABEL[PH.wrPhase(w, wTasks)], work_request_waiting_on: PH.waitingOf('work_request', w.status), work_request_overdue: yes(PH.wrOverdue(w, wTasks)), work_request_created_at: ist(Mdl.ms(w.created_at)), work_request_updated_at: ist(Mdl.ms(w.updated_at)),
      work_request_digi_comments: null, work_request_description: w.description, about_project: null, remarks: w.remarks,
      project_type_id: w.project_type_id, work_request_type_id: w.request_type_id, work_request_project_id: w.project_id,
    };
    if (!wTasks.length) { rows.push({ ...base, month: '00', fy: '00' }); continue; }
    for (const t of wTasks) {
      const revs = m.revByTask.get(t.id) || [];
      const r1 = revs[0] || {};
      const st = m.steps(t, r1, revs[1]);
      const tm = metricsOf(m.metricBy.get(r1.id) || {});
      tm.no_of_work_pages = r1.id ? m.pagesOf(t, r1, revs[1]) : Number(t.quantity) || 0; // item 123: one pages rule (admin correction wins)
      const taskCols = {
        task_id: t.id, task_name: t.title, task_request_type_name: (m.RT.get(t.request_type_id) || {}).name || null, task_type_name: (m.TT.get(t.task_type_id) || {}).name || null,
        task_assignment_type: 'new', task_version: 1, ...pre('task', tm),
        task_created_at: ist(Mdl.ms(t.created_at)), task_updated_at: ist(Mdl.ms(t.updated_at)), task_digi_comments: null, task_requester_description: t.description,
        task_link: t.link, task_start_date: day(t.start_date), task_end_date: day(t.end_date), task_deadline: day(t.deadline),
        task_review: t.lstage === 'final_approved' ? 'approved' : t.lstage === 'change_requested' ? 'change_request' : 'pending', task_review_stage: t.lstage, task_status: t.lstatus, task_current_status: PH.LABEL[PH.taskPhase(t)], task_waiting_on: PH.waitingOf('task', t.status), task_overdue: yes(PH.taskOverdue(t)),
        task_request_type_id: t.request_type_id, task_type_id: t.task_type_id, task_work_request_id: t.work_request_id, task_intimate_team: t.notify_team ? 1 : 0,
        task_intimate_client: st.shared ? 1 : 0, task_shared_with_client_at: ist(st.shared), task_requested_at_assign_intimate_cu: ist(st.requested),
        task_requested_accept_at_cu: ist(st.accepted), task_shared_with_cm_at: ist(st.submitted), task_respond_on_output_cm: ist(st.cmResp),
        task_output_client_responded_approved: ist(st.clientResp), task_description: t.description, task_type_description: null,
      };
      const artists = m.assignees(r1.id);
      const changes = revs.filter((r) => r.revision_no > 1);
      for (const a of artists.length ? artists : [null]) {
        const asg = { task_assignment_id: a ? a.id : null, ...userCols('assigned_user', a) };
        for (const r of changes.length ? changes : [null]) {
          let ch = {};
          if (r) {
            const cs = m.steps(t, r, revs[revs.indexOf(r) + 1]);
            const cm = metricsOf(m.metricBy.get(r.id) || {});
            cm.no_of_work_pages = m.pagesOf(t, r, revs[revs.indexOf(r) + 1]);
            const by = m.U.get(r.opened_by);
            ch = {
              issue_id: r.id, issue_parent_id: null, issue_task_id: t.id, issue_requested_by_user_id: r.opened_by, issue_request_type_name: taskCols.task_request_type_name,
              issue_requester_name: by ? by.name : null, issue_requester_department: by ? by.department : null, issue_requester_designation: by ? by.designation : null,
              issue_requester_job_role: by ? by.role : null, issue_requester_location: by ? by.location : null, issue_requester_id: by ? by.id : null,
              issue_requester_email: by ? by.email : null, issue_requester_phone: by ? by.phone : null,
              issue_assignment_type: 'mod', issue_version: r.revision_no, issue_task_count_pages: cm.no_of_work_pages, ...pre('issue', cm),
              issue_requested_at_client: ist(cs.requested), issue_requested_accept_at_cm: null, issue_requested_at_assign_intimate_cu: ist(cs.requested),
              issue_requested_accept_at_cu: ist(cs.accepted), issue_shared_with_cm_at: ist(cs.submitted), issue_respond_on_output_cm: ist(cs.cmResp),
              issue_shared_with_client_at: ist(cs.shared), issue_output_client_responded_approve: ist(cs.clientResp),
              issue_start_date: day(r.start_date), issue_end_date: day(r.end_date), issue_deadline: day(r.deadline),
              issue_review: r.lstatus === 'completed' ? 'approved' : 'pending', issue_review_stage: r.lstatus === 'completed' ? 'final_approved' : 'not_started', issue_status: r.lstatus,
              issue_current_status: Number(t.current_revision_id) === Number(r.id) ? PH.LABEL[PH.taskPhase(t)] : r.lstatus === 'cancelled' || r.status === 'cancelled' ? 'Cancelled' : 'Completed',
              issue_created_at: ist(Mdl.ms(r.opened_at)), issue_updated_at: ist(Mdl.ms(r.closed_at || r.opened_at)), issue_types: null, issue_register_ids: null,
              issue_types_with_description: null, issue_comments: null, issue_description: null, issue_link: null, issue_intimate_team: 0, issue_intimate_client: cs.shared ? 1 : 0,
            };
          }
          const end = day(t.end_date);
          rows.push({ ...base, ...taskCols, ...asg, ...ch, data_source: m.source((r && (m.crBy.get(r.id) || {}).change_no) || t.task_no), month: monthOf(end), fy: fyOf(end), _key: `${w.id}-${t.id}-${a ? a.id : 0}-${r ? r.id : 0}` });
        }
      }
    }
  }
  const keys = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  const out = G.run(rows, q, {
    keys, defaultSort: ['work_request_id', 'DESC'],
    searchKeys: ['project_name', 'request_creator_name', 'task_name', 'assigned_user_name', 'work_request_status', 'task_status', 'issue_status', 'work_request_id', 'task_id', 'issue_id', 'brand'],
    summary: (r) => ({ total: r.length, work_requests: new Set(r.map((x) => x.work_request_id)).size, tasks: new Set(r.map((x) => x.task_id).filter(Boolean)).size, changes: new Set(r.map((x) => x.issue_id).filter(Boolean)).size }),
  });
  await audit.logSafe('DATA.REPORT_VIEWED', { entityType: 'report', entityLabel: 'Admin raw data', details: { rows: out.recordsFiltered, export: Number(q.limit) === -1 } });
  return out;
}

module.exports = { data };
