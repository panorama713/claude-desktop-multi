'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFile, spawn } = require('node:child_process');
const { promisify } = require('node:util');

const appLocator = require('./appLocator');
const appLaunch = require('./appLaunch');
const profileStore = require('./profileStore');
const instances = require('./instances');
const { ROOT } = require('./paths');

const execFileAsync = promisify(execFile);

/**
 * claude:// 딥링크를 올바른 프로필로 돌려보낸다.
 *
 * 왜 필요한가:
 * Google 로그인 같은 인증은 시스템 브라우저로 나갔다가 claude://... 로 돌아온다.
 * 그런데 Windows에 등록된 핸들러는 이렇게 생겼다.
 *
 *   "C:\Program Files\WindowsApps\Claude_<버전>_x64__...\app\Claude.exe" "%1"
 *
 * --user-data-dir이 없다. 그래서 콜백이 항상 기본 계정으로 가고, 기본 계정은 이미
 * 로그인돼 있으니 "suppressing duplicate argv"로 버린다. 보조 계정은 콜백을 영영
 * 못 받아서 로그인이 끝나지 않는다.
 *
 * 해결:
 * 핸들러를 이 관리 앱으로 바꿔서 URL을 받은 뒤, 지금 로그인 중인 프로필을 골라
 * Claude.exe --user-data-dir=<그 프로필> "<url>" 로 다시 던진다.
 * 해당 프로필은 이미 떠 있으므로 Electron의 단일 인스턴스 잠금이 argv를 그 창으로 전달한다.
 */

const PROTOCOL = 'claude';
const REG_KEY = `HKCU\\SOFTWARE\\Classes\\${PROTOCOL}`;
const REG_CMD_KEY = `${REG_KEY}\\shell\\open\\command`;
const BACKUP_FILE = path.join(ROOT, 'deeplink-backup.json');

/**
 * Classes\claude 를 덮어쓰는 것만으로는 부족하다.
 *
 * Claude Desktop은 MSIX 패키지라 프로토콜 등록이 패키지 매니페스트를 통해 이뤄지고,
 * 셸은 그쪽을 먼저 본다. 실제로 Classes\claude 를 미끼 스크립트로 바꿔놓고 claude:// 를
 * 호출해도 미끼는 전혀 불리지 않았다 — 레지스트리를 조용히 덮어쓰는 방식은 통하지 않는다.
 *
 * Windows가 인정하는 방법은 이 앱을 '기본 앱 후보'로 등록해서 사용자가 설정에서
 * 직접 고르게 하는 것이다. UserChoice 키에는 Windows가 검증하는 해시가 있어서
 * 프로그램이 몰래 쓰는 건 (의도적으로) 막혀 있다.
 */
const PROGID = 'ClaudeMultiURL';
const APP_REG_NAME = 'ClaudeMulti';
const CAPABILITIES_KEY = `HKCU\\SOFTWARE\\${APP_REG_NAME}\\Capabilities`;
const PROGID_CMD_KEY = `HKCU\\SOFTWARE\\Classes\\${PROGID}\\shell\\open\\command`;

/* --------------------------- 레지스트리 읽기/쓰기 --------------------------- */

/**
 * reg.exe 출력을 해석한다. 한글 Windows에서는 CP949로 나오므로 UTF-8로만 읽으면
 * 한글 사용자 이름이 든 경로가 깨져서, 등록한 명령이 늘 옛것(stale)으로 보인다.
 */
function decodeConsole(buffer) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    return new TextDecoder('euc-kr').decode(buffer);
  }
}

/** 키의 기본값을 읽는다. 없으면 null. */
async function readDefaultValue(key) {
  try {
    const { stdout } = await execFileAsync('reg.exe', ['query', key, '/ve'], {
      encoding: 'buffer',
      windowsHide: true,
      timeout: 10_000,
    });
    // "    (기본값)    REG_SZ    "C:\...\Claude.exe" "%1"" 형태에서 값만 뽑는다.
    const match = /REG_SZ\s+(.*)$/m.exec(decodeConsole(stdout));
    return match ? match[1].trim() : null;
  } catch {
    return null;
  }
}

function readHandler() {
  return readDefaultValue(REG_CMD_KEY);
}

async function writeHandler(command) {
  await execFileAsync(
    'reg.exe',
    ['add', REG_CMD_KEY, '/ve', '/t', 'REG_SZ', '/d', command, '/f'],
    { encoding: 'utf8', windowsHide: true, timeout: 10_000 }
  );
  // URL 프로토콜 키가 없으면 Windows가 이 스킴을 프로토콜로 인정하지 않는다.
  await execFileAsync(
    'reg.exe',
    ['add', REG_KEY, '/v', 'URL Protocol', '/t', 'REG_SZ', '/d', '', '/f'],
    { encoding: 'utf8', windowsHide: true, timeout: 10_000 }
  );
}

async function regAdd(key, valueName, data) {
  const args = ['add', key];
  if (valueName === null) args.push('/ve');
  else args.push('/v', valueName);
  args.push('/t', 'REG_SZ', '/d', data, '/f');
  await execFileAsync('reg.exe', args, { encoding: 'utf8', windowsHide: true, timeout: 10_000 });
}

