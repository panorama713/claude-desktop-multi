'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { localAppData } = require('./paths');

/**
 * Claude Desktop을 어떻게 띄울지 해석한다.
 *
 * 이 PC의 Claude는 MSIX 패키지로 설치돼 있고, 설치 경로에 버전이 박혀 있다:
 *   C:\Program Files\WindowsApps\Claude_1.32352.0.0_x64__pzs8sxrjxfjjc\app\Claude.exe
 * 앱이 업데이트되면 이 폴더명이 바뀌므로 경로를 캐시에 박아두면 안 된다.
 * 매번 패키지 정보에서 새로 해석하고, 결과는 짧게만 캐시한다.
 *
 * 그리고 exe 경로만으로는 부족하다. WindowsApps 아래 exe는 BUILTIN\Users에
 * Read&Execute가 있어도 CreateProcess가 거부된다(ERROR_ACCESS_DENIED -> Node에서 EPERM).
 * 패키지 identity를 붙이려면 앱 모델을 거쳐야 하므로 AUMID
 * (PackageFamilyName!AppId)도 같이 해석해 둔다. 실제 실행은 appLaunch가 한다.
 */

const PACKAGE_NAME = 'Claude';
const PUBLISHER_ID = 'pzs8sxrjxfjjc';
// 매니페스트를 못 읽었을 때 쓸 Application Id. 지금까지 관측된 값은 계속 'Claude'다.
const DEFAULT_APP_ID = 'Claude';
const CACHE_TTL_MS = 30_000;
const PROGRAM_FILES_FALLBACK = 'C:\\Program Files';

let cache = null; // { app, resolvedAt }

function isExecutable(p) {
  try {
    return !!p && fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

/** exe가 MSIX 패키지 안에 들어있는지. 그렇다면 직접 spawn하면 EPERM이 난다. */
function isPackagedPath(p) {
  return String(p || '')
    .split(path.win32.sep)
    .join('/')
    .toLowerCase()
    .includes('/windowsapps/');
}

/** 설치 폴더 안에서 실제 exe 위치를 찾는다. MSIX는 app\ 하위, 일부 빌드는 루트에 둔다. */
function exeInsideInstallDir(installDir) {
  const candidates = [
    path.join(installDir, 'app', 'Claude.exe'),
    path.join(installDir, 'Claude.exe'),
  ];
  return candidates.find(isExecutable) || null;
}

/** 1순위: Appx 패키지 등록 정보에서 설치 경로와 AUMID를 얻는다. */
function fromAppxPackage() {
  const script = [
    `$p = Get-AppxPackage -Name '${PACKAGE_NAME}' |`,
    'Sort-Object -Property Version -Descending | Select-Object -First 1;',
    'if ($p) {',
    '  $appId = $null;',
    '  try {',
    '    $appId = ((Get-AppxPackageManifest -Package $p).Package.Applications.Application |',
    '      Select-Object -First 1).Id',
    '  } catch { };',
    '  [pscustomobject]@{',
    '    InstallLocation = $p.InstallLocation;',
    '    PackageFamilyName = $p.PackageFamilyName;',
    '    AppId = $appId',
    '  } | ConvertTo-Json -Compress',
    '}',
  ].join(' ');

  const out = execFileSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
    { encoding: 'utf8', timeout: 20_000, windowsHide: true }
  ).trim();
  if (!out) return null;

  const info = JSON.parse(out);
  const exePath = info.InstallLocation ? exeInsideInstallDir(info.InstallLocation) : null;
  if (!exePath) return null;

  const family = info.PackageFamilyName || `${PACKAGE_NAME}_${PUBLISHER_ID}`;
  return {
    exePath,
    packaged: true,
    aumid: `${family}!${info.AppId || DEFAULT_APP_ID}`,
  };
}

/**
 * 2순위: WindowsApps 디렉토리를 직접 훑는다.
 * PowerShell이 막혀 있거나 느릴 때의 대비책. 버전을 숫자로 비교해 최신 것을 고른다.
 * 폴더명이 <Name>_<Version>_<Arch>__<PublisherId> 꼴이라 AUMID도 여기서 조립할 수 있다.
 */
function fromWindowsAppsScan() {
  const base = path.join(process.env.ProgramFiles || PROGRAM_FILES_FALLBACK, 'WindowsApps');
  const pattern = new RegExp(`^${PACKAGE_NAME}_([0-9.]+)_x64__${PUBLISHER_ID}$`, 'i');

  const matches = fs
    .readdirSync(base, { withFileTypes: true })
    .filter((e) => e.isDirectory() && pattern.test(e.name))
    .map((e) => ({ name: e.name, version: e.name.match(pattern)[1] }))
    .sort((a, b) => compareVersions(b.version, a.version));

  for (const m of matches) {
    const exe = exeInsideInstallDir(path.join(base, m.name));
    if (exe) {
      return {
        exePath: exe,
        packaged: true,
        aumid: `${PACKAGE_NAME}_${PUBLISHER_ID}!${DEFAULT_APP_ID}`,
      };
    }
  }
  return null;
}

/** 3순위: MSIX가 아닌 전통적인 설치(예전 installer 방식). 이건 그냥 spawn하면 된다. */
function fromClassicInstall() {
  const candidates = [
    path.join(localAppData(), 'AnthropicClaude', 'claude.exe'),
    path.join(localAppData(), 'Programs', 'Claude', 'Claude.exe'),
    path.join(process.env.ProgramFiles || PROGRAM_FILES_FALLBACK, 'Claude', 'Claude.exe'),
  ];
  const exePath = candidates.find(isExecutable) || null;
  if (!exePath) return null;
  return { exePath, packaged: isPackagedPath(exePath), aumid: null };
}

function compareVersions(a, b) {
  const pa = String(a).split('.').map(Number);
  const pb = String(b).split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/**
 * 실행에 필요한 정보를 한 덩어리로 반환한다. 찾지 못하면 null.
 * @param {{force?: boolean}} [opts] force=true면 캐시를 무시하고 다시 찾는다.
 * @returns {{exePath:string, packaged:boolean, aumid:string|null, source:string}|null}
 */
function resolveApp(opts = {}) {
  if (!opts.force && cache && Date.now() - cache.resolvedAt < CACHE_TTL_MS) {
    return cache.app;
  }

  const strategies = [
    ['appx', fromAppxPackage],
    ['scan', fromWindowsAppsScan],
    ['classic', fromClassicInstall],
  ];

  for (const [source, fn] of strategies) {
    let found = null;
    try {
      found = fn();
    } catch {
      // 이 전략은 이 환경에서 못 쓰는 것뿐이니 다음으로 넘어간다.
      continue;
    }
    if (found && found.exePath) {
      const app = { ...found, source };
      cache = { app, resolvedAt: Date.now() };
      return app;
    }
  }

  cache = null;
  return null;
}

/**
 * Claude.exe 절대 경로를 반환한다. 찾지 못하면 null.
 * 아이콘 참조처럼 경로만 필요한 곳을 위한 얇은 래퍼다.
 */
function resolve(opts = {}) {
  const app = resolveApp(opts);
  return app ? app.exePath : null;
}

/** UI에 진단 정보를 보여주기 위한 헬퍼. */
function describe() {
  const app = resolveApp();
  return {
    found: !!app,
    exePath: app ? app.exePath : null,
    source: app ? app.source : null,
    packaged: app ? app.packaged : null,
    aumid: app ? app.aumid : null,
  };
}

module.exports = { resolve, resolveApp, describe };