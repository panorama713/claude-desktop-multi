'use strict';

const path = require('node:path');
const { app, BrowserWindow, clipboard, ipcMain, shell, dialog } = require('electron');

const appLocator = require('./appLocator');
const profileStore = require('./profileStore');
const launcher = require('./launcher');
const instances = require('./instances');
const profileOps = require('./profileOps');
const diskLink = require('./diskLink');
const shortcuts = require('./shortcuts');
const deepLink = require('./deepLink');
const handoff = require('./handoff');
const remote = require('./remote');

let mainWindow = null;

/**
 * 바로가기(--launch <slug>)로 실행됐는지 확인한다.
 * 이 경우 관리 창을 띄우지 않고 해당 프로필만 실행하고 조용히 빠진다.
 */
function parseLaunchTarget(argv) {
  const idx = argv.findIndex((a) => a === '--launch' || a.startsWith('--launch='));
  if (idx === -1) return null;
  const arg = argv[idx];
  return arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : argv[idx + 1] || null;
}

/** 딥링크 핸들러로 불렸는지 확인한다. 인증 콜백(claude://...)이 여기로 들어온다. */
function parseDeepLink(argv) {
  const idx = argv.findIndex((a) => a === '--deeplink' || a.startsWith('--deeplink='));
  if (idx === -1) {
    // 핸들러 등록 형식이 바뀌었더라도 claude:// URL이 그냥 들어오면 받아준다.
    return argv.find((a) => a.startsWith(`${deepLink.PROTOCOL}://`)) || null;
  }
  const arg = argv[idx];
  const value = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : argv[idx + 1];
  return value || null;
}

/**
 * 인증 콜백을 로그인 진행 중인 프로필로 넘긴다.
 * 후보가 여럿이면 사용자에게 물어야 잘못된 계정으로 보내는 사고를 막을 수 있다.
 */
async function routeDeepLink(url) {
  if (!url) return;

  let pick;
  try {
    pick = await deepLink.pickTarget();
  } catch (err) {
    dialog.showErrorBox('로그인 콜백 전달 실패', err.message || String(err));
    return;
  }

  if (pick.ambiguous) {
    const names = pick.candidates.map((p) => p.name);
    const { response } = await dialog.showMessageBox({
      type: 'question',
      buttons: [...names, '취소'],
      cancelId: names.length,
      title: '어느 계정의 로그인인가요?',
      message: '로그인 대기 중인 프로필이 여러 개입니다.',
      detail: '방금 브라우저에서 로그인한 계정을 골라 주세요.',
    });
    if (response >= names.length) return;
    pick = { profile: pick.candidates[response] };
  }

  try {
    await deepLink.forward(pick.profile, url);
  } catch (err) {
    dialog.showErrorBox('딥링크 전달 실패', err.message);
  }
}

async function launchBySlug(slug) {
  try {
    const profile = profileStore.list().find((p) => p.slug === slug);
    if (!profile) throw new Error(`"${slug}" 프로필을 찾을 수 없습니다.`);
    await launcher.launch(profile);
    return true;
  } catch (err) {
    // 바로가기로 들어온 경로에는 창이 없다. 대화상자가 유일한 전달 수단이다.
    dialog.showErrorBox('실행 실패', err.message || String(err));
    return false;
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 880,
    height: 660,
    minWidth: 640,
    minHeight: 480,
    title: 'Claude 계정 관리자',
    backgroundColor: '#faf9f7',
    autoHideMenuBar: true,
    icon: path.join(__dirname, '..', '..', 'build', 'icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// 바로가기로 여러 번 실행돼도 관리 창은 하나만 유지한다.
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', async (_event, argv) => {
    // 인증 콜백이 여기로 들어온다. 관리 창은 이미 떠 있는 상태.
    const url = parseDeepLink(argv);
    if (url) {
      await routeDeepLink(url);
      return;
    }

    const slug = parseLaunchTarget(argv);
    if (slug) {
      await launchBySlug(slug);
      return;
    }
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    profileStore.ensureRoot();

    // 딥링크로 불려온 경우: 창을 띄우지 않고 전달만 하고 빠진다.
    const url = parseDeepLink(process.argv);
    if (url) {
      await routeDeepLink(url);
      app.quit();
      return;
    }

    const slug = parseLaunchTarget(process.argv);
    if (slug) {
      // 바로가기 경로: 창 없이 실행만 하고 종료.
      await launchBySlug(slug);
      app.quit();
      return;
    }

    createWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    app.quit();
  });
}

