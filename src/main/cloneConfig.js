'use strict';

const fs = require('node:fs');
const path = require('node:path');

/**
 * 기존 프로필의 "기능 설정"만 새 프로필로 옮긴다. 인증·계정 귀속 정보는 절대 옮기지 않는다.
 *
 * 화이트리스트 방식이다. 블랙리스트로 하면 앱이 업데이트되며 새 인증 키가 생겼을 때
 * 그게 조용히 복사되어 계정이 섞인다. 모르는 키는 무조건 두고 온다.
 *
 * 실제로 이 PC의 설정 파일을 조사해서 정한 목록:
 *   - config.json 에는 oauth:tokenCache / oauth:tokenCacheV2 / lastKnownAccountUuid 가 들어있다.
 *   - claude_desktop_config.json 에는 계정 UUID를 키로 쓰는 맵들이 있다
 *     (bypassPermissionsGateByAccount 등). 권한 우회 플래그라 특히 옮기면 안 된다.
 */

/** config.json 에서 가져올 키. 전부 계정과 무관한 앱 환경 설정이다. */
const CONFIG_JSON_KEYS = ['locale', 'userThemeMode', 'updaterLastSeenVersion'];

/** claude_desktop_config.json 최상위에서 가져올 키. */
const DESKTOP_CONFIG_KEYS = [
  'mcpServers', // MCP 서버 정의 — "같은 기능, 다른 계정"의 핵심
  'coworkUserFilesPath', // 로컬 작업 폴더 경로
];

/** claude_desktop_config.json 의 preferences 하위에서 가져올 키. 모두 스칼라 값. */
const PREFERENCE_KEYS = [
  'sidebarMode',
  'dockBounceEnabled',
  'coworkWebSearchEnabled',
  'coworkScheduledTasksEnabled',
  'ccdScheduledTasksEnabled',
  'coworkHipaaRestricted',
  'remoteToolsDeviceName',
];

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/**
 * 화이트리스트를 통과했더라도 계정 UUID가 섞인 키/값은 한 번 더 막는다.
 * 앞으로 앱이 위 목록의 키를 계정별 맵으로 바꿔도 조용히 새지 않도록 하는 안전망.
 */
function looksAccountScoped(key, value) {
  if (UUID_RE.test(key)) return true;
  if (/ByAccount$/i.test(key)) return true;
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return Object.keys(value).some((k) => UUID_RE.test(k));
  }
  return false;
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function writeJson(file, data) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

/** 화이트리스트에 있고 계정에 묶이지 않은 키만 추려낸다. */
function pick(source, allowedKeys, copied, label) {
  const out = {};
  if (!source || typeof source !== 'object') return out;

  for (const key of allowedKeys) {
    if (!(key in source)) continue;
    const value = source[key];
    if (value === undefined || value === null) continue;
    if (looksAccountScoped(key, value)) continue;
    out[key] = value;
    copied.push(`${label}${key}`);
  }
  return out;
}

/**
 * @param {string} sourceDir 복사해 올 프로필의 userData 경로
 * @param {string} targetDir 새로 만든 프로필의 userData 경로
 * @returns {{copied: string[], skipped: string[]}} 무엇을 옮겼는지 UI에 알려주기 위한 요약
 */
function cloneInto(sourceDir, targetDir) {
  const copied = [];
  const skipped = [];

  if (!fs.existsSync(sourceDir)) {
    return { copied, skipped: ['원본 프로필 폴더가 없습니다.'] };
  }
  fs.mkdirSync(targetDir, { recursive: true });

  // 1) config.json — 앱 환경 설정 일부만
  const srcConfig = readJson(path.join(sourceDir, 'config.json'));
  if (srcConfig) {
    const picked = pick(srcConfig, CONFIG_JSON_KEYS, copied, 'config.json: ');
    if (Object.keys(picked).length) {
      const targetFile = path.join(targetDir, 'config.json');
      writeJson(targetFile, { ...(readJson(targetFile) || {}), ...picked });
    }
    for (const key of Object.keys(srcConfig)) {
      if (!CONFIG_JSON_KEYS.includes(key)) skipped.push(`config.json: ${key}`);
    }
  }

  // 2) claude_desktop_config.json — MCP 서버 정의와 안전한 환경 설정만
  const srcDesktop = readJson(path.join(sourceDir, 'claude_desktop_config.json'));
  if (srcDesktop) {
    const picked = pick(srcDesktop, DESKTOP_CONFIG_KEYS, copied, 'claude_desktop_config.json: ');

    const prefs = pick(
      srcDesktop.preferences,
      PREFERENCE_KEYS,
      copied,
      'claude_desktop_config.json: preferences.'
    );
    if (Object.keys(prefs).length) picked.preferences = prefs;

    if (Object.keys(picked).length) {
      const targetFile = path.join(targetDir, 'claude_desktop_config.json');
      const existing = readJson(targetFile) || {};
      writeJson(targetFile, {
        ...existing,
        ...picked,
        preferences: { ...(existing.preferences || {}), ...(picked.preferences || {}) },
      });
    }

    for (const key of Object.keys(srcDesktop)) {
      if (!DESKTOP_CONFIG_KEYS.includes(key) && key !== 'preferences') {
        skipped.push(`claude_desktop_config.json: ${key}`);
      }
    }
    for (const key of Object.keys(srcDesktop.preferences || {})) {
      if (!PREFERENCE_KEYS.includes(key)) {
        skipped.push(`claude_desktop_config.json: preferences.${key}`);
      }
    }
  }

  return { copied, skipped };
}

module.exports = {
  cloneInto,
  looksAccountScoped,
  CONFIG_JSON_KEYS,
  DESKTOP_CONFIG_KEYS,
  PREFERENCE_KEYS,
};
