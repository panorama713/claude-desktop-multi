'use strict';

const listEl = document.getElementById('profile-list');
const emptyHint = document.getElementById('empty-hint');
const locatorEl = document.getElementById('locator-status');
const refreshBtn = document.getElementById('refresh-btn');
const newBtn = document.getElementById('new-btn');
const toastEl = document.getElementById('toast');

const newDialog = document.getElementById('new-dialog');
const newForm = document.getElementById('new-form');
const newName = document.getElementById('new-name');
const newClone = document.getElementById('new-clone');
const newCancel = document.getElementById('new-cancel');

const detailDialog = document.getElementById('detail-dialog');
const detailBody = document.getElementById('detail-body');
const detailClose = document.getElementById('detail-close');

const POLL_MS = 5000;
let pollTimer = null;
const busy = new Set();
let lastProfiles = [];

/* ------------------------------- 유틸 ------------------------------- */

function toast(message, isError = false) {
  toastEl.textContent = message;
  toastEl.classList.toggle('error', isError);
  toastEl.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => {
    toastEl.hidden = true;
  }, 3600);
}

/** IPC 결과를 풀고, 실패면 토스트를 띄운 뒤 null을 돌려준다. */
async function call(promise) {
  const res = await promise;
  if (!res.ok) {
    toast(res.error, true);
    return null;
  }
  return res.data;
}

