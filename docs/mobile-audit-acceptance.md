# TADL mobile acceptance

Test the TADL build before porting these changes to KCL or SBBDL. Keep each
library's profile, identity, location registry, routes and providers when
porting. This change does not bump the app version or build number.

## Server rollout

1. Deploy TADLHelper, then TADLAspen. Check the rendered nginx configuration,
   service health, shared cache and both old and new preference requests.
   Keep the previous app available for comparison. No store update is needed
   for existing clients to keep working.
2. On a dedicated test account, use the installed app to change the default
   pickup. Check that history, search defaults, notification choices and
   existing holds did not change. Verify the next pickup in the new app
   uses the saved branch. Revert the test preference.
3. Preserve the new server contract while testing this build. If rollback is
   needed before release, stop using the test build, roll back the proxy
   first, then Helper. Never test destructive history deletion on a real
   patron's account.

## App checks on iOS and Android

| Area | What to check |
| --- | --- |
| Upgrade and sign-in | Upgrade over a saved account. Confirm that the offline card renders and scans. A restore without a readable secure credential should require sign-in. Remove a test account during warmup and check that its data stays cleared. |
| Preferences | Change one notification field and confirm the others remain unchanged. Cancel history deletion twice. Check stale settings are read-only offline. Switch accounts during a request and verify both the displayed form and saved credentials. |
| Holds and renewals | Run the [two-format checklist](hold-management-follow-ups.md). Filter renewable items to one, confirm the count, and verify only the chosen checkout renews. Refresh after the last checkout or hold disappears. |
| Featured and lists | Switch accounts while choosing a hold or list. Scroll through cached pages, refresh during loading, and check titles appear once. On a synthetic private list, retry creation with the same name and different visibility. Verify privacy, description and membership are unchanged. Re-add an existing entry and check its notes and added date. |
| Events and links | View and export a timed event while away from Eastern time. Check all-day dates, editor cancellation, a device without a calendar handler and the calendar file fallback. Try directions, website links, email and telephone links. |
| Startup and recovery | Cold launch on and offline, open catalog app links, and try Android Back with an alert, action sheet, menu and nested page. A failed webcam refresh should leave cached rows visible with a warning. |
| Packaging | Inspect the signed archive for the privacy manifest and the expected build number. Check a signed upgrade and an Android restore on test devices before submitting a release. |

The automated suites use synthetic accounts and stubbed API responses.
The proxy checks list duplicates on mobile calls only. Concurrent catalog
writes still require upstream protection. Older combined preference forms
cannot identify intent when a matching pickup and a single history change
look identical. The updated app uses separate operations.
