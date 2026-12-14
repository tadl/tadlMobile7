# Hold management follow-ups

TADL now covers these four regressions with synthetic account and hold data. KCL and SBBDL still need the same changes after TADL acceptance. The pickup API remains unchanged.

| Scenario | Expected result in TADL |
| --- | --- |
| A cached paperback disappears while Manage Hold or a nested dialog is open | Freeze, Thaw, Change pickup location and Cancel Hold recheck the original session, hold ID and eligibility. The app stops and refreshes if the intended action is no longer available. It never submits for the audiobook. |
| My Holds opens details with only the paperback | The modal sends changes keyed by hold ID. Cancelling removes just the paperback. A pickup or freeze edit updates that row and leaves the audiobook visible and cached. A new placement triggers a full refresh. |
| A freeze or thaw times out | The app performs one delayed verification read for the original session. The exact hold ID must be present in the requested state. A sibling with the same record or grouped work cannot confirm the change. |
| The write and verification both fail | The app reports the error and releases the control on both screens. A completed or cancelled operation also releases its busy state. |

[Screen and modal tests](../src/app/services/holds-flow.spec.ts) cover action sheets, account switches, row and cache updates, and recovery failures. [Service tests](../src/app/services/holds.service.spec.ts) cover API parameters, confirmation by ID, cache integrity and calendar dates.

## Device acceptance

Use a test account with two formats of the same work. Check both My Holds and item details. Confirm the format shown in each action sheet, the selected row and sibling after dismissal, and the same results after a pull-to-refresh. Repeat with a frozen hold that has a scheduled thaw date and verify a pickup edit preserves that date. Both Freeze buttons still request indefinite suspension.

Run these cases on TADL before porting to the other library profiles.
