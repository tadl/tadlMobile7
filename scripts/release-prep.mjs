#!/usr/bin/env node
import {
  copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync,
  readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { dirname, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { assertWebBuildCurrent } from './web-build-manifest.mjs';

const IOS_APP_ID = 'org.tadl.tadl';
const ANDROID_APP_ID = 'org.TADL.TADLMobile';
const APP_NAME = 'TADL';
const APP_TITLE = 'TADL Mobile';
const DISCOVERY_HOST = 'discover.tadl.org';

function fail(msg) {
  throw new Error(msg);
}

function run(cmd, args, env = {}, cwd = process.cwd()) {
  const pretty = [cmd, ...args].join(' ');
  console.log(`[release-prep] $ ${pretty}`);
  const res = spawnSync(cmd, args, {
    cwd,
    stdio: 'inherit',
    env: { ...process.env, ...env },
  });
  if (res.status !== 0) {
    fail(`Command failed: ${pretty}`);
  }
}

function runAllowFail(cmd, args, env = {}) {
  const pretty = [cmd, ...args].join(' ');
  console.log(`[release-prep] $ ${pretty}`);
  const res = spawnSync(cmd, args, {
    stdio: 'inherit',
    env: { ...process.env, ...env },
  });
  return res.status === 0;
}

function readText(path) {
  return readFileSync(path, 'utf8');
}

function writeText(path, content) {
  writeFileSync(path, content, 'utf8');
}

// Keep the checked-in project settings as the single source of truth for
// privacy, signing, Gradle verification, app links and the launch test.
const nativeInputs = {
  android: [
    'build.gradle',
    'gradle/wrapper/gradle-wrapper.jar',
    'gradle/wrapper/gradle-wrapper.properties',
    'app/src/main/AndroidManifest.xml',
    'app/src/main/res/xml/data_extraction_rules.xml',
    `app/src/androidTest/java/${ANDROID_APP_ID.replaceAll('.', '/')}/AppLaunchTest.java`,
  ],
  ios: [
    // TADL uses UIApplicationDelegate for launch and incoming links.
    'App/App/AppDelegate.swift',
    'App/App/Info.plist',
    'App/App/PrivacyInfo.xcprivacy',
    'App/App.xcodeproj/project.pbxproj',
    'App/App.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved',
  ],
};

function stagePlatform(stage, platform) {
  run('npx', ['cap', 'add', platform], platformEnv(platform), stage);
  const candidate = resolve(stage, platform);
  const required = platform === 'android' ? 'app/build.gradle' : 'App/App/Info.plist';
  if (!existsSync(resolve(candidate, required))) fail(`Incomplete Capacitor ${platform} template.`);

  for (const file of nativeInputs[platform]) {
    const relative = `${platform}/${file}`;
    const target = resolve(stage, relative);
    mkdirSync(dirname(target), { recursive: true });
    if (existsSync(relative)) {
      copyFileSync(relative, target);
    } else {
      // Support adding a missing platform directory from a source checkout.
      const tracked = spawnSync('git', ['show', `HEAD:${relative}`]);
      if (tracked.status !== 0) fail(`Missing native release input: ${relative}`);
      writeFileSync(target, tracked.stdout);
    }
  }
  if (platform === 'ios') {
    // Only discard the unused Capacitor template file in the staged copy.
    rmSync(resolve(candidate, 'App/App/SceneDelegate.swift'), { force: true });
  } else {
    rmSync(resolve(candidate, 'app/src/androidTest/java/com/getcapacitor/myapp/ExampleInstrumentedTest.java'), { force: true });
    if (existsSync(platform)) copyAndroidLocalFiles(resolve(platform), candidate);
  }
}

// Copy before swapping so even an interrupted sync retains local signing.
// Walk hidden key directories too, but never follow links out of the project.
function copyAndroidLocalFiles(original, candidate) {
  for (const entry of readdirSync(original, { withFileTypes: true })) {
    const source = resolve(original, entry.name);
    const target = resolve(candidate, entry.name);
    if (entry.isDirectory()) {
      if (!['build', '.gradle', '.gradle-local', '.git'].includes(entry.name)) copyAndroidLocalFiles(source, target);
    } else if (['signing.properties', 'local.properties', 'google-services.json'].includes(entry.name) ||
               /\.(?:keystore|jks|p12|pfx)$/i.test(entry.name)) {
      mkdirSync(dirname(target), { recursive: true });
      cpSync(source, target, { verbatimSymlinks: true });
    }
  }
}

function recreatePlatforms(platforms, opts) {
  // A private sibling is outside Git and on the same filesystem for rename.
  // Leave www out of this stage so cap add doesn't run an unpinned Gradle
  // wrapper. Sync once at the final path after restoring the pinned inputs.
  const stage = mkdtempSync(resolve('..', '.tadl-native-'));
  const swaps = [];
  let recoveryNeeded = false;
  try {
    for (const file of ['package.json', 'capacitor.config.ts']) copyFileSync(file, resolve(stage, file));
    if (existsSync('node_modules')) symlinkSync(resolve('node_modules'), resolve(stage, 'node_modules'), 'dir');
    for (const platform of platforms) {
      if (existsSync(platform) && !lstatSync(platform).isDirectory()) fail(`Expected a native directory at ${platform}.`);
      stagePlatform(stage, platform);
    }

    for (const platform of platforms) {
      const original = existsSync(platform) ? resolve(stage, `original-${platform}`) : null;
      if (original) renameSync(platform, original);
      swaps.push({ platform, original });
      renameSync(resolve(stage, platform), platform);
    }
    for (const platform of platforms) preparePlatform(platform, opts, APP_NAME);
  } catch (error) {
    for (const { platform, original } of swaps.reverse()) {
      try {
        if (existsSync(platform)) renameSync(platform, resolve(stage, `failed-${platform}`));
        if (original) renameSync(original, platform);
      } catch {
        recoveryNeeded = true;
        console.error(`[release-prep] Could not restore ${platform}. Recovery files retained at ${stage}.`);
      }
    }
    throw error;
  } finally {
    if (!recoveryNeeded) rmSync(stage, { recursive: true, force: true });
  }
}

function replaceAll(content, pattern, replacement, label) {
  if (!pattern.test(content)) {
    fail(`Could not find ${label} while editing file.`);
  }
  return content.replace(pattern, replacement);
}

function updateIosProject(versionName, buildNumber, appId) {
  const pbxprojPath = resolve('ios/App/App.xcodeproj/project.pbxproj');
  if (!existsSync(pbxprojPath)) {
    console.log('[release-prep] iOS project not present yet, skipping pbxproj patch.');
    return;
  }

  let pbx = readText(pbxprojPath);
  pbx = replaceAll(
    pbx,
    /MARKETING_VERSION = [^;]+;/g,
    `MARKETING_VERSION = ${versionName};`,
    'MARKETING_VERSION',
  );
  pbx = replaceAll(
    pbx,
    /CURRENT_PROJECT_VERSION = [^;]+;/g,
    `CURRENT_PROJECT_VERSION = ${buildNumber};`,
    'CURRENT_PROJECT_VERSION',
  );
  pbx = replaceAll(
    pbx,
    /PRODUCT_BUNDLE_IDENTIFIER = [^;]+;/g,
    `PRODUCT_BUNDLE_IDENTIFIER = ${appId};`,
    'PRODUCT_BUNDLE_IDENTIFIER',
  );
  if (!pbx.includes('CODE_SIGN_ENTITLEMENTS = App/App.entitlements;')) {
    pbx = pbx.replace(
      /ASSETCATALOG_COMPILER_APPICON_NAME = AppIcon;\n/g,
      'ASSETCATALOG_COMPILER_APPICON_NAME = AppIcon;\n\t\t\t\tCODE_SIGN_ENTITLEMENTS = App/App.entitlements;\n',
    );
  }

  writeText(pbxprojPath, pbx);
  console.log('[release-prep] Patched iOS project version/build/appId.');
}

function ensureIosEntitlements() {
  const entitlementsPath = resolve('ios/App/App/App.entitlements');
  const content = `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n<dict>\n\t<key>com.apple.developer.associated-domains</key>\n\t<array>\n\t\t<string>applinks:${DISCOVERY_HOST}</string>\n\t</array>\n</dict>\n</plist>\n`;
  writeText(entitlementsPath, content);
  console.log('[release-prep] Restored iOS entitlements.');
}

function updateIosInfoPlistDisplayName(appName) {
  const plistPath = resolve('ios/App/App/Info.plist');
  if (!existsSync(plistPath)) {
    console.log('[release-prep] iOS Info.plist not present yet, skipping display name patch.');
    return;
  }

  let plist = readText(plistPath);
  plist = replaceAll(
    plist,
    /<key>CFBundleDisplayName<\/key>\s*<string>[^<]*<\/string>/,
    `<key>CFBundleDisplayName</key>\n        <string>${appName}</string>`,
    'CFBundleDisplayName',
  );
  if (!plist.includes('<key>LSApplicationQueriesSchemes</key>')) {
    plist = plist.replace(
      /<key>LSRequiresIPhoneOS<\/key>\s*<true\/>/,
      `<key>LSApplicationQueriesSchemes</key>\n\t<array>\n\t\t<string>comgooglemaps</string>\n\t\t<string>waze</string>\n\t\t<string>maps</string>\n\t</array>\n\t<key>LSRequiresIPhoneOS</key>\n\t<true/>`,
    );
  }
  if (!plist.includes('<key>NSCameraUsageDescription</key>')) {
    plist = plist.replace(
      /<key>UILaunchStoryboardName<\/key>/,
      `<key>NSCameraUsageDescription</key>\n\t<string>Scan ISBN barcodes to search the catalog.</string>\n\t<key>UILaunchStoryboardName</key>`,
    );
  }
  if (!plist.includes('<key>NSCalendarsUsageDescription</key>')) {
    plist = plist.replace(
      /<key>UILaunchStoryboardName<\/key>/,
      `<key>NSCalendarsUsageDescription</key>\n\t<string>Add library events to your calendar.</string>\n\t<key>UILaunchStoryboardName</key>`,
    );
  }
  if (!plist.includes('<key>NSCalendarsWriteOnlyAccessUsageDescription</key>')) {
    plist = plist.replace(
      /<key>UILaunchStoryboardName<\/key>/,
      `<key>NSCalendarsWriteOnlyAccessUsageDescription</key>\n\t<string>Add library events to your calendar.</string>\n\t<key>UILaunchStoryboardName</key>`,
    );
  }
  if (!plist.includes('<key>NSCalendarsFullAccessUsageDescription</key>')) {
    plist = plist.replace(
      /<key>UILaunchStoryboardName<\/key>/,
      `<key>NSCalendarsFullAccessUsageDescription</key>\n\t<string>Let ${APP_TITLE} access your calendar so you can add library events.</string>\n\t<key>UILaunchStoryboardName</key>`,
    );
  }

  writeText(plistPath, plist);
  console.log('[release-prep] Patched iOS display name.');
}

function ensureIosGitignore() {
  const gitignorePath = resolve('ios/.gitignore');
  if (!existsSync(gitignorePath)) return;
  let content = readText(gitignorePath);
  const wanted = ['*.xcuserstate', '*.xcscmblueprint', '*.xccheckout', '*.xcarchive', '*.ipa'];
  for (const line of wanted) {
    if (!content.includes(line)) {
      content = content.replace(/xcuserdata\n/, `xcuserdata\n${line}\n`);
    }
  }
  writeText(gitignorePath, content);
  console.log('[release-prep] Restored iOS .gitignore entries.');
}

function updateAndroidGradle(versionName, buildNumber, appId) {
  const gradlePath = resolve('android/app/build.gradle');
  if (!existsSync(gradlePath)) {
    console.log('[release-prep] Android project not present yet, skipping build.gradle patch.');
    return;
  }

  let gradle = readText(gradlePath);
  if (!gradle.includes('def signingProps = new Properties()')) {
    gradle = gradle.replace(
      "apply plugin: 'com.android.application'\n\n",
      `apply plugin: 'com.android.application'\n\n` +
        `def signingProps = new Properties()\n` +
        `def signingPropsFile = rootProject.file('signing.properties')\n` +
        `if (signingPropsFile.exists()) {\n` +
        `    signingProps.load(new FileInputStream(signingPropsFile))\n` +
        `}\n\n` +
        `def signingValue = { envKey, propKey ->\n` +
        `    def envVal = System.getenv(envKey)\n` +
        `    if (envVal != null && envVal.toString().trim()) return envVal.toString().trim()\n` +
        `    def propVal = signingProps.getProperty(propKey)\n` +
        `    return propVal != null && propVal.toString().trim() ? propVal.toString().trim() : null\n` +
        `}\n\n` +
        `def releaseStoreFile = signingValue('TADL_ANDROID_STORE_FILE', 'storeFile')\n` +
        `def releaseStorePassword = signingValue('TADL_ANDROID_STORE_PASSWORD', 'storePassword')\n` +
        `def releaseKeyAlias = signingValue('TADL_ANDROID_KEY_ALIAS', 'keyAlias')\n` +
        `def releaseKeyPassword = signingValue('TADL_ANDROID_KEY_PASSWORD', 'keyPassword')\n` +
        `def hasReleaseSigning = releaseStoreFile && releaseStorePassword && releaseKeyAlias && releaseKeyPassword\n\n`,
    );
  }

  gradle = replaceAll(
    gradle,
    /namespace\s*=\s*"[^"]+"/,
    `namespace = "${appId}"`,
    'namespace',
  );

  gradle = replaceAll(
    gradle,
    /applicationId\s+"[^"]+"/,
    `applicationId \"${appId}\"`,
    'applicationId',
  );
  gradle = replaceAll(
    gradle,
    /versionCode\s+\d+/,
    `versionCode ${buildNumber}`,
    'versionCode',
  );
  gradle = replaceAll(
    gradle,
    /versionName\s+"[^"]+"/,
    `versionName \"${versionName}\"`,
    'versionName',
  );
  if (!gradle.includes('signingConfigs {')) {
    gradle = gradle.replace(
      /compileSdk = rootProject\.ext\.compileSdkVersion\n/,
      `compileSdk = rootProject.ext.compileSdkVersion\n` +
        `    signingConfigs {\n` +
        `        release {\n` +
        `            if (hasReleaseSigning) {\n` +
        `                storeFile file(releaseStoreFile)\n` +
        `                storePassword releaseStorePassword\n` +
        `                keyAlias releaseKeyAlias\n` +
        `                keyPassword releaseKeyPassword\n` +
        `            }\n` +
        `        }\n` +
        `    }\n`,
    );
  }
  if (!gradle.includes('signingConfig signingConfigs.release')) {
    gradle = gradle.replace(
      /proguardFiles getDefaultProguardFile\('proguard-android\.txt'\), 'proguard-rules\.pro'\n/,
      `proguardFiles getDefaultProguardFile('proguard-android.txt'), 'proguard-rules.pro'\n` +
        `            if (hasReleaseSigning) {\n` +
        `                signingConfig signingConfigs.release\n` +
        `            }\n`,
    );
  }
  if (!gradle.includes('Android release signing is not configured.')) {
    gradle = gradle.replace(
      /\nrepositories \{/,
      `\nif (!hasReleaseSigning) {\n` +
        `    logger.lifecycle("Android release signing is not configured. Create android/signing.properties or set TADL_ANDROID_* env vars.")\n` +
        `}\n\nrepositories {`,
    );
  }

  writeText(gradlePath, gradle);
  console.log('[release-prep] Patched Android applicationId/versionCode/versionName.');
}

