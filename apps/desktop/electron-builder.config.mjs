import { readFileSync } from 'node:fs';
import { PROJECT_META } from '@alpacawork/contract/project';

const webManifest = JSON.parse(
  readFileSync(new URL('../web/public/manifest.webmanifest', import.meta.url), 'utf8'),
);
const pwaIcon = webManifest.icons.find(item => item.sizes === '512x512' && item.purpose === 'any');
if (!pwaIcon) throw new Error('Expected a 512x512 purpose="any" icon in apps/web/public/manifest.webmanifest');
const appIconPath = `../web/public${pwaIcon.src}`;

// With a Developer ID certificate in CSC_LINK, the Mac app is signed with it and notarized. Without one
// (a pull request, a local build) it gets the ad-hoc signature that an Apple silicon Mac requires.
const macDeveloperId = Boolean(process.env.CSC_LINK);
const macEntitlements = 'build/entitlements.mac.plist';

// The app calls the system through koffi on Windows only.
const withoutKoffi = ['!**/node_modules/koffi{,/**}', '!**/node_modules/@koromix{,/**}'];

export default {
  appId: 'com.alpacakit.alpacawork',
  productName: PROJECT_META.name,
  copyright: PROJECT_META.copyright,
  icon: appIconPath,
  directories: {
    output: 'dist-packages',
  },
  files: [
    'dist/**',
    'src/**',
    // koffi runs without its sources.
    '!**/node_modules/koffi/{vendor,doc,lib}{,/**}',
    '!**/node_modules/koffi/src/koffi/{CMakeLists.txt,src/abi{,/**},src/*.{cc,hh,inc,def}}',
  ],
  extraResources: [
    { from: 'installers', to: 'installers' },
  ],
  npmRebuild: false,
  publish: {
    provider: 'github',
    owner: PROJECT_META.repository.owner,
    repo: PROJECT_META.repository.name,
  },
  // No version in the name: the READMEs link to releases/latest/download/<name>.
  artifactName: '${productName}-${os}-${arch}.${ext}',
  linux: {
    files: withoutKoffi,
    target: [
      { target: 'deb', arch: ['x64'] },
    ],
    icon: appIconPath,
    executableName: 'alpacawork-desktop',
    syncDesktopName: true,
    category: 'Development',
    synopsis: 'Run AI agents from one chat, follow progress, and review results',
    maintainer: PROJECT_META.author,
    vendor: PROJECT_META.repository.owner,
    desktop: {
      entry: {
        GenericName: 'AI Agent Manager',
        Keywords: 'alpacawork;AI;agent;orchestration;tasks;Claude;Codex;',
      },
    },
    extraResources: [
      { from: appIconPath, to: 'icon.png' },
    ],
  },
  deb: {
    packageName: 'alpacawork-desktop',
    packageCategory: 'devel',
  },
  mac: {
    files: withoutKoffi,
    target: [
      // People install from the disk image. An installed app updates itself from the zip.
      { target: 'dmg', arch: ['arm64'] },
      { target: 'zip', arch: ['arm64'] },
    ],
    // The web icon at Apple's 824 px plate size, centred in a transparent 1024 px canvas.
    icon: 'build/icon-macos.png',
    category: 'public.app-category.developer-tools',
    darkModeSupport: true,
    ...(macDeveloperId ? {} : { identity: '-' }),
    forceCodeSigning: macDeveloperId,
    hardenedRuntime: macDeveloperId,
    notarize: macDeveloperId,
    entitlements: macEntitlements,
    entitlementsInherit: macEntitlements,
    extendInfo: {
      CFBundleDevelopmentRegion: 'en',
      NSAudioCaptureUsageDescription: null,
      NSBluetoothAlwaysUsageDescription: null,
      NSBluetoothPeripheralUsageDescription: null,
      NSCameraUsageDescription: null,
      NSMicrophoneUsageDescription: 'alpacawork uses the microphone for voice input.',
    },
    extraFiles: [
      { from: 'build/macos-locales', to: 'Resources' },
    ],
  },
  dmg: {
    title: '${productName}',
    // White with an arrow between the two icons, and @2x beside it.
    background: 'build/disk-image.png',
    iconSize: 112,
    iconTextSize: 14,
    contents: [
      { x: 140, y: 140, type: 'file' },
      { x: 400, y: 140, type: 'link', path: '/Applications' },
    ],
    writeUpdateInfo: false,
  },
  win: {
    files: ['!**/node_modules/@koromix/koffi-{linux,darwin}-*{,/**}', '!**/koffi.lib'],
    target: [
      { target: 'nsis', arch: ['x64'] },
    ],
    icon: appIconPath,
    executableName: PROJECT_META.name,
    extraResources: [
      { from: appIconPath, to: 'icon.png' },
    ],
  },
  nsis: {
    include: 'build/installer.nsh',
    shortcutName: PROJECT_META.name,
    uninstallDisplayName: PROJECT_META.name,
    uninstallUrlInfoAbout: PROJECT_META.homepageUrl,
    uninstallUrlHelp: PROJECT_META.issuesUrl,
    uninstallUrlUpdateInfo: PROJECT_META.releasesUrl,
  },
};
