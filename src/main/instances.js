'use strict';

const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { normalizeForCompare, DEFAULT_PROFILE_DIR } = require('./paths');

const execFileAsync = promisify(execFile);

/**
 * 실행 중인 Claude Desktop 인스턴스를 프로필별로 매핑한다.
 *
 * 두 가지를 걸러내야 정확한 수가 나온다.
 *
 * 1) 자식 프로세스: Electron은 메인 하나에 렌더러/GPU/유틸리티를 여럿 띄우고,
 *    자식들도 --user-data-dir을 그대로 물고 있다. 자식에는 항상 --type=이 붙으므로
 *    그게 없는 것만이 메인 프로세스다.
 *
 * 2) Claude Code CLI: %APPDATA%\Claude\claude-code\<버전>\claude.exe 도 이름이 claude.exe라
 *    프로세스 이름만 보면 데스크톱 앱과 구분되지 않는다. 게다가 --user-data-dir이 없어서
 *    기본 계정으로 잘못 잡히고, 그대로 두면 "정지"가 사용자의 CLI 세션을 죽인다.
 *    실행 파일 경로로 배제한다.
 */

// 출력 인코딩을 UTF-8로 고정한다. 한글 Windows의 기본값(CP949)으로 받으면 사용자 이름에
// 한글이 있을 때 경로가 깨져서, 실행 중인 프로필이 '정지됨'으로 보인다.
const PS_QUERY = [
  "$ErrorActionPreference = 'Stop';",
  '[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false;',
  "$procs = @(Get-CimInstance Win32_Process -Filter \"Name='Claude.exe'\" |",
  'Select-Object ProcessId, CommandLine, ExecutablePath);',
  'ConvertTo-Json -InputObject $procs -Compress -Depth 3',
].join(' ');

function runPowerShell(script, timeout = 20_000) {
  return execFileAsync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
    { encoding: 'utf8', timeout, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }
  );
}

/** 커맨드라인을 Windows(CommandLineToArgvW)와 같은 규칙으로 인자 배열로 나눈다. */
function splitCommandLine(commandLine) {
  const args = [];
  let current = '';
  let inQuotes = false;
  let started = false;
  const s = String(commandLine || '');

  for (let i = 0; i < s.length; i++) {
    let backslashes = 0;
    while (s[i] === '\\') {
      backslashes++;
      i++;
    }
    if (backslashes) {
      started = true;
      // 백슬래시는 바로 뒤에 따옴표가 올 때만 이스케이프로 쓰인다.
      if (s[i] === '"') {
        current += '\\'.repeat(Math.floor(backslashes / 2));
        if (backslashes % 2) {
          current += '"';
          continue;
        }
      } else {
        current += '\\'.repeat(backslashes);
      }
      if (i >= s.length) break;
    }

    const ch = s[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
      started = true;
    } else if (!inQuotes && (ch === ' ' || ch === '\t')) {
      if (started) args.push(current);
      current = '';
      started = false;
    } else {
      current += ch;
      started = true;
    }
  }
  if (started) args.push(current);
  return args;
}

/**
 * --user-data-dir 값을 뽑는다. 경로에 공백이 있으면 인용부호가 인자 전체를 감싸기도 하고
 * ("--user-data-dir=C:\a b") 값만 감싸기도 한다(--user-data-dir="C:\a b").
 */
function extractUserDataDir(commandLine) {
  const prefix = '--user-data-dir=';
  const arg = splitCommandLine(commandLine).find((a) => a.startsWith(prefix));
  return arg ? arg.slice(prefix.length) || null : null;
}

function isMainProcess(commandLine) {
  return !!commandLine && !splitCommandLine(commandLine).some((a) => a.startsWith('--type='));
}