function ensureAndroidManifestDeepLinks() {
  const manifestPath = resolve('android/app/src/main/AndroidManifest.xml');
  if (!existsSync(manifestPath)) return;
  let manifest = readText(manifestPath);
  if (!manifest.includes('android:autoVerify="true"')) {
    manifest = manifest.replace(
      /<\/intent-filter>\n\s*<\/activity>/,
      `</intent-filter>\n` +
        `            <intent-filter android:autoVerify="true">\n` +
        `                <action android:name="android.intent.action.VIEW" />\n` +
        `                <category android:name="android.intent.category.DEFAULT" />\n` +
        `                <category android:name="android.intent.category.BROWSABLE" />\n\n` +
        `                <data android:scheme="https" />\n` +
        `                <data android:host="${DISCOVERY_HOST}" />\n` +
        `                <data android:pathPrefix="/GroupedWork/" />\n` +
        `                <data android:pathPrefix="/Record/" />\n` +
        `                <data android:pathPrefix="/Union/Search" />\n` +
        `                <data android:pathPrefix="/Search/" />\n` +
        `            </intent-filter>\n        </activity>`,
    );
  }
  writeText(manifestPath, manifest);
  console.log('[release-prep] Restored Android app links intent filter.');
}

function updateAndroidStrings(appName) {
  const stringsPath = resolve('android/app/src/main/res/values/strings.xml');
  if (!existsSync(stringsPath)) {
    console.log('[release-prep] Android strings.xml not present yet, skipping display name patch.');
    return;
  }

  let strings = readText(stringsPath);
  strings = replaceAll(
    strings,
    /<string name="app_name">[^<]*<\/string>/,
    `<string name="app_name">${appName}</string>`,
    'android app_name',
  );
  strings = replaceAll(
    strings,
    /<string name="title_activity_main">[^<]*<\/string>/,
    `<string name="title_activity_main">${appName}</string>`,
    'android title_activity_main',
  );

  writeText(stringsPath, strings);
  console.log('[release-prep] Patched Android display name.');
}