/**
 * 이 앱을 claude:// 의 '기본 앱 후보'로 Windows에 등록한다.
 * 등록만으로는 아무것도 가로채지 않는다. 설정 > 앱 > 기본 앱 목록에 나타날 뿐이고,
 * 실제 전환은 사용자가 직접 선택해야 한다.
 */
async function registerAsCandidate(isPackaged, execPath) {
  const command = ownCommand(isPackaged, execPath);
  const exeName = path.basename(execPath);

  // 1) ProgId 본체 — 실제로 실행될 명령
  await regAdd(PROGID_CMD_KEY, null, command);
  await regAdd(`HKCU\\SOFTWARE\\Classes\\${PROGID}`, null, 'Claude Multi 로그인 콜백');
  await regAdd(`HKCU\\SOFTWARE\\Classes\\${PROGID}`, 'URL Protocol', '');
  await regAdd(`HKCU\\SOFTWARE\\Classes\\${PROGID}`, 'FriendlyTypeName', 'Claude Multi');

  // 2) Capabilities — '기본 앱' 설정 화면에 앱 항목으로 등장하게 한다
  await regAdd(CAPABILITIES_KEY, 'ApplicationName', 'Claude Multi');
  await regAdd(
    CAPABILITIES_KEY,
    'ApplicationDescription',
    'Claude 계정별 프로필 관리자 — 로그인 콜백을 해당 계정으로 전달합니다.'
  );
  await regAdd(`${CAPABILITIES_KEY}\\UrlAssociations`, PROTOCOL, PROGID);
  await regAdd(
    'HKCU\\SOFTWARE\\RegisteredApplications',
    APP_REG_NAME,
    `SOFTWARE\\${APP_REG_NAME}\\Capabilities`
  );

  // 3) OpenWithProgids — 프로토콜의 "다른 앱 선택" 목록에 후보로 올린다.
  //    Capabilities만으로는 Windows 11의 링크 유형 선택기에 나타나지 않는다.
  //    기존 등록을 덮어쓰는 게 아니라 후보를 하나 더하는 것이라 Claude 본체에는 영향이 없다.
  await regAdd(`HKCU\\SOFTWARE\\Classes\\${PROTOCOL}\\OpenWithProgids`, PROGID, '');

  // 4) Applications\<exe> — 프로토콜을 다룰 수 있는 앱이라고 셸에 알린다.
  //    SupportedProtocols가 있어야 "앱 선택" 목록에 실행 파일이 뜬다.
  const appKey = `HKCU\\SOFTWARE\\Classes\\Applications\\${exeName}`;
  await regAdd(`${appKey}\\shell\\open\\command`, null, command);
  await regAdd(appKey, 'FriendlyAppName', 'Claude Multi');
  await regAdd(`${appKey}\\SupportedProtocols`, PROTOCOL, '');

  return { progId: PROGID, command, exeName };
}

/** 사용자가 실제로 이 앱을 claude:// 기본 앱으로 골랐는지 확인한다. */
async function isDefaultHandler() {
  try {
    const { stdout } = await execFileAsync(
      'reg.exe',
      [
        'query',
        `HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Explorer\\UrlAssociations\\${PROTOCOL}\\UserChoice`,
        '/v',
        'ProgId',
      ],
      { encoding: 'utf8', windowsHide: true, timeout: 10_000 }
    );
    const match = /REG_SZ\s+(\S+)/.exec(stdout);
    return { chosen: match ? match[1] : null, isOurs: !!match && match[1] === PROGID };
  } catch {
    return { chosen: null, isOurs: false };
  }
}

/* ------------------------------ 우리 앱의 명령줄 ------------------------------ */

/**
 * 이 앱을 딥링크 핸들러로 부를 명령줄.
 * 개발 중에는 electron.exe가 프로젝트 폴더를 인자로 받고, 패키징 후에는 앱 exe가 직접 진입점이다.
 */
function ownCommand(isPackaged, execPath) {
  if (isPackaged) {
    return `"${execPath}" --deeplink "%1"`;
  }
  const projectRoot = path.resolve(__dirname, '..', '..');
  return `"${execPath}" "${projectRoot}" --deeplink "%1"`;
}

/* -------------------------------- 등록/해제 -------------------------------- */

function readBackup() {
  try {
    return JSON.parse(fs.readFileSync(BACKUP_FILE, 'utf8'));
  } catch {
    return null;
  }
}

function writeBackup(data) {
  fs.mkdirSync(ROOT, { recursive: true });
  const tmp = BACKUP_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, BACKUP_FILE);
}

async function status(isPackaged, execPath) {
  const current = await readHandler();
  const ours = ownCommand(isPackaged, execPath);
  const choice = await isDefaultHandler();
  const candidateCommand = await readDefaultValue(PROGID_CMD_KEY);

  return {
    current,
    expected: ours,
    // 기본 앱 후보로 등록됐는지 (경로까지 최신인지)
    candidateRegistered: !!candidateCommand,
    candidateStale: !!candidateCommand && candidateCommand !== ours,
    // 사용자가 실제로 이 앱을 골랐는지 — 이게 true여야 콜백이 우리에게 온다
    isDefault: choice.isOurs,
    chosenProgId: choice.chosen,
    backup: readBackup(),
  };
}

