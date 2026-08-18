'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { localAppData } = require('./paths');

/**
 * Claude Desktop 실행 파일을 찾는다.
 *
 * 이 PC의 Claude는 MSIX 패키지로 설치돼 있고, 설치 경로에 버전이 박혀 있다:
 *   C:\Program Files\WindowsApps\Claude_1.32352.0.0_x64__pzs8sxrjxfjjc\app\Claude.exe
 * 앱이 업데이트되면 이 폴더명이 바뀌므로 경로를 캐시에 박아두면 안 된다.
 * 매번 패키지 정보에서 새로 해석하고, 결과는 짧게만 캐시한다.
 */

const PACKAGE_NAME = 'Claude';
const PUBLISHER_ID = 'pzs8sxrjxfjjc';
const CACHE_TTL_MS = 30_000;

let cache = null; // { exePath, resolvedAt, source }

function isExecutable(p) {
  try {
    return !!p && fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

/** 설치 폴더 안에서 실제 exe 위치를 찾는다. MSIX는 app\ 하위, 일부 빌드는 루트에 둔다. */
function exeInsideInstallDir(installDir) {
  const candidates = [
    path.join(installDir, 'app', 'Claude.exe'),
    path.join(installDir, 'Claude.exe'),
  ];
  return candidates.find(isExecutable) || null;
}

/** 1순위: Appx 패키지 등록 정보에서 설치 경로를 얻는다. */
function fromAppxPackage() {
  const script =
    `$p = Get-AppxPackage -Name '${PACKAGE_NAME}' | ` +
    `Sort-Object -Property Version -Descending | Select-Object -First 1; ` +
    `if ($p) { $p.InstallLocation }`;
  const out = execFileSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
    { encoding: 'utf8', timeout: 20_000, windowsHide: true }
  ).trim();
  return out ? exeInsideInstallDir(out) : null;
}

/**
 * 2순위: WindowsApps 디렉토리를 직접 훑는다.
 * PowerShell이 막혀 있거나 느릴 때의 대비책. 버전을 숫자로 비교해 최신 것을 고른다.
 */
function fromWindowsAppsScan() {
  const base = path.join(process.env.ProgramFiles || 'C:\Program Files', 'WindowsApps');
  const pattern = new RegExp(`^${PACKAGE_NAME}_([0-9.]+)_x64__${PUBLISHER_ID}$`, 'i');

  const matches = fs
    .readdirSync(base, { withFileTypes: true })
    .filter((e) => e.isDirectory() && pattern.test(e.name))
    .map((e) => ({ name: e.name, version: e.name.match(pattern)[1] }))
    .sort((a, b) => compareVersions(b.version, a.version));

  for (const m of matches) {
    const exe = exeInsideInstallDir(path.join(base, m.name));
    if (exe) return exe;
  }
  return null;
}

/** 3순위: MSIX가 아닌 전통적인 설치(예전 installer 방식). */
function fromClassicInstall() {
  const candidates = [
    path.join(localAppData(), 'AnthropicClaude', 'claude.exe'),
    path.join(localAppData(), 'Programs', 'Claude', 'Claude.exe'),
    path.join(process.env.ProgramFiles || 'C:\Program Files', 'Claude', 'Claude.exe'),
  ];
  return candidates.find(isExecutable) || null;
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
 * Claude.exe 절대 경로를 반환한다. 찾지 못하면 null.
 * @param {{force?: boolean}} [opts] force=true면 캐시를 무시하고 다시 찾는다.
 */
function resolve(opts = {}) {
  if (!opts.force && cache && Date.now() - cache.resolvedAt < CACHE_TTL_MS) {
    return cache.exePath;
  }

  const strategies = [
    ['appx', fromAppxPackage],
    ['scan', fromWindowsAppsScan],
    ['classic', fromClassicInstall],
  ];

  for (const [source, fn] of strategies) {
    let exePath = null;
    try {
      exePath = fn();
    } catch {
      // 이 전략은 이 환경에서 못 쓰는 것뿐이니 다음으로 넘어간다.
      continue;
    }
    if (exePath) {
      cache = { exePath, resolvedAt: Date.now(), source };
      return exePath;
    }
  }

  cache = null;
  return null;
}

/** UI에 진단 정보를 보여주기 위한 헬퍼. */
function describe() {
  const exePath = resolve();
  return {
    found: !!exePath,
    exePath,
    source: cache ? cache.source : null,
  };
}

module.exports = { resolve, describe };