/** 데스크톱 앱이 아니라 번들된 Claude Code CLI인지 판별한다. */
function isBundledCli(executablePath) {
  // 경로 구분자를 통일한 뒤 문자열로 비교한다. 정규식으로 백슬래시를 다루면
  // 이스케이프가 한 겹만 어긋나도 조용히 매칭에 실패한다.
  const p = String(executablePath || '').split(path.win32.sep).join('/').toLowerCase();
  return p.includes('/claude-code/') || p.includes('/claude-code-vm/');
}

/**
 * 현재 떠 있는 메인 프로세스 목록을 반환한다.
 *
 * 조회에 실패하면 예외를 던진다. 빈 목록으로 넘기면 "모두 정지됨"으로 읽혀서
 * 켜져 있는 프로필의 삭제까지 허용된다. 떠 있는 프로세스가 없으면 '[]'가 온다.
 * @returns {Promise<Array<{pid:number, dir:string}>>} dir은 정규화된 userData 경로
 */
async function listRunning() {
  let parsed;
  try {
    const { stdout } = await runPowerShell(PS_QUERY);
    parsed = JSON.parse(stdout);
  } catch (err) {
    throw new Error('Claude 실행 상태를 확인하지 못했습니다. 잠시 뒤 다시 시도해 주세요.', {
      cause: err,
    });
  }

  // ConvertTo-Json은 원소가 하나면 배열을 벗겨버리는 경우가 있어 방어한다.
  const rows = Array.isArray(parsed) ? parsed : [parsed];

  return rows
    .filter((row) => row && isMainProcess(row.CommandLine) && !isBundledCli(row.ExecutablePath))
    .map((row) => {
      const raw = extractUserDataDir(row.CommandLine);
      // --user-data-dir이 없으면 Claude가 기본 경로를 쓰고 있다는 뜻 = 기본 계정.
      return {
        pid: Number(row.ProcessId),
        dir: normalizeForCompare(raw || DEFAULT_PROFILE_DIR),
      };
    })
    .filter((p) => Number.isFinite(p.pid));
}

/**
 * 프로필 목록에 실행 상태를 붙여 반환한다.
 * @param {Array<{id:string, dir:string}>} profiles
 * @returns {Promise<Record<string, {running:boolean, pids:number[]}>>} 프로필 id → 상태
 */
async function statusByProfile(profiles) {
  const running = await listRunning();
  const status = {};

  for (const profile of profiles) {
    const key = normalizeForCompare(profile.dir);
    const pids = running.filter((r) => r.dir === key).map((r) => r.pid);
    status[profile.id] = { running: pids.length > 0, pids };
  }

  return status;
}

/** 프로세스 트리를 통째로 종료한다. 메인만 죽이면 자식이 남을 수 있어 /T를 쓴다. */
async function stop(pids) {
  const results = [];
  for (const pid of pids) {
    try {
      await execFileAsync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], {
        windowsHide: true,
        timeout: 15_000,
      });
      results.push({ pid, ok: true });
    } catch (err) {
      results.push({ pid, ok: false, error: err.message });
    }
  }
  return results;
}

/** 해당 PID의 메인 창을 앞으로 가져온다. 최소화돼 있으면 복원까지 한다. */
async function focus(pid) {
  const script = `
    $ErrorActionPreference = 'Stop'
    Add-Type -Namespace Win -Name Api -MemberDefinition @'
      [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
      [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
      [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
'@
    $p = Get-Process -Id ${Number(pid)} -ErrorAction SilentlyContinue
    if ($p -and $p.MainWindowHandle -ne 0) {
      if ([Win.Api]::IsIconic($p.MainWindowHandle)) { [Win.Api]::ShowWindow($p.MainWindowHandle, 9) | Out-Null }
      [Win.Api]::SetForegroundWindow($p.MainWindowHandle) | Out-Null
    }
  `;
  try {
    await runPowerShell(script);
    return true;
  } catch {
    return false;
  }
}

module.exports = {
  listRunning,
  statusByProfile,
  stop,
  focus,
  splitCommandLine,
  extractUserDataDir,
  isMainProcess,
  isBundledCli,
};
