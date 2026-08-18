'use strict';

const fs = require('node:fs');
const path = require('node:path');

const profileStore = require('./profileStore');
const cloneConfig = require('./cloneConfig');
const diskLink = require('./diskLink');
const instances = require('./instances');
const { PROFILES_DIR } = require('./paths');

/**
 * 프로필 생성/삭제처럼 여러 모듈이 얽히고 되돌리기 어려운 작업을 모아둔 곳.
 * 특히 삭제는 수 GB를 지우는 동작이라 방어를 겹겹이 둔다.
 */

/**
 * 새 프로필을 만들고, 요청하면 기존 프로필의 기능 설정을 옮겨온다.
 * @param {{name:string, color?:string, cloneFromId?:string}} opts
 */
function createProfile({ name, color, cloneFromId } = {}) {
  const profile = profileStore.create({ name, color });

  let clone = null;
  if (cloneFromId) {
    const source = profileStore.get(cloneFromId);
    if (!source) {
      // 프로필 자체는 이미 만들어졌으니 실패시키지 않고 알리기만 한다.
      clone = { copied: [], skipped: ['원본 프로필을 찾을 수 없어 설정을 복사하지 않았습니다.'] };
    } else {
      clone = cloneConfig.cloneInto(source.dir, profile.dir);
    }
  }

  return { profile, clone };
}

/** 삭제 대상 경로가 정말 우리가 관리하는 프로필 폴더 안인지 확인한다. */
function assertInsideProfilesDir(dir) {
  const rel = path.relative(PROFILES_DIR, path.resolve(dir));
  const inside = rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
  if (!inside) {
    throw new Error(`안전하지 않은 삭제 경로입니다: ${dir}`);
  }
}

/**
 * 프로필을 완전히 삭제한다. 되돌릴 수 없다.
 *
 * 순서가 중요하다. 정션을 먼저 끊지 않고 재귀 삭제하면 공유 원본(최대 8.3GB)까지
 * 딸려 지워질 수 있다.
 */
async function deleteProfile(id) {
  const profile = profileStore.get(id);
  if (!profile) throw new Error('프로필을 찾을 수 없습니다.');
  if (profile.builtin) throw new Error('기본 계정은 삭제할 수 없습니다.');

  // 실행 중이면 파일이 잠겨 있어 삭제가 반쯤 되다 만다.
  const status = await instances.statusByProfile([profile]);
  if (status[profile.id].running) {
    throw new Error('실행 중인 프로필은 삭제할 수 없습니다. 먼저 정지해 주세요.');
  }

  assertInsideProfilesDir(profile.dir);

  // 1) 공유 링크부터 끊는다.
  const unlinked = diskLink.unlink(profile.dir);

  // 2) 정말 다 끊겼는지 확인한 뒤에만 지운다.
  const remaining = diskLink.status(profile.dir).filter((s) => s.linked);
  if (remaining.length) {
    throw new Error(
      `공유 링크가 남아 있어 삭제를 중단했습니다: ${remaining.map((r) => r.name).join(', ')}`
    );
  }

  // 3) 이제 안전하게 삭제.
  fs.rmSync(profile.dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 300 });

  profileStore.remove(id);
  return { unlinked };
}

/**
 * 프로필이 차지하는 실제 용량. 정션은 따라 들어가지 않는다(원본 용량을 중복 계산하지 않기 위해).
 * 9GB짜리 폴더를 훑으면 수 초 걸리므로 사용자가 요청할 때만 부른다.
 */
function profileSize(dir) {
  let total = 0;
  let linkedSkipped = 0;

  const walk = (current) => {
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return; // 접근 불가한 항목은 건너뛴다
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isSymbolicLink()) {
        linkedSkipped++;
        continue;
      }
      if (entry.isDirectory()) {
        walk(full);
      } else {
        try {
          total += fs.statSync(full).size;
        } catch {
          /* 읽는 중 사라진 파일 */
        }
      }
    }
  };

  walk(dir);
  return { bytes: total, linkedSkipped };
}

/** 공유 링크를 켜고 끈다. 실행 중에는 파일이 잠겨 있어 막는다. */
async function setSharing(id, enabled) {
  const profile = profileStore.get(id);
  if (!profile) throw new Error('프로필을 찾을 수 없습니다.');
  if (profile.builtin) throw new Error('기본 계정은 공유 설정을 바꿀 수 없습니다.');

  const status = await instances.statusByProfile([profile]);
  if (status[profile.id].running) {
    throw new Error('실행 중에는 공유 설정을 바꿀 수 없습니다. 먼저 정지해 주세요.');
  }

  if (enabled) {
    // 이 위치에서 정션이 통과되는지 먼저 확인한다. 안 되는 환경이면 반쯤 걸린 링크를
    // 남기느니 아무것도 하지 않고 이유를 알려주는 편이 낫다.
    const capability = diskLink.probe(profile.dir);
    if (!capability.supported) throw new Error(capability.reason);

    const result = diskLink.link(profile.dir, profileStore.DEFAULT_PROFILE.dir);
    if (!result.linked.length) {
      throw new Error(`공유를 켜지 못했습니다: ${result.skipped.join(' / ')}`);
    }
    profileStore.update(id, { shared: result.linked.slice() });
    return result;
  }

  const removed = diskLink.unlink(profile.dir);
  profileStore.update(id, { shared: [] });
  return { linked: [], skipped: [], unlinked: removed };
}

module.exports = { createProfile, deleteProfile, profileSize, setSharing };
