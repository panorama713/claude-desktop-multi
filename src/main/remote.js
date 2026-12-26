'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { ROOT } = require('./paths');

const execFileAsync = promisify(execFile);

/**
 * 작업 서버와의 SSH 연결. Windows에 들어 있는 ssh.exe를 그대로 쓴다.
 *
 * 창 없이 실행하므로 비밀번호를 물어볼 수 없다. 처음 한 번만 터미널을 열어
 * 사용자가 직접 비밀번호를 넣고 이 앱 전용 키를 등록하게 한다. 비밀번호는 앱을 거치지 않는다.
 */

const SETTINGS_FILE = path.join(ROOT, 'handoff.json');
const KEY_FILE = path.join(ROOT, 'ssh', 'id_ed25519');
const SETUP_FILE = path.join(ROOT, 'ssh', 'connect.cmd');

/** "doro@host", "ssh -p 2222 doro@host", ~/.ssh/config의 별칭을 받는다. */
function parseTarget(input) {
  const tokens = String(input || '').trim().split(/\s+/).filter(Boolean);
  if (tokens[0] === 'ssh') tokens.shift();
  let port = null;
  let host = null;
  while (tokens.length) {
    const t = tokens.shift();
    if (/^-p\d*$/.test(t)) port = Number(t.slice(2) || tokens.shift());
    else if (!host && /^[A-Za-z0-9_][A-Za-z0-9._@:-]*$/.test(t)) host = t;
    else throw new Error(`서버 주소를 이해하지 못했습니다: ${t}`);
  }
  if (!host) throw new Error('서버 주소를 입력해 주세요. 예: ssh -p 22 me@192.168.0.10');
  if (port !== null && !(Number.isInteger(port) && port > 0 && port < 65536)) {
    throw new Error('포트 번호가 올바르지 않습니다.');
  }
  return { host, port };
}

function formatTarget(target) {
  return target ? `ssh ${target.port ? `-p ${target.port} ` : ''}${target.host}` : '';
}

function getTarget() {
  try {
    const saved = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
    return saved.target ? parseTarget(saved.target) : null;
  } catch {
    return null;
  }
}

function setTarget(input) {
  const target = parseTarget(input);
  fs.mkdirSync(ROOT, { recursive: true });
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify({ target: formatTarget(target) }, null, 2), 'utf8');
  return target;
}

/** POSIX 셸용 단일 인용. */
const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

function explain(stderr, code) {
  const text = String(stderr || '');
  if (/REMOTE HOST IDENTIFICATION HAS CHANGED/.test(text)) {
    return '서버의 호스트 키가 예전과 다릅니다. 서버를 다시 설치한 게 아니라면 연결하지 마세요.';
  }
  if (/Permission denied|Host key verification failed/.test(text)) {
    return '서버에 아직 등록되지 않았습니다. "연결 등록"을 눌러 주세요.';
  }
  if (/timed out|refused|No route|Could not resolve|unreachable/i.test(text)) {
    return '서버에 연결할 수 없습니다. 주소와 네트워크를 확인해 주세요.';
  }
  return `서버 명령이 실패했습니다(${code}). ${text.trim().split('\n').pop() || ''}`.trim();
}

/**
 * 서버에서 셸 스크립트를 실행한다.
 * @param {string} script
 * @param {{input?:string, onLine?:(line:string)=>void, timeout?:number}} [opts]
 * @returns {Promise<string>} onLine이 없을 때의 전체 출력
 */
function run(script, { input = '', onLine, timeout = 120_000 } = {}) {
  const target = getTarget();
  if (!target) return Promise.reject(new Error('서버 주소를 먼저 저장해 주세요.'));

  const args = ['-C', '-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10'];
  if (fs.existsSync(KEY_FILE)) args.push('-i', KEY_FILE);
  if (target.port) args.push('-p', String(target.port));
  // 로그인 셸이 무엇이든 sh로 실행한다.
  args.push('--', target.host, `exec sh -c ${shq(script)}`);

  return new Promise((resolve, reject) => {
    // Windows의 ssh.exe는 일반 'pipe'로 띄우면 접속도 하기 전에 멈춘다(9.5p2에서 확인).
    // 비동기 I/O가 되는 'overlapped'여야 한다. 다른 OS에서는 'pipe'와 같다.
    const child = spawn('ssh', args, { windowsHide: true, stdio: ['overlapped', 'overlapped', 'overlapped'] });
    let rest = '';
    let out = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeout);

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      if (!onLine) {
        out += chunk;
        return;
      }
      const lines = (rest + chunk).split('\n');
      rest = lines.pop();
      lines.forEach(onLine);
    });
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + chunk).slice(-8_000);
    });
    child.stdin.on('error', () => {}); // 연결 실패 시의 EPIPE. 원인은 close에서 알린다.
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(
        err.code === 'ENOENT'
          ? new Error('ssh를 찾을 수 없습니다. Windows 설정 > 선택적 기능에서 "OpenSSH 클라이언트"를 설치해 주세요.')
          : err
      );
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (timedOut) return reject(new Error('서버 응답이 너무 오래 걸려 중단했습니다.'));
      if (code !== 0) return reject(new Error(explain(stderr, code)));
      if (onLine && rest) onLine(rest);
      resolve(out);
    });
    child.stdin.end(input);
  });
}

/** 등록용 배치 파일의 내용. 공개키만 들어가고 비밀번호는 터미널에서 ssh가 직접 받는다. */
function setupScript(target, publicKey) {
  const key = shq(publicKey.trim());
  const remote = [
    'umask 077',
    'mkdir -p ~/.ssh',
    'touch ~/.ssh/authorized_keys',
    `grep -qxF ${key} ~/.ssh/authorized_keys || { echo; echo ${key}; } >> ~/.ssh/authorized_keys`,
    'echo OK',
  ].join('; ');
  return [
    '@echo off',
    'chcp 65001 >nul',
    'title Claude Multi',
    'echo 서버에 이 앱의 접속 키를 등록합니다.',
    'echo 처음 연결이면 서버 지문을 확인한 뒤 yes 를 입력하고, 서버 비밀번호를 넣어 주세요.',
    'echo.',
    `${formatTarget(target)} "${remote}"`,
    'if errorlevel 1 (echo. & echo 등록하지 못했습니다. 위 메시지를 확인해 주세요.) else (echo. & echo 등록했습니다. 이 창을 닫고 앱에서 새로고침을 눌러 주세요.)',
    'pause >nul',
    '',
  ].join('\r\n');
}

/** 전용 키를 만들고, 사용자가 직접 실행할 등록 스크립트를 준비해 경로를 돌려준다. */
async function prepareSetup() {
  const target = getTarget();
  if (!target) throw new Error('서버 주소를 먼저 저장해 주세요.');
  fs.mkdirSync(path.dirname(KEY_FILE), { recursive: true });
  if (!fs.existsSync(KEY_FILE)) {
    await execFileAsync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'claude-multi', '-f', KEY_FILE], {
      windowsHide: true,
      timeout: 20_000,
    });
  }
  fs.writeFileSync(SETUP_FILE, setupScript(target, fs.readFileSync(`${KEY_FILE}.pub`, 'utf8')), 'utf8');
  return SETUP_FILE;
}

module.exports = { parseTarget, formatTarget, getTarget, setTarget, shq, run, setupScript, prepareSetup };
