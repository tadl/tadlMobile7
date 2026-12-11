# Hold management follow-ups

All four cases were reproduced locally in TADL with synthetic holds and stubbed API responses. KCL and SBBDL share the affected code paths.

## Cancel confirmation can submit a different hold

In item details, choose a paperback hold from cached results and open its cancel confirmation. If the network refresh removes the now-stale paperback while the confirmation is open, item details can select an audiobook of the same work. Confirming then sends the audiobook's hold ID to Evergreen. The refresh replaces the selected hold and the callback reads that selection at confirmation time. [Cancel confirmation](../src/app/components/item-detail/item-detail.component.ts#L1318) · [Selection on refresh](../src/app/components/item-detail/item-detail.component.ts#L2533)

Capture the account and hold ID when opening a hold action. Carry that identity through the confirmation and mutation. If a refresh removes the intended hold, dismiss the stale action or report that the hold is gone.

A regression test should open Cancel Hold for the paperback, emit a fresh response containing only the audiobook, and confirm. The app sends zero cancellation requests for the audiobook. With both holds present and the selection unchanged, confirming sends exactly one request for the paperback.

## Editing one format can hide other holds on the same title

Opening View details from a row in My Holds seeds the modal with just that row. The modal skips the holds fetch because the row already belongs to the work. After an edit, closing the modal replaces all holds for that work with the modal's partial list. A successful cancellation can therefore hide a sibling format in My Holds and its cache while Evergreen still holds it. [Initial hold](../src/app/components/item-detail/item-detail.component.ts#L192) · [Fetch guard](../src/app/components/item-detail/item-detail.component.ts#L2533) · [List replacement](../src/app/pages/holds/holds.page.ts#L810)

Return a mutation result keyed by hold ID and apply it to that row. A full replacement requires a complete holds response for the account and work.

A regression test should cancel the paperback from its My Holds details modal and verify the audiobook remains visible and cached after dismissal. Repeat with a successful pickup edit or freeze and verify both formats remain visible with only the selected hold updated.

## Freeze or thaw recovery can verify a different hold

After an ambiguous freeze or thaw failure, the verification fetch accepts the first hold matching by hold ID, record ID, or grouped work ID. An already-frozen audiobook can incorrectly confirm a failed paperback freeze when it appears first in the response. Item details can switch to the audiobook and cache it as the verified hold. [Verification lookup](../src/app/services/holds.service.ts#L338) · [Matching rules](../src/app/services/holds.service.ts#L508) · [Item detail recovery](../src/app/components/item-detail/item-detail.component.ts#L1269)

Verify the original account and exact hold ID. Treat a missing hold or mismatched state as unconfirmed.

A regression test should simulate a freeze timeout, then return the frozen audiobook first and the still-active paperback second. The app reports that it could not confirm the paperback freeze and keeps the original selection. An exact paperback match in the requested state confirms the action. Cover the inverse for thaw.

## Two consecutive failures leave hold actions disabled

When both the freeze or thaw request and the verification fetch fail, the error toast appears but the busy flag stays set. My Holds leaves the row disabled and item details leaves hold actions disabled for the modal. Cleanup runs in the subscription completion callback, which is skipped on an error. [My Holds recovery](../src/app/pages/holds/holds.page.ts#L477) · [Item detail recovery](../src/app/components/item-detail/item-detail.component.ts#L1282)

Clear the busy state for the original operation on success, error, and unsubscription. Scope cleanup to the operation so late callbacks cannot clear a newer action's busy state.

A regression test should simulate a transport error on the mutation and on the verification fetch in both screens. The error appears and hold controls become usable again on the current screen and account. Verify cleanup on the completion and unsubscription paths as well.

## Verification order

Run the acceptance cases in TADL first with a synthetic account holding two formats of the same work. After TADL passes, verify the same cases in KCL and SBBDL with their respective app profiles. Include the emitted hold ID, visible row, and cached result in the assertions.

The current **Freeze** buttons request an indefinite suspension in both screens. [My Holds action](../src/app/pages/holds/holds.page.ts#L442) · [Item detail action](../src/app/components/item-detail/item-detail.component.ts#L1182)
