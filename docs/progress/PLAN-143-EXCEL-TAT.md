# Item 143: TATs and all columns in the Excel downloads

Date: 2026-12-21. Version 0.100.1. No database change, no patch.

## Problem (user)
In the Projects, Tasks and Changes tabs of the downloaded Excel some data is blank, mainly the TATs, although the table shows it.

## Found
- Overview, "Download full report" and "Download Excel": the Projects, Tasks and Changes data sheets had only 12 to 18 columns and no TATs. This is the fault.
- Export on the Projects, Tasks and Changes pages: every value of the table is in the file, also the TATs. Not changed.

## Change
- The three data sheets have every column of the tables, in the same order. Project No., Task No., Change No., vertical and creative users are at the end. Cost columns only for the Super Admin, as in the tables.
- A TAT is text ("29h 10m"), as in the page export. Real Excel durations were tried and not used: some viewers drop the days (29h 10m shows as 5:10).
- A TAT that is "N/A" has no data: the table shows a dash there. Old work often has no accept or submit time.

Code: `gridColumns.js` (the column list; a test compares it with the pages), `breakdown.service.js`.

## Tests
Local copy of the migrated data: every cell of the three tables compared with both downloads, 397,806 cells each, 29,155 TATs, no difference.