function ensureAndroidStyles() {
  const stylesPath = resolve('android/app/src/main/res/values/styles.xml');
  if (!existsSync(stylesPath)) return;
  let styles = readText(stylesPath);
  styles = styles.replace(
    /<style name="AppTheme\.NoActionBarLaunch" parent="Theme\.SplashScreen">[\s\S]*?<\/style>/,
    `<style name="AppTheme.NoActionBarLaunch" parent="Theme.SplashScreen">\n` +
      `        <!-- Android 12+ splash API: centered icon over solid background (no stretch) -->\n` +
      `        <item name="windowSplashScreenBackground">#07153A</item>\n` +
      `        <item name="windowSplashScreenAnimatedIcon">@mipmap/ic_launcher_foreground</item>\n` +
      `        <item name="windowSplashScreenIconBackgroundColor">#00000000</item>\n` +
      `        <item name="postSplashScreenTheme">@style/AppTheme.NoActionBar</item>\n` +
      `        <!-- Fallback for older Android versions -->\n` +
      `        <item name="android:background">#07153A</item>\n` +
      `    </style>`,
  );
  writeText(stylesPath, styles);
  console.log('[release-prep] Restored Android splash theme.');
}

function ensureAndroidVariables() {
  const varsPath = resolve('android/variables.gradle');
  if (!existsSync(varsPath)) return;
  let vars = readText(varsPath);
  vars = replaceAll(
    vars,
    /minSdkVersion = \d+/,
    'minSdkVersion = 26',
    'minSdkVersion',
  );
  writeText(varsPath, vars);
  console.log('[release-prep] Restored Android minSdkVersion.');
}