/* ---------------------------------- IPC ---------------------------------- */

/** 핸들러에서 던진 에러를 렌더러가 다루기 쉬운 형태로 감싼다. */
function handle(channel, fn) {
  ipcMain.handle(channel, async (_event, ...args) => {
    try {
      return { ok: true, data: await fn(...args) };
    } catch (err) {
      return { ok: false, error: err.message || String(err) };
    }
  });
}

handle('app:info', async () => ({
  locator: appLocator.describe(),
  version: app.getVersion(),
  root: profileStore.ROOT,
  deepLink: await deepLink.status(app.isPackaged, process.execPath),
}));

handle('deeplink:status', async () => deepLink.status(app.isPackaged, process.execPath));

handle('deeplink:register', async () => deepLink.register(app.isPackaged, process.execPath));

handle('deeplink:unregister', async () => {
  await deepLink.unregister(app.isPackaged, process.execPath);
  return deepLink.status(app.isPackaged, process.execPath);
});

handle('deeplink:openSettings', async () => {
  deepLink.openDefaultAppsSettings();
  return true;
});

handle('profiles:list', async () => {
  const profiles = profileStore.list();
  try {
    const status = await instances.statusByProfile(profiles);
    return profiles.map((p) => ({ ...p, ...status[p.id] }));
  } catch (err) {
    // 상태를 모르는 것과 정지된 것은 다르다. 목록은 보여주되 모른다고 표시한다.
    return profiles.map((p) => ({ ...p, running: false, pids: [], statusError: err.message }));
  }
});

handle('profiles:launch', async (id) => {
  const profile = profileStore.get(id);
  if (!profile) throw new Error('프로필을 찾을 수 없습니다.');
  return launcher.launch(profile);
});

handle('profiles:stop', async (id) => {
  const profile = profileStore.get(id);
  if (!profile) throw new Error('프로필을 찾을 수 없습니다.');
  const status = await instances.statusByProfile([profile]);
  const pids = status[profile.id].pids;
  if (!pids.length) throw new Error('실행 중이 아닙니다.');

  // 기본 계정을 정지하면 사용자가 지금 쓰고 있는 Claude 창과 그 안의 작업이
  // 통째로 사라진다. 이 관리 도구를 Claude 안에서 띄웠다면 자기 자신도 죽는다.
  const warning =
    profile.builtin
      ? '기본 계정 Claude를 강제 종료합니다.\n\n진행 중인 대화나 Claude Code 세션이 저장되지 않고 사라질 수 있습니다.'
      : `"${profile.name}" 프로필의 Claude를 강제 종료합니다.\n\n저장되지 않은 작업이 사라질 수 있습니다.`;

  const { response } = await dialog.showMessageBox(mainWindow, {
    type: 'warning',
    buttons: ['취소', '강제 종료'],
    defaultId: 0,
    cancelId: 0,
    title: '강제 종료 확인',
    message: warning,
  });
  if (response !== 1) return { cancelled: true };

  return instances.stop(pids);
});

handle('profiles:focus', async (id) => {
  const profile = profileStore.get(id);
  if (!profile) throw new Error('프로필을 찾을 수 없습니다.');
  const status = await instances.statusByProfile([profile]);
  const pid = status[profile.id].pids[0];
  if (!pid) throw new Error('실행 중이 아닙니다.');
  return instances.focus(pid);
});