function formatDate(iso) {
  if (!iso) return null;
  const d = new Date(iso);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}. ${d.getMonth() + 1}. ${d.getDate()}. ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = bytes / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v >= 100 ? 0 : 1)} ${units[i]}`;
}

function makeBtn(label, extraClass, disabled, onClick) {
  const b = document.createElement('button');
  b.className = 'btn ' + extraClass;
  b.textContent = label;
  b.disabled = disabled;
  b.addEventListener('click', onClick);
  return b;
}

/* ------------------------------ 목록 렌더 ------------------------------ */

function buildRow(profile) {
  const li = document.createElement('li');
  li.className = 'profile';

  const swatch = document.createElement('div');
  swatch.className = 'swatch';
  swatch.style.background = profile.color;

  const info = document.createElement('div');
  info.className = 'profile-info';

  const nameRow = document.createElement('div');
  nameRow.className = 'profile-name';
  nameRow.append(document.createTextNode(profile.name));

  if (profile.builtin) {
    const b = document.createElement('span');
    b.className = 'badge builtin';
    b.textContent = '기본';
    nameRow.append(b);
  }

  const status = document.createElement('span');
  status.className = 'badge' + (profile.running ? ' running' : '');
  if (profile.statusError) {
    status.textContent = '상태 확인 실패';
    status.title = profile.statusError;
  } else {
    status.textContent = profile.running ? `실행 중 (PID ${profile.pids[0]})` : '정지됨';
  }
  nameRow.append(status);

  if (profile.shared && profile.shared.length) {
    const s = document.createElement('span');
    s.className = 'badge';
    s.textContent = 'VM 공유';
    nameRow.append(s);
  }

  const meta = document.createElement('div');
  meta.className = 'profile-meta';
  const lastRun = formatDate(profile.lastLaunchedAt);
  meta.textContent = lastRun ? `${profile.dir} · 마지막 실행 ${lastRun}` : profile.dir;
  meta.title = profile.dir;

  info.append(nameRow, meta);

  const actions = document.createElement('div');
  actions.className = 'actions';
  const isBusy = busy.has(profile.id);

  if (profile.running) {
    actions.append(
      makeBtn('창 열기', 'btn-primary', isBusy, () => act(profile.id, () => window.api.focus(profile.id))),
      makeBtn('정지', '', isBusy, () =>
        act(profile.id, () => window.api.stop(profile.id), '정지했습니다.')
      )
    );
  } else {
    actions.append(
      makeBtn('실행', 'btn-primary', isBusy, () =>
        act(profile.id, () => window.api.launch(profile.id), '실행했습니다.')
      )
    );
  }

  actions.append(makeBtn('관리', 'btn-ghost', isBusy, () => openDetail(profile)));

  li.append(swatch, info, actions);
  return li;
}

/** 동작 중에는 해당 프로필의 버튼을 잠가 중복 클릭을 막는다. */
async function act(id, fn, successMessage) {
  busy.add(id);
  render(lastProfiles);
  try {
    const data = await call(fn());
    if (data && data.cancelled) return;
    if (data !== null && successMessage) toast(successMessage);
  } finally {
    busy.delete(id);
  }
  // 실행/정지 직후엔 프로세스 목록이 아직 안 바뀌었을 수 있어 잠깐 뒤에 갱신한다.
  setTimeout(refresh, 900);
}

function render(profiles) {
  lastProfiles = profiles;
  listEl.replaceChildren(...profiles.map(buildRow));
  emptyHint.hidden = profiles.length > 1;
}

async function refresh() {
  const profiles = await call(window.api.listProfiles());
  if (profiles) render(profiles);
  refreshDeepLink();
}

/* --------------------------- 딥링크 상태 배너 --------------------------- */

const banner = document.getElementById('deeplink-banner');
const bannerFix = document.getElementById('deeplink-fix');
const bannerSettings = document.getElementById('deeplink-settings');

/**
 * 로그인 콜백 연결 상태를 보여준다. 두 단계로 나뉜다.
 *
 *   1) 이 앱을 claude:// 기본 앱 '후보'로 등록 — 프로그램이 할 수 있는 부분
 *   2) Windows 설정에서 사용자가 직접 기본 앱으로 지정 — 반드시 사람이 해야 하는 부분
 *
 * 2단계가 필요한 이유: Claude Desktop이 MSIX 패키지라 프로토콜 등록이 패키지 쪽에서
 * 이뤄지고, 셸이 그쪽을 우선한다. 레지스트리를 덮어써도 무시된다(실측 확인).
 * 기본 앱 전환은 UserChoice 해시로 보호돼 있어 프로그램이 몰래 바꿀 수 없다.
 */
function renderDeepLink(status) {
  if (!status) return;

  banner.hidden = false;
  const title = banner.querySelector('strong');
  const body = banner.querySelector('p');

  if (status.isDefault) {
    banner.classList.add('ok');
    title.textContent = '로그인 콜백 연결됨';
    body.textContent =
      '추가 계정에서 로그인하면 인증 콜백이 해당 계정 창으로 전달됩니다. 기본 계정 로그인도 그대로 동작합니다.';
    bannerFix.textContent = '등록 해제';
    bannerFix.className = 'btn';
    bannerFix.dataset.action = 'unregister';
    bannerSettings.hidden = false;
  } else if (status.candidateRegistered && !status.candidateStale) {
    banner.classList.remove('ok');
    title.textContent = '마지막 한 단계가 남았습니다';
    body.textContent =
      '이 앱이 claude 링크의 기본 앱 후보로 등록됐습니다. 이제 Windows 설정 > 앱 > 기본 앱 에서 "Claude Multi"를 찾아 claude 링크의 기본 앱으로 지정해 주세요. 이 전환은 Windows가 사용자 확인을 요구해서 프로그램이 대신 할 수 없습니다.';
    bannerFix.textContent = '다시 등록';
    bannerFix.className = 'btn';
    bannerFix.dataset.action = 'register';
    bannerSettings.hidden = false;
  } else {
    banner.classList.remove('ok');
    title.textContent = '추가 계정 로그인이 완료되지 않습니다';
    body.textContent =
      '로그인 인증이 브라우저를 거쳐 claude:// 로 돌아오는데, 그 콜백이 기본 계정으로만 전달됩니다. 추가 계정은 콜백을 받지 못해 로그인이 끝나지 않습니다. 이 앱이 콜백을 받아 올바른 계정으로 넘겨주도록 등록하세요.';
    bannerFix.textContent = status.candidateStale ? '다시 등록' : '등록';
    bannerFix.className = 'btn btn-primary';
    bannerFix.dataset.action = 'register';
    bannerSettings.hidden = true;
  }
}

bannerFix.addEventListener('click', async () => {
  const action = bannerFix.dataset.action;
  bannerFix.disabled = true;
  const data = await call(
    action === 'unregister' ? window.api.deepLinkUnregister() : window.api.deepLinkRegister()
  );
  bannerFix.disabled = false;
  if (data) {
    renderDeepLink(data);
    toast(action === 'unregister' ? '등록을 해제했습니다.' : '등록했습니다. 이제 Windows 설정에서 지정해 주세요.');
  }
});

bannerSettings.addEventListener('click', async () => {
  await call(window.api.deepLinkOpenSettings());
  toast('설정에서 "Claude Multi"를 찾아 claude 링크의 기본 앱으로 지정하세요.');
});

/** 설정에서 기본 앱을 바꾸고 돌아왔을 때 상태가 갱신되도록 주기적으로 확인한다. */
async function refreshDeepLink() {
  const status = await call(window.api.deepLinkStatus());
  if (status) renderDeepLink(status);
}

async function loadAppInfo() {
  const info = await call(window.api.appInfo());
  if (!info) return;
  renderDeepLink(info.deepLink);
  if (info.locator.found) {
    locatorEl.classList.remove('error');
    locatorEl.textContent = `Claude Desktop 확인됨 · ${info.locator.exePath}`;
    locatorEl.title = info.locator.exePath;
  } else {
    locatorEl.classList.add('error');
    locatorEl.textContent = 'Claude Desktop 실행 파일을 찾을 수 없습니다. 설치 여부를 확인해 주세요.';
  }
}

/* ---------------------------- 새 프로필 만들기 ---------------------------- */

newBtn.addEventListener('click', () => {
  newName.value = '';
  newClone.replaceChildren();

  const none = document.createElement('option');
  none.value = '';
  none.textContent = '가져오지 않음 (빈 프로필)';
  newClone.append(none);

  for (const p of lastProfiles) {
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = p.name;
    newClone.append(opt);
  }
  newClone.value = lastProfiles.length ? lastProfiles[0].id : '';

  newDialog.showModal();
  newName.focus();
});

newCancel.addEventListener('click', () => newDialog.close());

newForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = newName.value.trim();
  if (!name) return;

  const result = await call(
    window.api.create({ name, cloneFromId: newClone.value || null })
  );
  if (!result) return;

  newDialog.close();
  const copied = result.clone ? result.clone.copied.length : 0;
  toast(
    copied
      ? `"${name}" 프로필을 만들고 설정 ${copied}개를 가져왔습니다.`
      : `"${name}" 프로필을 만들었습니다.`
  );
  refresh();
});

/* ------------------------------ 프로필 관리 ------------------------------ */

detailClose.addEventListener('click', () => detailDialog.close());

function detailRow(label, sub, control) {
  const row = document.createElement('div');
  row.className = 'detail-row';

  const left = document.createElement('div');
  const l = document.createElement('div');
  l.className = 'detail-label';
  l.textContent = label;
  left.append(l);
  if (sub) {
    const s = document.createElement('div');
    s.className = 'detail-sub';
    s.textContent = sub;
    left.append(s);
  }

  row.append(left, control);
  return row;
}

async function openDetail(profile) {
  detailBody.replaceChildren();

  const title = document.createElement('h2');
  title.className = 'detail-title';
  const dot = document.createElement('span');
  dot.className = 'swatch';
  dot.style.cssText = `background:${profile.color};width:10px;height:18px`;
  title.append(dot, document.createTextNode(profile.name));

  const pathEl = document.createElement('p');
  pathEl.className = 'detail-path';
  pathEl.textContent = profile.dir;

  detailBody.append(title, pathEl);

  // 폴더 열기
  detailBody.append(
    detailRow(
      '프로필 폴더',
      '탐색기에서 이 계정의 데이터 폴더를 엽니다.',
      makeBtn('열기', '', false, () => window.api.openFolder(profile.id))
    )
  );

  // 용량 — 9GB 폴더를 훑으면 몇 초 걸리므로 눌렀을 때만 계산한다.
  const sizeBtn = makeBtn('계산', '', false, async () => {
    sizeBtn.disabled = true;
    sizeBtn.textContent = '계산 중…';
    const data = await call(window.api.size(profile.id));
    sizeBtn.textContent = data ? formatBytes(data.bytes) : '실패';
    sizeBtn.disabled = false;
  });
  detailBody.append(
    detailRow('사용 용량', '공유 링크로 연결된 폴더는 제외하고 계산합니다.', sizeBtn)
  );

  if (!profile.builtin) {
    // VM 이미지 공유
    const shareStatus = await call(window.api.sharingStatus(profile.id));
    const isLinked = shareStatus ? shareStatus.some((s) => s.linked) : false;

    const shareBtn = makeBtn(isLinked ? '공유 해제' : '공유 켜기', '', false, async () => {
      shareBtn.disabled = true;
      const data = await call(window.api.setSharing(profile.id, !isLinked));
      if (data) {
        toast(isLinked ? '공유를 해제했습니다.' : `공유를 켰습니다: ${data.linked.join(', ')}`);
        detailDialog.close();
        refresh();
      }
      shareBtn.disabled = false;
    });

    detailBody.append(
      detailRow(
        'VM 이미지 공유',
        '기본 계정의 Cowork VM 이미지(약 8.3GB)와 CLI 바이너리를 정션 링크로 공유해 디스크를 아낍니다. 정지 상태에서만 변경할 수 있습니다.',
        shareBtn
      )
    );

    // 바탕화면 바로가기
    detailBody.append(
      detailRow(
        '바탕화면 바로가기',
        '이 계정으로 바로 실행하는 바로가기를 만듭니다. 작업 표시줄에 고정할 수 있습니다.',
        makeBtn('만들기', '', false, async () => {
          const data = await call(window.api.createShortcut(profile.id));
          if (data) toast(`바로가기를 만들었습니다: ${data.path}`);
        })
      )
    );

    // 이름 변경 — Electron 렌더러에는 window.prompt가 없으므로 인라인 입력을 쓴다.
    const renameWrap = document.createElement('div');
    renameWrap.style.cssText = 'display:flex;gap:6px;align-items:center';

    const renameInput = document.createElement('input');
    renameInput.type = 'text';
    renameInput.value = profile.name;
    renameInput.maxLength = 40;
    renameInput.style.cssText =
      'font:inherit;font-size:13px;padding:6px 8px;border-radius:7px;' +
      'border:1px solid var(--border);background:var(--bg);color:var(--text);width:150px';

    const renameBtn = makeBtn('변경', '', false, async () => {
      const next = renameInput.value.trim();
      if (!next || next === profile.name) return;
      const data = await call(window.api.rename(profile.id, next));
      if (data) {
        toast('이름을 변경했습니다.');
        detailDialog.close();
        refresh();
      }
    });

    renameInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        renameBtn.click();
      }
    });

    renameWrap.append(renameInput, renameBtn);
    detailBody.append(detailRow('이름 변경', null, renameWrap));

    // 삭제
    detailBody.append(
      detailRow(
        '프로필 삭제',
        '로그인 상태와 대화 기록이 모두 사라집니다. 되돌릴 수 없습니다.',
        makeBtn('삭제', 'btn-danger', false, async () => {
          const data = await call(window.api.remove(profile.id));
          if (data && !data.cancelled) {
            toast('프로필을 삭제했습니다.');
            detailDialog.close();
            refresh();
          }
        })
      )
    );
  }

  detailDialog.showModal();
}

/* -------------------------------- 부팅 -------------------------------- */

refreshBtn.addEventListener('click', refresh);

// 창이 가려져 있는 동안은 폴링을 멈춘다. 조회 한 번에 PowerShell 프로세스가 하나 뜨기 때문.
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    clearInterval(pollTimer);
  } else {
    refresh();
    pollTimer = setInterval(refresh, POLL_MS);
  }
});

loadAppInfo();
refresh();
pollTimer = setInterval(refresh, POLL_MS);