function ensureAndroidGitignore() {
  const gitignorePath = resolve('android/.gitignore');
  if (!existsSync(gitignorePath)) return;
  let content = readText(gitignorePath);
  const anchorLines = [
    ['.gradle/\n', '.gradle-local/\n'],
    ['local.properties\n', 'signing.properties\n'],
    ['.idea/workspace.xml\n', '.idea/deviceManager.xml\n.idea/deploymentTargetSelector.xml\n'],
  ];
  for (const [anchor, insertion] of anchorLines) {
    if (!content.includes(insertion.trim())) {
      content = content.replace(anchor, `${anchor}${insertion}`);
    }
  }
  writeText(gitignorePath, content);
  console.log('[release-prep] Restored Android .gitignore entries.');
}

function ensureAndroidSigningExample() {
  const examplePath = resolve('android/signing.properties.example');
  writeText(
    examplePath,
    'storeFile=/absolute/path/to/upload.keystore\nstorePassword=CHANGE_ME\nkeyAlias=CHANGE_ME\nkeyPassword=CHANGE_ME\n',
  );
  console.log('[release-prep] Restored Android signing.properties.example.');
}

function updateGlobalsVersion(versionName, updateDate, buildNum) {
  const globalsPath = resolve('src/app/globals.ts');
  if (!existsSync(globalsPath)) {
    fail('src/app/globals.ts not found.');
  }

  let globals = readText(globalsPath);
  globals = replaceAll(
    globals,
    /public app_version: string = '[^']*';/,
    `public app_version: string = '${versionName}';`,
    'globals app_version',
  );
  globals = replaceAll(
    globals,
    /public update_version: string = '[^']*';/,
    `public update_version: string = '${updateDate}';`,
    'globals update_version',
  );
  globals = replaceAll(
    globals,
    /public build_num: string = '[^']*';/,
    `public build_num: string = '${buildNum}';`,
    'globals build_num',
  );

  writeText(globalsPath, globals);
  console.log('[release-prep] Patched globals app_version/update_version/build_num.');
}

