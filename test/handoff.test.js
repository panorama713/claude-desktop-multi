'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-multi-handoff-'));
process.env.USERPROFILE = HOME;

const { createCollector, buildHandoff, startFolder, redact } = require('../src/main/transcript');
const remote = require('../src/main/remote');
const handoff = require('../src/main/handoff');

test.after(() => fs.rmSync(HOME, { recursive: true, force: true }));

const SID = '11111111-2222-4333-8444-555555555555';
const user = (text, extra = {}) => ({ type: 'user', cwd: '/w', message: { role: 'user', content: text }, ...extra });
const claude = (...content) => ({ type: 'assistant', cwd: '/w', message: { role: 'assistant', content } });

function build(records) {
  const c = createCollector();
  records.forEach((r) => c.add(typeof r === 'string' ? r : JSON.stringify(r)));
  return buildHandoff(c.state, { sessionId: SID, git: '' });
}

test('사람이 본 내용만 담는다', () => {
  const { text } = build([
    '잘린 줄"}',
    { type: 'custom-title', customTitle: '내 작업' },
    user('버그 고쳐줘<system-reminder>숨은 알림</system-reminder>', { origin: { kind: 'human' } }),
    claude({ type: 'thinking', thinking: '속생각', signature: 'SIG' }),
    claude({ type: 'text', text: '고쳤습니다' }, { type: 'tool_use', name: 'Edit', input: { file_path: '/w/a.js', new_string: '코드' } }),
    user([{ type: 'tool_result', content: '도구 출력' }]),
    user('다른 세션 말', { origin: { kind: 'peer' } }),
    user('<task-notification>알림</task-notification>'),
    user('요약 내용', { isCompactSummary: true }),
  ]);
  for (const s of ['내 작업', '버그 고쳐줘', '고쳤습니다', '/w/a.js', '요약 내용']) assert.ok(text.includes(s), s);
  for (const s of ['숨은 알림', '속생각', 'SIG', '도구 출력', '다른 세션 말', '알림</', '코드']) assert.ok(!text.includes(s), s);
});

test('긴 대화는 최근 것을 남기고 처음 요청을 따로 적는다', () => {
  const r = build([user('맨 처음 요청'), ...Array.from({ length: 50 }, (_, i) => user(`m${i} ${'가'.repeat(2000)}`))]);
  assert.ok(r.omitted > 0);
  assert.ok(r.text.includes('m49 ') && !r.text.includes('m0 ') && r.text.includes('맨 처음 요청'));
  assert.ok(r.text.length < 60_000);
});

test('작업 중 폴더를 옮겨도 시작 폴더를 찾는다', () => {
  const { add, state } = createCollector();
  for (const cwd of ['/home/a/my.app', '/home/a/my.app/sub']) add(JSON.stringify(user('x', { cwd })));
  assert.equal(startFolder(state, '-home-a-my-app'), '/home/a/my.app');
  assert.equal(startFolder(state, '-other'), '/home/a/my.app/sub');
});

test('비밀 값은 가리고 일반 문장은 둔다', () => {
  const secrets = [
    'sk-ant-api03-abcdefghijklmnop1234', 'ghp_abcdefghijklmnopqrstuvwxyz0123456789',
    'password: hunter22', '비밀번호는 hunter22', 'API_KEY="hunter22"', 'https://me:hunter22@host/x',
    'Authorization: Bearer abcdefghijklmnopqrstu', '-----BEGIN OPENSSH PRIVATE KEY-----\nhunter22\n-----END OPENSSH PRIVATE KEY-----',
  ];
  for (const s of secrets) {
    const r = redact(s);
    assert.equal(r.count, 1, s);
    assert.ok(!/hunter22|abcdefghijklmnop/.test(r.text), r.text);
  }
  for (const s of ['토큰 사용량이 많다', 'src/token.js 를 고침', 'e80394b 커밋', '비밀번호를 물어보면 넣는다', '인증번호는 슬랙에 적지 마세요']) {
    assert.deepEqual(redact(s), { text: s, count: 0 });
  }
});

test('서버 주소를 해석하고 옵션 주입을 막는다', () => {
  assert.deepEqual(remote.parseTarget('ssh -p 22713 doro@192.168.0.7'), { host: 'doro@192.168.0.7', port: 22713 });
  assert.deepEqual(remote.parseTarget('devbox'), { host: 'devbox', port: null });
  for (const bad of ['', '-oProxyCommand=calc', 'a b', 'h;calc', 'h&calc', '-p x h', 'ssh -p 99999 h']) {
    assert.throws(() => remote.parseTarget(bad), Error, bad);
  }
});

test('이 PC의 대화를 찾아 파일로 저장한다', async () => {
  const dir = path.join(HOME, '.claude', 'projects', '-w');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${SID}.jsonl`), [user('안녕'), claude({ type: 'text', text: '네' })].map((r) => JSON.stringify(r)).join('\n'));
  const [s] = await handoff.list('local');
  assert.equal(s.title, '안녕');
  const p = await handoff.preview('local', s.path);
  const file = await handoff.save('local', p.sessionId, p.text);
  assert.equal(fs.readFileSync(file, 'utf8'), p.text);
  assert.ok(handoff.firstMessage(file).includes(file));
  await assert.rejects(handoff.preview('local', '../../secret.jsonl'), /올바르지/);
  await assert.rejects(handoff.preview('remote', `x;rm/${SID}.jsonl`), /올바르지/);
});
