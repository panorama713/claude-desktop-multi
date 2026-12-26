'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// 실제 사용자 폴더를 건드리지 않도록 모듈을 읽기 전에 홈을 임시 폴더로 바꾼다.
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-multi-test-'));
process.env.USERPROFILE = HOME;

const instances = require('../src/main/instances');
const store = require('../src/main/profileStore');
const deepLink = require('../src/main/deepLink');
const { quoteWinArg } = require('../src/main/appLaunch');
const { REGISTRY_FILE } = require('../src/main/paths');

test.after(() => fs.rmSync(HOME, { recursive: true, force: true }));

const EXE = '"C:\\Program Files\\WindowsApps\\Claude_1.0_x64__x\\app\\Claude.exe"';

test('프로필 경로를 인용 방식과 상관없이 읽는다', () => {
  for (const dir of ['C:\\Users\\kim\\p', 'C:\\Users\\홍 길동\\ClaudeMulti\\profiles\\work']) {
    assert.equal(instances.extractUserDataDir(`${EXE} ${quoteWinArg('--user-data-dir=' + dir)}`), dir);
    assert.equal(instances.extractUserDataDir(`${EXE} --type=gpu --user-data-dir="${dir}" --x`), dir);
  }
  assert.equal(instances.extractUserDataDir(EXE), null);
});

test('자식 프로세스만 거른다', () => {
  assert.equal(instances.isMainProcess(`${EXE} --user-data-dir=C:\\p`), true);
  assert.equal(instances.isMainProcess(`${EXE} --type=renderer --user-data-dir=C:\\p`), false);
  assert.equal(instances.isMainProcess(null), false);
});

test('인자 나누기는 quoteWinArg의 역이다', () => {
  const args = ['a', 'b c', 'C:\\x y\\', 'say "hi"', 'back\\\\"q', ''];
  assert.deepEqual(instances.splitCommandLine(args.map(quoteWinArg).join(' ')), args);
});

test('CP949로 온 레지스트리 출력을 읽는다', () => {
  const cp949 = Buffer.from([0xc8, 0xab, 0xb1, 0xe6, 0xb5, 0xbf]); // 홍길동
  assert.equal(deepLink.decodeConsole(cp949), '홍길동');
  assert.equal(deepLink.decodeConsole(Buffer.from('홍길동')), '홍길동');
});

test('깨진 프로필 목록은 백업으로 되살리고, 백업도 없으면 덮어쓰지 않는다', () => {
  const work = store.create({ name: 'work' });
  fs.writeFileSync(REGISTRY_FILE, '\0\0\0');
  assert.deepEqual(store.list().map((p) => p.id), ['default', work.id]);
  assert.ok(fs.readdirSync(store.ROOT).some((f) => f.includes('.broken-')));

  fs.writeFileSync(REGISTRY_FILE, '{');
  fs.writeFileSync(REGISTRY_FILE + '.bak', '{');
  assert.throws(() => store.create({ name: 'new' }), /읽을 수 없습니다/);
  assert.equal(fs.readFileSync(REGISTRY_FILE, 'utf8'), '{');
});