function readCurrentGlobalsMeta() {
  const globalsPath = resolve('src/app/globals.ts');
  if (!existsSync(globalsPath)) {
    fail('src/app/globals.ts not found.');
  }

  const globals = readText(globalsPath);
  const version = globals.match(/public app_version: string = '([^']*)';/)?.[1] ?? '';
  const updateVersion = globals.match(/public update_version: string = '([^']*)';/)?.[1] ?? '';
  const buildNum = globals.match(/public build_num: string = '([^']*)';/)?.[1] ?? '';

  return { version, updateVersion, buildNum };
}

function defaultUpdateDate() {
  const d = new Date();
  const yyyy = d.getFullYear().toString();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}${mm}${dd}`;
}

function deriveBuildFromVersion(version) {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec((version ?? '').trim());
  if (!m) {
    fail('Invalid --version format. Expected semantic version like 7.0.35.');
  }

  const major = m[1];
  const minor = m[2].padStart(2, '0');
  const patch = m[3].padStart(2, '0');
  return `${major}${minor}${patch}`;
}

function nextBuildNum(currentUpdateDate, currentBuildNum, targetUpdateDate) {
  if (currentUpdateDate !== targetUpdateDate) return '00';
  const n = Number(currentBuildNum);
  if (!Number.isFinite(n) || n < 0) return '00';
  if (n >= 99) fail('build_num would exceed 99. Pass --build-num explicitly.');
  return String(n + 1).padStart(2, '0');
}

function printSummary(summary) {
  console.log('\n[release-prep] Summary');
  console.log(`[release-prep] App name: ${summary.appName}`);
  console.log(`[release-prep] Platforms: ${summary.platforms.join(', ')}`);
  console.log(`[release-prep] Version: ${summary.version}`);
  console.log(`[release-prep] Build: ${summary.build}`);
  console.log(`[release-prep] Update date: ${summary.updateDate}`);
  console.log(`[release-prep] Daily build number: ${summary.buildNum}`);
  console.log(`[release-prep] Globals ${summary.webBuildRan ? 'updated' : 'reused'}: app_version=${summary.version}, update_version=${summary.updateDate}, build_num=${summary.buildNum}`);
  console.log(`[release-prep] Web build: ${summary.webBuildRan ? 'ran' : 'skipped'}`);
  console.log(`[release-prep] Platform dirs recreated: ${summary.recreated ? 'yes' : 'no'}`);
  console.log(`[release-prep] Asset generation: ${summary.assetsRan ? 'ran' : 'skipped'}`);
  console.log(`[release-prep] App IDs: ios=${IOS_APP_ID}, android=${ANDROID_APP_ID}`);
  console.log('[release-prep] Done.');
}

function parseArgs(argv) {
  const [platformArg, ...rest] = argv;
  const platform = (platformArg ?? '').toLowerCase().trim();
  if (platform !== 'ios' && platform !== 'android' && platform !== 'both') {
    fail('Usage: node scripts/release-prep.mjs <ios|android|both> --version <x.y.z> [--build <number>] [--recreate] [--skip-build] [--skip-assets]');
  }

  const opts = {
    platform,
    version: '',
    build: '',
    recreate: false,
    skipBuild: false,
    skipAssets: false,
    updateDate: '',
    buildNum: '',
  };

  for (let i = 0; i < rest.length; i += 1) {
    const a = rest[i];
    if (a === '--version') {
      opts.version = (rest[i + 1] ?? '').trim();
      i += 1;
    } else if (a === '--build') {
      opts.build = (rest[i + 1] ?? '').trim();
      i += 1;
    } else if (a === '--recreate') {
      opts.recreate = true;
    } else if (a === '--skip-build') {
      opts.skipBuild = true;
    } else if (a === '--skip-assets') {
      opts.skipAssets = true;
    } else if (a === '--update-stamp' || a === '--update-date') {
      opts.updateDate = (rest[i + 1] ?? '').trim();
      i += 1;
    } else if (a === '--build-num') {
      opts.buildNum = (rest[i + 1] ?? '').trim();
      i += 1;
    } else {
      fail(`Unknown argument: ${a}`);
    }
  }

  if (!opts.version) fail('Missing required --version argument (example: --version 7.0.1).');
  if (opts.build && !/^\d+$/.test(opts.build)) fail('Invalid --build argument (must be numeric).');
  if (opts.updateDate && !/^\d{8}(\d{2})?$/.test(opts.updateDate)) {
    fail('Invalid --update-date/--update-stamp format (expected YYYYMMDD or YYYYMMDDNN, e.g. 20260302 or 2026030201).');
  }
  if (opts.buildNum && !/^\d{2}$/.test(opts.buildNum)) {
    fail('Invalid --build-num format (expected two digits, e.g. 00 or 01).');
  }

  return opts;
}

function platformEnv(platform) {
  return {
    MOBILE_TARGET: platform,
    TADL_TARGET: platform,
    CAP_APP_ID: platform === 'ios' ? IOS_APP_ID : ANDROID_APP_ID,
  };
}

function preparePlatform(platform, opts, appName) {
  const env = platformEnv(platform);
  const appId = env.CAP_APP_ID;

  console.log(`[release-prep] Platform: ${platform}`);
  console.log(`[release-prep] App ID: ${appId}`);
  console.log(`[release-prep] App Name: ${appName}`);
  console.log(`[release-prep] Version: ${opts.version}`);
  console.log(`[release-prep] Build: ${opts.build}`);

  run('npx', ['cap', 'sync', platform], env);

  if (platform === 'ios') {
    updateIosProject(opts.version, opts.build, appId);
    ensureIosEntitlements();
    updateIosInfoPlistDisplayName(appName);
    ensureIosGitignore();
  } else {
    updateAndroidGradle(opts.version, opts.build, appId);
    updateAndroidStrings(appName);
    ensureAndroidManifestDeepLinks();
    ensureAndroidStyles();
    ensureAndroidVariables();
    ensureAndroidGitignore();
    ensureAndroidSigningExample();
  }

  if (!opts.skipAssets && existsSync(resolve('resources'))) {
    const ok = runAllowFail('npx', ['capacitor-assets', 'generate', `--${platform}`]);
    if (!ok) {
      fail(
        `Asset generation failed. Install with "npm i -D @capacitor/assets" and rerun (or pass --skip-assets).`,
      );
    }
  }
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const appName = APP_NAME;
  const currentGlobals = readCurrentGlobalsMeta();
  const versionWasDerived = !opts.build;
  const updateDateWasDerived = !opts.updateDate;
  const buildNumWasDerived = !opts.buildNum;
  let updateDate = opts.updateDate || (opts.skipBuild ? currentGlobals.updateVersion : defaultUpdateDate());
  let buildNum = opts.buildNum || (opts.skipBuild ? currentGlobals.buildNum : '');

  if (/^\d{10}$/.test(updateDate)) {
    buildNum = updateDate.slice(-2);
    updateDate = updateDate.slice(0, 8);
  }

  opts.build = opts.build || deriveBuildFromVersion(opts.version);
  buildNum = buildNum || nextBuildNum(currentGlobals.updateVersion, currentGlobals.buildNum, updateDate);

  if (opts.skipBuild) {
    try {
      assertWebBuildCurrent(process.cwd(), { version: opts.version, updateDate, buildNum });
    } catch (error) {
      fail(error.message);
    }
  }

  console.log(`[release-prep] Version: ${opts.version}`);
  console.log(`[release-prep] Build: ${opts.build}`);
  console.log(`[release-prep] Update date: ${updateDate}`);
  console.log(`[release-prep] Daily build number: ${buildNum}`);
  if (versionWasDerived) {
    console.log('[release-prep] Build was derived from the semantic version.');
  }
  if (updateDateWasDerived && !opts.skipBuild) {
    console.log('[release-prep] Update date defaulted to today.');
  }
  if (opts.skipBuild) {
    console.log('[release-prep] Reusing verified web assets and their existing version stamps.');
  } else if (buildNumWasDerived) {
    if (currentGlobals.updateVersion === updateDate) {
      console.log(`[release-prep] Daily build number incremented from existing globals value ${currentGlobals.buildNum}.`);
    } else {
      console.log('[release-prep] Daily build number reset to 00 for a new update date.');
    }
  }

  if (!opts.skipBuild) updateGlobalsVersion(opts.version, updateDate, buildNum);

  const platforms = opts.platform === 'both' ? ['ios', 'android'] : [opts.platform];
  const assetsRan = !opts.skipAssets && existsSync(resolve('resources'));

  if (!opts.skipBuild) {
    run('npm', ['run', 'build']);
  }

  if (opts.recreate) {
    recreatePlatforms(platforms, opts);
  } else {
    for (const platform of platforms) {
      if (existsSync(platform)) preparePlatform(platform, opts, appName);
      else recreatePlatforms([platform], opts);
    }
  }

  printSummary({
    appName,
    platforms,
    version: opts.version,
    build: opts.build,
    updateDate,
    buildNum,
    webBuildRan: !opts.skipBuild,
    recreated: opts.recreate,
    assetsRan,
  });
}

try {
  main();
} catch (error) {
  console.error(`\n[release-prep] ${error.message}`);
  process.exitCode = 1;
}
