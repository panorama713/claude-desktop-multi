'use strict';

const os = require('node:os');
const path = require('node:path');

function localAppData() {
  return process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
}

function roamingAppData() {
  return process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
}

function userProfile() {
  return process.env.USERPROFILE || os.homedir();
}

/**
 * 이 도구가 관리하는 모든 데이터의 루트.
 *
 * %LOCALAPPDATA% 가 자연스러운 자리지만 거기 두지 않는다. 일부 환경에서는 AppData 트리
 * 전체(Temp 제외)가 리파스 포인트 통과를 막아서, 프로필 안에 만든 정션을 Win32 API가
 * 못 따라간다 — 정션 생성은 성공하는데 읽으려 하면 ENOENT/DirectoryNotFound가 난다.
 * 그러면 8.3GB짜리 VM 이미지 공유 기능이 통째로 죽는다.
 *
 * 사용자 홈 직하는 그 제약을 받지 않고, 사용자가 폴더를 직접 찾아가기도 쉽다.
 * (실제로 이 기능을 켤 때는 diskLink.probe로 해당 위치를 한 번 더 확인한다.)
 */
const ROOT = path.join(userProfile(), 'ClaudeMulti');
const PROFILES_DIR = path.join(ROOT, 'profiles');
const REGISTRY_FILE = path.join(ROOT, 'profiles.json');

/** Claude Desktop이 기본으로 쓰는 userData 경로. 기본 계정 프로필이 여기를 가리킨다. */
const DEFAULT_PROFILE_DIR = path.join(roamingAppData(), 'Claude');

/**
 * 경로 비교용 정규화. Windows는 대소문자를 구분하지 않고 후행 구분자가 붙을 수 있으므로
 * 실행 중인 프로세스의 --user-data-dir과 프로필 경로를 맞춰보려면 이걸 거쳐야 한다.
 */
function normalizeForCompare(p) {
  if (!p) return '';
  return path.resolve(p).replace(/[\/]+$/, '').toLowerCase();
}

module.exports = {
  ROOT,
  PROFILES_DIR,
  REGISTRY_FILE,
  DEFAULT_PROFILE_DIR,
  localAppData,
  roamingAppData,
  userProfile,
  normalizeForCompare,
};
