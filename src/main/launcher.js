'use strict';

const fs = require('node:fs');
const appLocator = require('./appLocator');
const appLaunch = require('./appLaunch');
const profileStore = require('./profileStore');

/**
 * 지정한 프로필로 Claude Desktop을 띄운다.
 *
 * 핵심은 --user-data-dir 하나다. Electron/Chromium이 이 경로를 userData로 쓰기 때문에
 * 세션·쿠키·토큰이 전부 그 안에 갇히고, 단일 인스턴스 잠금도 경로별로 따로 걸린다.
 * 그래서 서로 다른 경로를 주면 여러 계정이 동시에 뜬다.
 *
 * 프로세스를 만드는 방법은 설치 형태에 따라 갈린다. appLaunch가 정한다.
 */
async function launch(profile) {
  if (!profile) throw new Error('프로필이 지정되지 않았습니다.');

  // 매번 새로 해석한다. MSIX가 업데이트되면 설치 경로의 버전 폴더명이 바뀐다.
  const app = appLocator.resolveApp({ force: true });
  if (!app) {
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

  const { pid, via } = await appLaunch.start(app, args);

  if (!profile.builtin) {
    try {
      profileStore.update(profile.id, { lastLaunchedAt: new Date().toISOString() });
    } catch {
      // 실행은 이미 성공했으므로 기록 실패로 사용자를 막지 않는다.
    }
  }

  return { pid, via, exePath: app.exePath, args };
}

module.exports = { launch };
