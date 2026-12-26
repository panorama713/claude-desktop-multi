'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { PROFILES_DIR, REGISTRY_FILE, ROOT, DEFAULT_PROFILE_DIR } = require('./paths');

/**
 * 프로필 레지스트리. profiles.json 하나로 모든 프로필 메타데이터를 관리한다.
 * 프로필 본체(userData)는 각 프로필의 dir에 들어가고, 여기에는 메타만 둔다.
 */

const REGISTRY_VERSION = 1;
const BACKUP_FILE = REGISTRY_FILE + '.bak';

/** 기본 계정은 Claude가 원래 쓰던 %APPDATA%\Claude를 그대로 가리키는 가상 프로필. 삭제 불가. */
const DEFAULT_PROFILE = Object.freeze({
  id: 'default',
  slug: 'default',
  name: '기본 계정',
  color: '#c96442',
  dir: DEFAULT_PROFILE_DIR,
  builtin: true,
  shared: [],
  createdAt: null,
  lastLaunchedAt: null,
});

const PALETTE = ['#c96442', '#4a7c9e', '#6b8e5a', '#9c6f9e', '#c9a13f', '#5a8a8a', '#a85f5f'];

function ensureRoot() {
  fs.mkdirSync(PROFILES_DIR, { recursive: true });
}

/**
 * 표시 이름을 디렉토리에 안전한 slug로 바꾼다.
 * 한글/공백/특수문자가 경로에 들어가면 Chromium 인자 처리에서 문제가 될 수 있으므로
 * ASCII만 남기고, 남는 게 없으면 해시로 대체한다.
 */
function slugify(name) {
  const base = String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  if (base) return base;
  return 'profile-' + crypto.randomBytes(3).toString('hex');
}

function uniqueSlug(name, taken) {
  const base = slugify(name);
  if (!taken.has(base) && base !== DEFAULT_PROFILE.slug) return base;
  for (let i = 2; i < 1000; i++) {
    const candidate = `${base}-${i}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${base}-${crypto.randomBytes(3).toString('hex')}`;
}

/** 레지스트리 내용을 해석한다. 형식이 맞지 않으면 null. */
function parseRegistry(raw) {
  try {
    const parsed = JSON.parse(raw.replace(/^\uFEFF/, '')); // 메모장이 붙이는 BOM은 무시한다
    return parsed && Array.isArray(parsed.profiles) ? parsed : null;
  } catch {
    return null;
  }
}

/** 파일이 없으면 null. 잠김·권한 같은 다른 오류는 "없음"과 다르므로 그대로 던진다. */
function readIfExists(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

/**
 * 깨진 레지스트리를 빈 목록으로 취급하면 다음 저장 때 기존 프로필이 전부 목록에서 사라진다.
 * 백업으로 되살리고, 그것도 안 되면 멈춘다. 깨진 파일은 지우지 않고 옆에 남겨 둔다.
 */
function readRegistry() {
  const raw = readIfExists(REGISTRY_FILE);
  const backupRaw = raw === null || !parseRegistry(raw) ? readIfExists(BACKUP_FILE) : null;

  if (raw === null && backupRaw === null) return { version: REGISTRY_VERSION, profiles: [] };

  const current = raw === null ? null : parseRegistry(raw);
  if (current) return current;

  const backup = backupRaw === null ? null : parseRegistry(backupRaw);
  if (!backup) {
    throw new Error(
      `프로필 목록 파일을 읽을 수 없습니다: ${REGISTRY_FILE}\n` +
        '프로필 폴더는 그대로 있습니다. 이 파일을 고치거나 다른 곳으로 옮긴 뒤 다시 실행해 주세요.'
    );
  }

  if (raw !== null) fs.renameSync(REGISTRY_FILE, `${REGISTRY_FILE}.broken-${Date.now()}`);
  writeAtomic(REGISTRY_FILE, backup);
  return backup;
}

/** 원자적 쓰기. 디스크까지 내려쓴 뒤 rename해서 전원이 꺼져도 빈 파일이 남지 않게 한다. */
function writeAtomic(file, data) {
  const tmp = file + '.tmp';
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeFileSync(fd, JSON.stringify(data, null, 2), 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
}

function writeRegistry(data) {
  ensureRoot();
  writeAtomic(REGISTRY_FILE, data);
  try {
    writeAtomic(BACKUP_FILE, data);
  } catch {
    // 본 파일은 이미 저장됐다. 백업 실패로 작업을 막지 않는다.
  }
}

/** 기본 계정을 맨 앞에 둔 전체 프로필 목록. */
function list() {
  return [DEFAULT_PROFILE, ...readRegistry().profiles];
}

function get(id) {
  return list().find((p) => p.id === id) || null;
}

function create({ name, color } = {}) {
  const displayName = String(name || '').trim();
  if (!displayName) throw new Error('프로필 이름을 입력해 주세요.');

  const registry = readRegistry();
  if (registry.profiles.some((p) => p.name === displayName) || displayName === DEFAULT_PROFILE.name) {
    throw new Error(`이미 "${displayName}" 이름의 프로필이 있습니다.`);
  }

  const taken = new Set(registry.profiles.map((p) => p.slug));
  const slug = uniqueSlug(displayName, taken);

  const profile = {
    id: crypto.randomUUID(),
    slug,
    name: displayName,
    color: color || PALETTE[registry.profiles.length % PALETTE.length],
    dir: path.join(PROFILES_DIR, slug),
    builtin: false,
    shared: [],
    createdAt: new Date().toISOString(),
    lastLaunchedAt: null,
  };

  fs.mkdirSync(profile.dir, { recursive: true });
  registry.profiles.push(profile);
  writeRegistry(registry);
  return profile;
}

/** 메타데이터만 수정한다. dir/slug/id는 바꾸지 않는다(경로 이동은 별도 작업). */
function update(id, patch) {
  const registry = readRegistry();
  const target = registry.profiles.find((p) => p.id === id);
  if (!target) throw new Error('프로필을 찾을 수 없습니다.');

  const allowed = ['name', 'color', 'shared', 'lastLaunchedAt'];
  for (const key of allowed) {
    if (key in patch) target[key] = patch[key];
  }

  if ('name' in patch) {
    const dupe = registry.profiles.some((p) => p.id !== id && p.name === target.name);
    if (dupe || target.name === DEFAULT_PROFILE.name) {
      throw new Error(`이미 "${target.name}" 이름의 프로필이 있습니다.`);
    }
  }

  writeRegistry(registry);
  return target;
}

/** 레지스트리에서만 제거한다. 디스크 삭제는 호출부(profileOps)에서 정션 해제 후 처리. */
function remove(id) {
  const registry = readRegistry();
  const idx = registry.profiles.findIndex((p) => p.id === id);
  if (idx === -1) throw new Error('프로필을 찾을 수 없습니다.');
  const [removed] = registry.profiles.splice(idx, 1);
  writeRegistry(registry);
  return removed;
}

module.exports = {
  DEFAULT_PROFILE,
  PALETTE,
  ROOT,
  list,
  get,
  create,
  update,
  remove,
  slugify,
  ensureRoot,
};
