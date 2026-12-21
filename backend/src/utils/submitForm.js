'use strict';
// Item 29 (user 2026-12-08): what the artist fills on "Submit work", per creative division, exactly like the
// legacy form (Dmap_Frontend/src/assets/constant.js taskSubmissionConfig + TaskShareOutputModal.jsx).
// Values are stored in submission_metrics (metric_definitions codes); the first count is the task's quantity
// (legacy tasks.task_count), labelled with the task type's "quantification" when it has one.
//
// field  = a number box               { code, label, unit? , group? }
// check  = a tick box with its count  { code (boolean metric), label, count?: { code, label } }

const COUNT = (code, label) => ({ code, label });
const CONCEPT = { code: 'concept_work', label: 'Concept work', count: COUNT('concepts', 'No. of concepts') };
const RESIZE = { code: 'resize_work', label: 'Resize work', count: COUNT('resizes', 'No. of resizes') };
const AI = { code: null, key: 'ai_work', label: 'AI work', count: COUNT('media_files', 'No. of AI tasks') };
// item 144 (user 2026-12-21): video only
const SCENES = { code: 'scene_work', label: 'Scenes', count: COUNT('scenes', 'No. of scenes') };
const VOICE = { code: 'voice_over', label: 'Voice over', count: COUNT('voice_overs', 'No. of voice overs') };
const DURATION = (title) => [
  { code: 'duration_minutes', label: 'mins', group: title },
  { code: 'duration_seconds', label: 'secs', group: title },
];

const FORMS = {
  Graphic: { quantity: 'Final number of pages', fields: [COUNT('options_submitted', 'Options submitted')], checks: [CONCEPT, RESIZE, AI] },
  'Web Application': {
    quantity: 'Final number of pages', fields: [COUNT('options_submitted', 'Options submitted')],
    checks: [{ code: 'responsive_screen', label: 'Responsive screen', count: COUNT('responsive_screens', 'No. of responsive screens') }],
  },
  Video: { quantity: 'Final number of pages', fields: DURATION('Output duration'), checks: [SCENES, VOICE, CONCEPT, RESIZE, AI] },
  Shoot: {
    quantity: 'No. of video collaterals shot', fields: DURATION('Shoot duration'),
    checks: [CONCEPT, { code: 'product_shoot', label: 'Product shoot', count: COUNT('products_shot', 'No. of products shot') },
      { code: 'shoot_setup', label: 'Shoot setup' }],
  },
  Content: {
    quantity: 'Final number of pages',
    fields: [COUNT('options_submitted', 'Options submitted'), COUNT('words_written', 'Final word count')], checks: [AI],
  },
};

// the form for a division name (+ the task type's quantification label); unknown division = quantity only
function formFor(divisionName, quantification) {
  const f = FORMS[divisionName] || { quantity: 'Quantity', fields: [], checks: [] };
  return { division: divisionName || null, quantity: { label: quantification || f.quantity, required: true }, fields: f.fields, checks: f.checks };
}

// every metric code the form may send (count boxes, tick boxes and their counts)
function codesOf(form) {
  const out = new Set(form.fields.map((x) => x.code));
  for (const c of form.checks) { if (c.code) out.add(c.code); if (c.count) out.add(c.count.code); }
  return out;
}

module.exports = { FORMS, formFor, codesOf };
