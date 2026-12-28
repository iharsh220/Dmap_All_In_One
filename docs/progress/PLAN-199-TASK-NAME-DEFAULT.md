# PLAN-199: Task name starts as the project name

Written for: the D-Map team.

## Ask
The user (2026-12-28): "jab manager add task karta hai tab task name as project name by default aa jay fir usko edit karna hai kar sakta hai".

## Change
- `frontend/pages/requestDetail.js`: in "New task for my team" (`newTaskSelf`) and "New task for a sister vertical" (`newTaskOthers`) the Task name box starts with the project name (max 255 characters). The manager can change or clear it; an empty name is still refused.
- Templates ("Use a template") keep the task names saved in the template.

## Not changed
- The server, the rules, the logs. No DB change, no patch.
