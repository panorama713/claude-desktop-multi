'use strict';

const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');

const execFileAsync = promisify(execFile);

/**
 * Claude Desktop 프로세스를 실제로 띄우는 곳. 인자 조립은 호출부가 한다.
 *
 * MSIX(WindowsApps) 설치본은 exe를 직접 spawn할 수 없다.
 * 파일 ACL에 BUILTIN\Users의 Read&Execute가 있어도 CreateProcess는 거부된다 —
 * 패키지 앱은 identity 토큰을 붙여줄 앱 모델을 거쳐야만 뜨기 때문이다.
 * 그 결과가 사용자가 보던 `spawn EPERM`이었다.
 *
 * 대신 shell:AppsFolder\<AUMID>로 활성화한다. 이 경로는 인자를 그대로
 * 대상 exe의 커맨드라인에 넘겨주므로 --user-data-dir이 살아남는다 —
 * 프로필 분리가 전부 이 플래그에 달려 있으니 이 점이 중요하다.
 * (인자를 못 넘기는 explorer.exe shell:AppsFolder나 claude:// 프로토콜은 못 쓴다.)
 */

const APPS_FOLDER_PREFIX = 'shell:AppsFolder\\';

/**
 * CommandLineToArgvW가 되돌릴 수 있게 인자 하나를 인용한다.
 * PowerShell의 -ArgumentList는 문자열을 그대로 커맨드라인에 붙이므로 여기서 직접 해야 한다.
 */
function quoteWinArg(arg) {
  const s = String(arg);
  if (s.length > 0 && !/[\s"]/.test(s)) return s;
  // 따옴표 앞의 백슬래시는 배로 늘려야 이스케이프로 먹히지 않는다.
  // 닫는 따옴표 바로 앞의 후행 백슬래시도 같은 이유로 배가 필요하다.
  const body = s.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1');
  return '"' + body + '"';
}

/** PowerShell 단일 인용 문자열 안에 넣기 위한 이스케이프. */
function psQuote(s) {
  return String(s).replace(/'/g, "''");
}

function runPowerShell(script) {
  return execFileAsync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
    { encoding: 'utf8', windowsHide: true, timeout: 30_000 }
  );
}

/**
 * 앱 모델을 통해 띄운다(MSIX 전용).
 * PID는 얻을 수 없다. 셸이 대신 프로세스를 만들기 때문이다.
 * 실행 상태는 instances가 --user-data-dir로 다시 조회하므로 여기서 알 필요는 없다.
 */
async function startViaAppModel(aumid, args) {
  const target = APPS_FOLDER_PREFIX + aumid;
  const parts = ["Start-Process -FilePath '" + psQuote(target) + "'"];

  const cmdline = args.map(quoteWinArg).join(' ');
  // 인자가 없으면 -ArgumentList를 아예 빼야 한다. 빈 문자열은 Start-Process가 거부한다.
  if (cmdline) parts.push("-ArgumentList '" + psQuote(cmdline) + "'");

  // 오류 문구가 한글로 오므로 인코딩을 맞춰야 실패 창에서 읽을 수 있다.
  const setup =
    '[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false; ' +
    "$ErrorActionPreference = 'Stop'; ";
  await runPowerShell(setup + parts.join(' '));
  return { pid: null, via: 'appModel' };
}

/**
 * exe를 직접 띄운다(전통적인 설치본).
 *
 * detached + unref: 관리 도구를 닫아도 Claude는 계속 살아 있어야 한다.
 * spawn 실패는 예외가 아니라 error 이벤트로 온다. 리스너가 없으면 그대로
 * uncaught exception이 되므로(그게 EPERM이 대화상자로 튀어나오던 경로다)
 * Promise로 감싸서 호출부가 잡을 수 있게 한다.
 */
function startDirect(exePath, args) {
  return new Promise((resolve, reject) => {
    // shell을 쓰지 않으므로 공백이 들어간 경로도 Node가 알아서 인용 처리한다.
    const child = spawn(exePath, args, {
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
    });
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      resolve({ pid: child.pid, via: 'direct' });
    });
  });
}

/** 실패 원인을 사용자가 읽을 수 있는 문장으로 바꾼다. */
function explain(err, app) {
  const code = err && err.code;
  if (code === 'EPERM' || code === 'EACCES') {
    return new Error(
      'Windows가 Claude 실행을 거부했습니다(EPERM).\n' +
        '실행 파일: ' + app.exePath + '\n' +
        'MSIX(Microsoft Store) 설치본이면 앱 모델을 거쳐야 하는데 패키지 정보를 ' +
        '읽지 못했습니다. Claude를 한 번 정상 실행해 본 뒤 다시 시도해 주세요.'
    );
  }
  if (code === 'ENOENT') {
    return new Error('실행 파일이 사라졌습니다: ' + app.exePath);
  }
  return err;
}

/**
 * @param {{exePath:string, packaged:boolean, aumid:string|null}} app appLocator.resolveApp() 결과
 * @param {string[]} args Claude에 넘길 인자
 * @returns {Promise<{pid:number|null, via:'appModel'|'direct'}>}
 */
async function start(app, args = []) {
  if (!app || !app.exePath) throw new Error('Claude Desktop 실행 파일 정보가 없습니다.');

  if (app.packaged && app.aumid) return startViaAppModel(app.aumid, args);

  try {
    return await startDirect(app.exePath, args);
  } catch (err) {
    // 패키지 판별이 어긋난 경우의 마지막 보루. AUMID가 있으면 앱 모델로 한 번 더.
    if (app.aumid && (err.code === 'EPERM' || err.code === 'EACCES')) {
      return startViaAppModel(app.aumid, args);
    }
    throw explain(err, app);
  }
}

module.exports = { start, quoteWinArg };