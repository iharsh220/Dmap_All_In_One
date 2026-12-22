// Item 105 (U5): the calendar of the request form. Weekends and company holidays cannot be chosen (unless soft).
// Item 147: the calendar itself lives in assets/js/datePick.js (loaded by index.html), so every date in D-Map looks the same.
// dayPicker({ id, value, min, max, holidays: [{ date, name }], disabled, soft, foot, onChange })
//   -> { el, value (get / set), min (get / set), max (get / set), disabled (set), off(day) }
export function dayPicker(opts = {}) {
  return window.DMapDate.picker({ className: 'input', ...opts });
}