/**
 * 이 앱을 claude:// 기본 앱 후보로 등록한다.
 *
 * 여기까지가 프로그램이 할 수 있는 전부다. 마지막 전환은 Windows 설정에서
 * 사용자가 직접 해야 한다 — UserChoice에 OS가 검증하는 해시가 있어서,
 * 프로그램이 몰래 기본 앱을 바꾸는 건 의도적으로 막혀 있다.
 */
async function register(isPackaged, execPath) {
  const current = await readHandler();
  if (current && !readBackup()) {
    writeBackup({ original: current, savedAt: new Date().toISOString() });
  }

  await registerAsCandidate(isPackaged, execPath);
  return status(isPackaged, execPath);
}

/** 기본 앱 후보 등록을 지운다. 사용자가 고른 기본 앱 설정 자체는 건드리지 않는다. */
async function unregister(isPackaged, execPath) {
  const exeName = execPath ? path.basename(execPath) : null;

  const keys = [
    `HKCU\\SOFTWARE\\Classes\\${PROGID}`,
    `HKCU\\SOFTWARE\\${APP_REG_NAME}`,
  ];
  if (exeName) keys.push(`HKCU\\SOFTWARE\\Classes\\Applications\\${exeName}`);

  for (const key of keys) {
    try {
      await execFileAsync('reg.exe', ['delete', key, '/f'], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 10_000,
      });
    } catch {
      /* 이미 없으면 그만 */
    }
  }

  // 개별 값들 — 키 자체는 Claude 것이므로 우리가 넣은 값만 지운다.
  const values = [
    ['HKCU\\SOFTWARE\\RegisteredApplications', APP_REG_NAME],
    [`HKCU\\SOFTWARE\\Classes\\${PROTOCOL}\\OpenWithProgids`, PROGID],
  ];
  for (const [key, name] of values) {
    try {
      await execFileAsync('reg.exe', ['delete', key, '/v', name, '/f'], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 10_000,
      });
    } catch {
      /* 이미 없으면 그만 */
    }
  }

  try {
    fs.unlinkSync(BACKUP_FILE);
  } catch {
    /* 없어도 무방 */
  }
  return { removed: true };
}

/** Windows 설정의 기본 앱 화면을 연다. 사용자가 마지막 한 단계를 밟을 수 있게. */
function openDefaultAppsSettings() {
  const child = spawn('cmd.exe', ['/c', 'start', '', 'ms-settings:defaultapps'], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  child.unref();
}

/* --------------------------------- 라우팅 --------------------------------- */

/** config.json에 oauth 토큰이 있으면 로그인된 프로필로 본다. */
function isLoggedIn(profile) {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(profile.dir, 'config.json'), 'utf8'));
    return Object.keys(cfg).some((k) => k.startsWith('oauth:'));
  } catch {
    return false;
  }
}

/**
 * 이 URL을 받아야 할 프로필을 고른다.
 *
 * 규칙: 지금 떠 있으면서 아직 로그인 안 된 프로필이 로그인 진행 중인 프로필이다.
 * 그런 게 정확히 하나면 그리로 보내고, 없으면 원래대로 기본 계정으로 보낸다.
 * 둘 이상이면 어느 쪽인지 알 수 없으므로 호출부가 사용자에게 물어야 한다.
 */
async function pickTarget() {
  const profiles = profileStore.list();
  const running = await instances.statusByProfile(profiles);

  const candidates = profiles.filter(
    (p) => !p.builtin && running[p.id].running && !isLoggedIn(p)
  );

  if (candidates.length === 1) return { profile: candidates[0], ambiguous: false };
  if (candidates.length === 0) {
    return { profile: profileStore.DEFAULT_PROFILE, ambiguous: false, fellBack: true };
  }
  return { profile: null, ambiguous: true, candidates };
}

/**
 * URL을 지정한 프로필의 Claude로 전달한다.
 * 그 프로필이 이미 떠 있으면 단일 인스턴스 잠금이 argv를 기존 창으로 넘겨준다.
 */
async function forward(profile, url) {
  const app = appLocator.resolveApp({ force: true });
  if (!app) throw new Error('Claude Desktop 실행 파일을 찾을 수 없습니다.');

  const args = [];
  if (!profile.builtin) args.push(`--user-data-dir=${profile.dir}`);
  args.push(url);

  // MSIX 설치본은 exe를 직접 띄울 수 없다. appLaunch가 설치 형태를 보고 방법을 고른다.
  await appLaunch.start(app, args);
  return { profile: profile.name, exe: app.exePath, args };
}

module.exports = {
  PROTOCOL,
  PROGID,
  status,
  register,
  unregister,
  registerAsCandidate,
  isDefaultHandler,
  openDefaultAppsSettings,
  pickTarget,
  forward,
  isLoggedIn,
  ownCommand,
  decodeConsole,
  readHandler,
};
