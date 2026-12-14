# TADL Mobile 7

TADL Mobile is the Traverse Area District Library catalog and account app. It is a standalone Ionic/Angular application backed by Aspen Discovery and TADL-managed content APIs.

## Supported toolchain

- Node.js 24.22.3 LTS (see `.node-version`)
- Angular 22.3
- Ionic 9.1
- Capacitor 8.7
- TypeScript 6.0

Angular 22 requires TypeScript 6.0 and a supported Node.js release; Ionic 9
supports Angular 18–22. The matching Angular ESLint 22 and typescript-eslint 8
packages support TypeScript 6.0. See the [Angular compatibility table](https://angular.dev/reference/versions)
and [Ionic Angular support policy](https://ionicframework.com/docs/angular/overview).

The toolchain uses TypeScript 6.0 within Angular 22's supported range.
ESLint 10 runs the existing rules without the unused `eslint-plugin-import`
package. Exact resolutions are recorded in `package-lock.json`. Use `npm ci` to reproduce that dependency tree.

Jasmine stays on the latest 6.x release with matching types because
[Jasmine 7 does not support Karma or Zone.js](https://jasmine.github.io/upgrade-guides/7.0#if-you-use-karma-or-zonejs).
The existing Zone/fakeAsync tests remain enabled. `eslint.config.mjs` preserves
the project's Angular and template rule policy, including inline templates.

On December 14, 2026, `npm audit --omit=dev` reported zero findings. The
full audit reported ten moderate dependency entries, including parents,
from [glob](https://github.com/advisories/GHSA-c6wh-w8c3-cv3g) under Karma
and [css-what](https://github.com/advisories/GHSA-4x64-245j-54h4) under
Capacitor Assets. Recheck both toolchains before release and avoid forced
framework downgrades or untested major-version overrides.

The secure-storage 0.14 update keeps the current storage namespace and changes
handling of undecryptable Android backup values. Before the next native release,
verify saved accounts when upgrading an installed 0.13 build and after Android
backup restoration. See the [plugin's platform notes](https://github.com/martinkasa/capacitor-secure-storage-plugin#platform-specific-information).

## Local development

```sh
fnm use
npm install
npm start
```

Useful checks:

```sh
npm run lint
npm run build
npm test -- --watch=false --browsers=ChromeHeadless
```

## Library profile

Library-specific web configuration is centralized in `src/app/app-profile.ts`. It defines:

- app and library identity
- Aspen Discovery host and API selector
- locations API group
- events and newsletter providers
- featured browse categories
- library branding and optional features

The current TADL providers are:

- Aspen API: `https://aspen.tools.tadl.org/API` with `api=tadl-prod`
- Discovery: `https://discover.tadl.org`
- Locations: `https://locations.tools.tadl.org/locations.json?group=tadl`
- Events: TADL mobile events feed
- Newsletter: TADL newsletter feed

The events service also supports The Events Calendar's WordPress REST response, and the newsletter service supports WordPress posts. This is used by the contract-library variants.

## Home specials

On every Home entry and foreground return, the app requests
`https://feeds.tools.tadl.org/home_special.json?library=tadl` using the library
code in `APP_PROFILE.locationsGroup`. This optional public request has no account
parameters, loading indicator, or stored fallback. Empty, malformed, mismatched
or unavailable feeds remove the card between Welcome and Search. Leaving Home
cancels the request, stops media, and removes the YouTube frame.

See the [TADLFeeds publishing guide](https://github.com/tadl/TADLFeeds/blob/main/docs/home-specials.md)
for YAML examples. For device acceptance, publish a TADL test message and check
the card while signed out and signed in. Test links in the in-app browser, media
on tap, YouTube inline playback and its fallback, and backgrounding during
playback. Clear the message, then revisit Home and verify Search moves back up.

## Runtime locations

Startup loads the last valid cached configuration, then refreshes public
`GET /API/AppConfig?api=<backend>` in the background. The proxy dashboard's
**Settings → Mobile locations** manages Evergreen/Aspen identifiers,
pickup codes, short names, friendly names, and enabled pickups. Each backend has its own configuration. No patron login is needed.

The app validates the complete response before replacing its current mapping.
Invalid or unavailable responses leave the last valid configuration in use;
`src/app/app-config.defaults.ts` is only the first-launch offline fallback.
Configuration refreshes on startup, resume, browser visibility, and reconnection,
throttled to five minutes after success (30 seconds after failure).

Pickup preferences and hold pickers update from the same runtime registry.
Disabled locations remain available for displaying existing holds/preferences,
but cannot be chosen for new pickups. Search location remains an Aspen search
filter; the app does not expose the helper's default search-location preference.
Changing pickup sends only the new Evergreen location ID and a pickup change flag.
The server preserves history and the search default.

Deploy the proxy first; released apps keep their existing API behavior. Then
build/test these clients against the public configuration endpoint. Subsequent
location changes in the proxy Settings take effect after a client refresh and
do not require another mobile release. The Evergreen/Aspen location setup itself
is still managed in those systems. Hours/contact data keeps its existing
Locations API source; its database IDs are separate from the registry's IDs.

## Native projects

`capacitor.config.ts` and the constants at the top of `scripts/release-prep.mjs` hold native identity and app-link settings. Prepare a release with an explicit semantic version:

```sh
npm run prep:ios -- --version 7.2.0
npm run prep:android -- --version 7.2.0
npm run prep:both -- --version 7.2.0
```

Pass `--recreate` to rebuild a platform directory, `--skip-build` to reuse an existing web build, or `--skip-assets` to leave native assets untouched.

Clean preparation stages the replacement outside Git and restores the original
platform directories if setup, sync or asset generation fails. Keep a separate
backup of local signing files. If restoration fails, the script reports the
recovery directory and leaves it intact.

Android signing remains local. Use `android/signing.properties` or the documented `TADL_ANDROID_*` environment variables; never commit credentials or keystores.

## Security notes

- Account credentials use the native secure-storage plugin where available.
- The app uses POST bodies for preferences and list edits. Tokens and preference forms stay in memory. Offline cards and account counts use a limited profile cache. Android excludes app data from backup and transfer.
- Deploy TADLHelper first, then TADLAspen, before testing this app. See the [TADL acceptance checklist](docs/mobile-audit-acceptance.md).
- CMS HTML is sanitized before display.
- `npm audit --omit=dev` should remain clean. Remaining audit advisories, if any, are confined to build and asset-generation tools and must not be force-fixed across framework major versions.
