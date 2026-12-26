'use strict';

const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const { userProfile } = require('./paths');
const { createCollector, buildHandoff, startFolder } = require('./transcript');
const remote = require('./remote');

const execFileAsync = promisify(execFile);

/**
 * "다른 계정으로 이어받기". 이 PC나 작업 서버의 Claude Code 대화를 골라 인수인계 파일을 만든다.
 * 원본 기록은 읽기만 하고, 파일은 대화가 있던 컴퓨터에 저장한다(새 대화도 거기서 열리므로).
 */

const MAX_SESSIONS = 40;
const TAIL_BYTES = 400_000;
const HEAD_BYTES = 200_000; // 시작 폴더는 기록 앞쪽에 있다
// "<프로젝트 폴더>/<세션 ID>.jsonl". 셸 명령에 들어가므로 이 꼴이 아니면 받지 않는다.
const SESSION_PATH = /^[A-Za-z0-9._-]+\/([0-9a-f]{8}-[0-9a-f-]{27})\.jsonl$/i;

const localClaudeDir = () => path.join(userProfile(), '.claude');
const REMOTE_CLAUDE_DIR = '"${CLAUDE_CONFIG_DIR:-$HOME/.claude}"';

function sessionIdOf(relPath) {
  const match = SESSION_PATH.exec(String(relPath || ''));
  if (!match) throw new Error('대화 경로가 올바르지 않습니다.');
  return match[1];
}

/** 기록 앞뒤 일부에서 목록에 보여줄 제목과 폴더를 뽑는다. */
function describe(relPath, lines) {
  const { add, state } = createCollector();
  lines.forEach(add);
  const lastUser = state.messages.filter((m) => m.role === 'user').pop();
  return {
    title: state.title || (lastUser ? lastUser.text.split('\n')[0].slice(0, 80) : '제목 없는 대화'),
    cwd: startFolder(state, relPath.split('/')[0]),
  };
}

async function listLocal() {
  const base = path.join(localClaudeDir(), 'projects');
  const found = [];
  for (const project of await fs.promises.readdir(base).catch(() => [])) {
    for (const file of await fs.promises.readdir(path.join(base, project)).catch(() => [])) {
      const rel = `${project}/${file}`;
      if (!SESSION_PATH.test(rel)) continue;
      const stat = await fs.promises.stat(path.join(base, project, file)).catch(() => null);
      if (stat && stat.size) found.push({ path: rel, updatedAt: stat.mtimeMs, size: stat.size });
    }
  }
  found.sort((a, b) => b.updatedAt - a.updatedAt);

  return Promise.all(
    found.slice(0, MAX_SESSIONS).map(async (s) => {
      const handle = await fs.promises.open(path.join(base, s.path));
      try {
        const read = async (max, fromEnd) => {
          const length = Math.min(s.size, max);
          const { buffer } = await handle.read(Buffer.alloc(length), 0, length, fromEnd ? s.size - length : 0);
          return buffer.toString('utf8').split('\n');
        };
        const lines = [...(await read(HEAD_BYTES, false)), ...(await read(TAIL_BYTES, true))];
        return { ...s, ...describe(s.path, lines) };
      } finally {
        await handle.close();
      }
    })
  );
}

const MARK = '@@claude-multi-session';

async function listRemote() {
  // 끝부분에서 필요한 줄만 보낸다. 도구 출력까지 받으면 대화마다 수백 KB가 된다.
  const script = `
cd ${REMOTE_CLAUDE_DIR}/projects 2>/dev/null || exit 0
ls -t -- */*.jsonl 2>/dev/null | head -n ${MAX_SESSIONS} | while IFS= read -r f; do
  t=$(stat -c %Y -- "$f" 2>/dev/null || stat -f %m -- "$f")
  printf '\\n%s %s %s\\n' '${MARK}' "$t" "$f"
  head -c ${HEAD_BYTES} -- "$f" | grep -aoE '"cwd":"[^"]*"' | head -n 1 | sed 's/.*/{"type":"user",&}/'
  tail -c ${TAIL_BYTES} -- "$f" | grep -aE '"type":"(custom-title|ai-title)"' | tail -n 2
  tail -c ${TAIL_BYTES} -- "$f" | grep -aE '"type":"user"' | grep -avE '"type":"(tool_result|api-request)' | tail -n 10 | cut -c1-20000
done
exit 0`;
  const out = await remote.run(script);
  return out
    .split(`\n${MARK} `)
    .slice(1)
    .map((block) => {
      const [head, ...lines] = block.split('\n');
      const space = head.indexOf(' ');
      const relPath = head.slice(space + 1);
      return {
        path: relPath,
        updatedAt: Number(head.slice(0, space)) * 1000,
        ...describe(relPath, lines),
      };
    })
    .filter((s) => SESSION_PATH.test(s.path));
}

