'use strict';

const fs = require('node:fs');
const path = require('node:path');

/**
 * 프로필 간 대용량 캐시 공유.
 *
 * 기본 프로필은 9.2GB인데 그중 vm_bundles/claudevm.bundle 한 파일이 8.3GB다.
 * 이건 Cowork VM 이미지라 계정과 무관하다. claude-code / claude-code-vm 도
 * 버전별 CLI 바이너리라 마찬가지. 계정마다 따로 받으면 디스크가 금방 찬다.
 *
 * Windows 정션(junction)은 심볼릭 링크와 달리 관리자 권한 없이 만들 수 있어서 이걸 쓴다.
 * 기본값은 꺼짐 — 공유는 사용자가 명시적으로 켤 때만 한다.
 */

/** 공유 가능한 디렉토리. 전부 계정 무관한 바이너리/이미지 캐시다. */
const SHAREABLE = ['vm_bundles', 'claude-code', 'claude-code-vm'];

/** 정션인지 확인한다. Node는 Windows 정션을 심볼릭 링크로 보고한다. */
function isLink(p) {
  try {
    return fs.lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

function exists(p) {
  try {
    fs.lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

function isEmptyDir(p) {
  try {
    return fs.readdirSync(p).length === 0;
  } catch {
    return true;
  }
}

/**
 * 정션을 만드는 데 성공했다고 쓸 수 있는 건 아니다.
 * 일부 환경(특히 AppData 트리)에서는 리파스 포인트 통과가 막혀 있어서,
 * 생성은 되는데 읽으려 하면 ENOENT가 난다. 실제로 통과해서 읽히는지까지 확인한다.
 */
function isTraversable(linkPath) {
  try {
    fs.readdirSync(linkPath);
    return true;
  } catch {
    return false;
  }
}

/**
 * 이 위치에서 정션이 실제로 동작하는지 미리 확인한다.
 * 공유를 켜기 전에 UI가 불러서, 안 되는 환경이면 미리 알려줄 수 있게 한다.
 * @returns {{supported: boolean, reason: string|null}}
 */
function probe(dir) {
  const probeTarget = path.join(dir, '__probe_target__');
  const probeLink = path.join(dir, '__probe_link__');
  try {
    fs.mkdirSync(probeTarget, { recursive: true });
    fs.writeFileSync(path.join(probeTarget, 'x'), '');
    try { fs.unlinkSync(probeLink); } catch {}

    fs.symlinkSync(probeTarget, probeLink, 'junction');
    const ok = isTraversable(probeLink);
    return {
      supported: ok,
      reason: ok
        ? null
        : '이 위치에서는 시스템이 정션 링크 통과를 막고 있어 공유를 쓸 수 없습니다.',
    };
  } catch (err) {
    return { supported: false, reason: `정션을 만들 수 없습니다: ${err.message}` };
  } finally {
    try { fs.unlinkSync(probeLink); } catch {}
    try { fs.rmSync(probeTarget, { recursive: true, force: true }); } catch {}
  }
}

/** 프로필의 각 공유 대상이 현재 어떤 상태인지 반환한다. */
function status(profileDir) {
  return SHAREABLE.map((name) => {
    const p = path.join(profileDir, name);
    return {
      name,
      linked: isLink(p),
      exists: exists(p),
      // 실제 데이터가 들어있는 폴더는 함부로 링크로 바꿀 수 없다.
      occupied: exists(p) && !isLink(p) && !isEmptyDir(p),
    };
  });
}

/**
 * targetProfileDir 안의 공유 대상들을 sourceProfileDir 쪽으로 정션 연결한다.
 * 이미 실제 데이터가 들어있으면 그 항목은 건드리지 않고 건너뛴다(사용자 데이터 우선).
 */
function link(targetProfileDir, sourceProfileDir) {
  const linked = [];
  const skipped = [];

  fs.mkdirSync(targetProfileDir, { recursive: true });

  for (const name of SHAREABLE) {
    const src = path.join(sourceProfileDir, name);
    const dest = path.join(targetProfileDir, name);

    if (!exists(src)) {
      skipped.push(`${name}: 원본에 없음`);
      continue;
    }
    if (isLink(dest)) {
      linked.push(`${name}: 이미 연결됨`);
      continue;
    }
    if (exists(dest) && !isEmptyDir(dest)) {
      // 이미 받아둔 데이터가 있다. 지우면 사용자 데이터가 날아가므로 그냥 둔다.
      skipped.push(`${name}: 이미 데이터가 있어 건너뜀`);
      continue;
    }
    if (exists(dest)) fs.rmdirSync(dest); // 빈 폴더면 치우고 링크로 대체

    try {
      fs.symlinkSync(src, dest, 'junction');
    } catch (err) {
      skipped.push(`${name}: ${err.message}`);
      continue;
    }

    // 만들어졌다고 끝이 아니다. 통과가 막힌 환경이면 Claude가 이 폴더를 못 읽어
    // VM을 다시 받거나 오류를 낸다. 반쯤 망가진 상태로 두느니 되돌린다.
    if (!isTraversable(dest)) {
      try { fs.unlinkSync(dest); } catch {}
      skipped.push(`${name}: 링크는 만들어졌지만 시스템이 통과를 막아 취소했습니다`);
      continue;
    }

    linked.push(name);
  }

  return { linked, skipped };
}

/**
 * 정션만 끊는다. 링크 대상(원본 데이터)은 절대 건드리지 않는다.
 * 프로필을 지우기 전에 반드시 먼저 호출해야 한다 — 안 그러면 재귀 삭제가
 * 링크를 타고 들어가 공유 원본까지 지울 위험이 있다.
 */
function unlink(profileDir) {
  const removed = [];
  for (const name of SHAREABLE) {
    const p = path.join(profileDir, name);
    if (!isLink(p)) continue;
    try {
      // 정션은 unlink로 끊긴다. 대상 폴더의 내용물은 그대로 남는다.
      fs.unlinkSync(p);
      removed.push(name);
    } catch {
      try {
        fs.rmdirSync(p);
        removed.push(name);
      } catch {
        // 끊지 못했으면 호출부가 삭제를 중단해야 한다.
        throw new Error(`공유 링크(${name})를 해제하지 못했습니다. 프로필 삭제를 중단합니다.`);
      }
    }
  }
  return removed;
}

module.exports = { SHAREABLE, status, link, unlink, isLink, probe, isTraversable };