handle('profiles:openFolder', async (id) => {
  const profile = profileStore.get(id);
  if (!profile) throw new Error('프로필을 찾을 수 없습니다.');
  await shell.openPath(profile.dir);
  return true;
});

handle('profiles:create', async ({ name, color, cloneFromId }) =>
  profileOps.createProfile({ name, color, cloneFromId })
);

handle('profiles:rename', async (id, name) => profileStore.update(id, { name }));

handle('profiles:delete', async (id) => {
  const profile = profileStore.get(id);
  if (!profile) throw new Error('프로필을 찾을 수 없습니다.');
  if (profile.builtin) throw new Error('기본 계정은 삭제할 수 없습니다.');

  // 수 GB가 날아가고 되돌릴 수 없다. 이름을 직접 입력하게 하는 대신
  // 최소한 지워질 대상과 결과를 명확히 보여주고 두 번 확인받는다.
  const { response } = await dialog.showMessageBox(mainWindow, {
    type: 'warning',
    buttons: ['취소', '삭제'],
    defaultId: 0,
    cancelId: 0,
    title: '프로필 삭제',
    message: `"${profile.name}" 프로필을 삭제할까요?`,
    detail:
      `${profile.dir}\n\n` +
      '이 계정의 로그인 상태, 대화 기록, 설정이 모두 사라집니다. 되돌릴 수 없습니다.\n' +
      '(공유 중인 VM 이미지 원본은 삭제되지 않습니다.)',
  });
  if (response !== 1) return { cancelled: true };

  return profileOps.deleteProfile(id);
});

handle('profiles:size', async (id) => {
  const profile = profileStore.get(id);
  if (!profile) throw new Error('프로필을 찾을 수 없습니다.');
  return profileOps.profileSize(profile.dir);
});

handle('profiles:sharing', async (id, enabled) => profileOps.setSharing(id, enabled));

handle('profiles:sharingStatus', async (id) => {
  const profile = profileStore.get(id);
  if (!profile) throw new Error('프로필을 찾을 수 없습니다.');
  return diskLink.status(profile.dir);
});

handle('profiles:createShortcut', async (id) => {
  const profile = profileStore.get(id);
  if (!profile) throw new Error('프로필을 찾을 수 없습니다.');
  if (profile.builtin) throw new Error('기본 계정은 이미 시작 메뉴에 있습니다.');
  return shortcuts.createDesktopShortcut(profile);
});

/* ------------------------------ 이어받기 ------------------------------ */

handle('handoff:target', async () => remote.formatTarget(remote.getTarget()));

handle('handoff:setTarget', async (target) => remote.formatTarget(remote.setTarget(target)));

// 비밀번호는 여기서 열리는 터미널에서 ssh가 직접 받는다. 앱은 보지 않는다.
handle('handoff:setup', async () => {
  const error = await shell.openPath(await remote.prepareSetup());
  if (error) throw new Error(error);
  return true;
});

handle('handoff:list', async (source) => handoff.list(source));

handle('handoff:preview', async (source, relPath) => handoff.preview(source, relPath));

handle('handoff:start', async ({ source, sessionId, text, profileId }) => {
  const profile = profileStore.get(profileId);
  if (!profile) throw new Error('프로필을 찾을 수 없습니다.');

  const file = await handoff.save(source, sessionId, text);
  const message = handoff.firstMessage(file);
  clipboard.writeText(message);

  // 파일은 이미 저장됐다. 창을 못 띄워도 직접 열어서 이어갈 수 있으므로 실패로 처리하지 않는다.
  let launchError = null;
  try {
    const status = await instances.statusByProfile([profile]);
    const pid = status[profile.id].pids[0];
    if (pid) await instances.focus(pid);
    else await launcher.launch(profile);
  } catch (err) {
    launchError = err.message || String(err);
  }
  return { file, message, launchError };
});

handle('handoff:copy', async (message) => {
  clipboard.writeText(String(message));
  return true;
});

module.exports = { parseLaunchTarget };