function list(source) {
  return source === 'remote' ? listRemote() : listLocal();
}

const GIT_COMMANDS = [
  ['status', '--short', '--branch'],
  ['diff', 'HEAD', '--stat'],
  ['log', '-5', '--oneline'],
];

async function localGit(cwd) {
  const out = [];
  for (const args of GIT_COMMANDS) {
    try {
      const { stdout } = await execFileAsync('git', ['-C', cwd, '-c', 'core.quotepath=off', ...args], { windowsHide: true, timeout: 15_000 });
      if (stdout.trim()) out.push(stdout.trimEnd());
    } catch {
      return ''; // git이 없거나 저장소가 아니다
    }
  }
  return out.join('\n\n');
}

function remoteGit(cwd) {
  const git = GIT_COMMANDS.map((a) => `git -C "$d" -c core.quotepath=off ${a.join(' ')} 2>/dev/null && echo`).join('; ');
  return remote.run(`d=${remote.shq(cwd)}; ${git}; exit 0`, { timeout: 30_000 }).catch(() => '');
}

async function readTranscript(source, relPath) {
  const { add, state } = createCollector();
  if (source === 'remote') {
    // 기록 하나가 수백 MB일 수 있다. 대화가 아닌 줄은 서버에서 걸러낸다.
    await remote.run(
      `cd ${REMOTE_CLAUDE_DIR}/projects && [ -r ${remote.shq(relPath)} ] || exit 1
grep -aE '"type":"(user|assistant|custom-title|ai-title)"' -- ${remote.shq(relPath)} | grep -avE '"type":"(tool_result|api-request)' | tail -c 30000000
exit 0`,
      { onLine: add }
    );
  } else {
    const input = fs.createReadStream(path.join(localClaudeDir(), 'projects', relPath), 'utf8');
    for await (const line of readline.createInterface({ input, crlfDelay: Infinity })) add(line);
  }
  return state;
}

/** 파일을 저장하기 전에 사용자가 볼 수 있도록 내용만 만든다. */
async function preview(source, relPath) {
  const sessionId = sessionIdOf(relPath);
  const state = await readTranscript(source, relPath);
  if (!state.messages.length && !state.summary) throw new Error('이 대화에는 옮길 내용이 없습니다.');
  const git = state.cwd ? await (source === 'remote' ? remoteGit(state.cwd) : localGit(state.cwd)) : '';
  const folder = startFolder(state, relPath.split('/')[0]);
  return { ...buildHandoff(state, { sessionId, folder, git }), cwd: folder, sessionId };
}

/** 인수인계 파일을 저장하고 전체 경로를 돌려준다. */
async function save(source, sessionId, text, now = new Date()) {
  sessionIdOf(`x/${sessionId}.jsonl`);
  const stamp = now.toISOString().replace(/\D/g, '').slice(0, 14);
  const name = `${stamp}-${sessionId.slice(0, 8)}.md`;

  if (source === 'remote') {
    const out = await remote.run(
      `umask 077; d=${REMOTE_CLAUDE_DIR}/handoffs; mkdir -p "$d" && cat > "$d/${name}" && printf '%s' "$d/${name}"`,
      { input: text }
    );
    return out.trim();
  }
  const dir = path.join(localClaudeDir(), 'handoffs');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  fs.writeFileSync(file, text, 'utf8');
  return file;
}

function firstMessage(file) {
  return (
    `${file} 파일을 끝까지 읽어줘. 다른 계정에서 하던 작업의 인수인계야. ` +
    '실제 파일 상태와 맞는지 확인하고, 어디까지 됐고 다음에 뭘 할지 짧게 정리해줘. 작업은 내가 말하면 시작해줘.'
  );
}

module.exports = { list, preview, save, firstMessage };
