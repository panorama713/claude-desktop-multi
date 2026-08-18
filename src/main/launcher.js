'use strict';

const fs = require('node:fs');
const { spawn } = require('node:child_process');
const appLocator = require('./appLocator');
const profileStore = require('./profileStore');

/**
 * 지정한 프로필로 Claude Desktop을 띄운다.
 *
 * 핵심은 --user-data-dir 하나다. Electron/Chromium이 이 경로를 userData로 쓰기 때문에
 * 세션·쿠키·토큰이 전부 그 안에 갇히고, 단일 인스턴스 잠금도 경로별로 따로 걸린다.
 * 그래서 서로 다른 경로를 주면 여러 계정이 동시에 뜬다.
 */
function launch(profile) {
  if (!profile) throw new Error('프로필이 지정되지 않았습니다.');

  // 매번 새로 해석한다. MSIX가 업데이트되면 설치 경로의 버전 폴더명이 바뀐다.
  const exePath = appLocator.resolve({ force: true });
  if (!exePath) {
    throw new Error(
      'Claude Desktop 실행 파일을 찾을 수 없습니다. 앱이 설치돼 있는지 확인해 주세요.'
    );
  }

  const args = [];
  if (!profile.builtin) {
    // 기본 계정은 플래그 없이 띄운다. Claude가 알아서 %APPDATA%\Claude를 쓴다.
    fs.mkdirSync(profile.dir, { recursive: true });
    args.push(`--user-data-dir=${profile.dir}`);
  }

  // detached + unref: 관리 도구를 닫아도 Claude는 계속 살아 있어야 한다.
  // shell을 쓰지 않으므로 공백이 들어간 경로도 Node가 알아서 인용 처리한다.
  const child = spawn(exePath, args, {
    detached: true,
    stdio: 'ignore',
    windowsHide: false,
  });
  child.unref();

  if (!profile.builtin) {
    try {
      profileStore.update(profile.id, { lastLaunchedAt: new Date().toISOString() });
    } catch {
      // 실행은 이미 성공했으므로 기록 실패로 사용자를 막지 않는다.
    }
  }

  return { pid: child.pid, exePath, args };
}

module.exports = { launch };
