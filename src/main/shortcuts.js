'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { app, shell } = require('electron');
const appLocator = require('./appLocator');

/**
 * 프로필별 바탕화면 바로가기.
 *
 * 바로가기가 Claude.exe를 직접 가리키게 하면 안 된다. MSIX 설치 경로에는 버전이 박혀 있어
 * (Claude_1.32352.0.0_x64__...) 앱이 업데이트되는 순간 모든 바로가기가 죽는다.
 * 대신 이 관리 앱을 --launch <slug>로 부르게 해서, 실행 시점에 경로를 새로 찾도록 한다.
 */

/**
 * 개발 중에는 electron.exe가 프로젝트 폴더를 인자로 받아 실행되고,
 * 패키징 후에는 앱 exe 자체가 진입점이 된다. 두 경우의 target/args가 다르다.
 */
function launcherCommand(slug) {
  if (app.isPackaged) {
    return { target: process.execPath, args: `--launch ${slug}` };
  }
  const projectRoot = path.resolve(__dirname, '..', '..');
  return { target: process.execPath, args: `"${projectRoot}" --launch ${slug}` };
}

/** 이 앱에 동봉된 아이콘 파일. 패키징 여부에 따라 위치가 다르다. */
function bundledIcon() {
  const candidates = app.isPackaged
    ? [
        path.join(process.resourcesPath, 'icon.ico'),
        path.join(path.dirname(process.execPath), 'resources', 'icon.ico'),
      ]
    : [path.resolve(__dirname, '..', '..', 'build', 'icon.ico')];
  return candidates.find((p) => fs.existsSync(p)) || null;
}

function shortcutPath(profileName) {
  // 파일명에 못 쓰는 문자만 걷어낸다. 한글 이름은 그대로 둔다.
  const safe = String(profileName).replace(/[\\/:*?"<>|]/g, '_').trim() || 'Claude';
  return path.join(app.getPath('desktop'), `Claude - ${safe}.lnk`);
}

/**
 * 바탕화면에 바로가기를 만든다.
 * @returns {{path: string}} 만들어진 .lnk 경로
 */
function createDesktopShortcut(profile) {
  const { target, args } = launcherCommand(profile.slug);
  const linkPath = shortcutPath(profile.name);

  const options = {
    target,
    args,
    description: `Claude Desktop - ${profile.name} 계정으로 실행`,
    cwd: path.dirname(target),
  };

  // 아이콘은 이 앱에 들어있는 것을 먼저 쓴다. .lnk는 아이콘 경로를 그대로 박아두기 때문에,
  // Claude 본체를 가리키면 MSIX가 업데이트되는 순간(버전 폴더명이 바뀜) 아이콘이 깨진다.
  const iconPath = bundledIcon() || appLocator.resolve();
  if (iconPath) {
    options.icon = iconPath;
    options.iconIndex = 0;
  }

  const ok = shell.writeShortcutLink(linkPath, 'create', options);
  if (!ok) throw new Error('바로가기를 만들지 못했습니다.');

  return { path: linkPath };
}

function removeDesktopShortcut(profile) {
  const linkPath = shortcutPath(profile.name);
  const fs = require('node:fs');
  try {
    fs.unlinkSync(linkPath);
    return { removed: true, path: linkPath };
  } catch {
    return { removed: false, path: linkPath };
  }
}

module.exports = { createDesktopShortcut, removeDesktopShortcut, shortcutPath };
