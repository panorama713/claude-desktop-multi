'use strict';

/* 다른 계정으로 이어받기. renderer.js의 call, toast, formatDate, lastProfiles, refresh를 쓴다. */
(() => {
  const $ = (id) => document.getElementById(id);
  const dialog = $('handoff-dialog');
  const sections = { pick: $('handoff-pick'), review: $('handoff-review'), done: $('handoff-done') };
  const statusEl = $('handoff-status');
  const listEl = $('handoff-list');
  const serverForm = $('handoff-server');
  const targetInput = $('handoff-target');
  const startBtn = $('handoff-start');

  let source = 'remote';
  let current = null;
  let requestId = 0; // 늦게 도착한 이전 요청의 결과를 버리기 위한 번호

  function show(name) {
    for (const [key, el] of Object.entries(sections)) el.hidden = key !== name;
  }

  function setStatus(message, isError = false) {
    statusEl.textContent = message;
    statusEl.classList.toggle('error', isError);
  }

  function sessionItem(session) {
    const title = document.createElement('span');
    title.className = 'session-title';
    title.textContent = session.title;
    const meta = document.createElement('span');
    meta.className = 'session-meta';
    meta.textContent = [formatDate(session.updatedAt), session.cwd].filter(Boolean).join(' · ');
    const button = document.createElement('button');
    button.type = 'button';
    button.title = session.title;
    button.append(title, meta);
    button.addEventListener('click', () => review(session));
    const li = document.createElement('li');
    li.append(button);
    return li;
  }

  async function load() {
    const id = ++requestId;
    listEl.replaceChildren();
    serverForm.hidden = source !== 'remote';
    for (const b of dialog.querySelectorAll('[data-source]')) {
      b.setAttribute('aria-pressed', String(b.dataset.source === source));
    }

    if (source === 'remote' && !targetInput.value.trim()) {
      setStatus('서버 주소를 저장한 뒤 "연결 등록"을 한 번 해 주세요.');
      return;
    }
    setStatus('대화를 불러오는 중…');
    const res = await window.api.handoffList(source);
    if (id !== requestId) return;
    if (!res.ok) return setStatus(res.error, true);
    setStatus(res.data.length ? '' : '저장된 Claude Code 대화가 없습니다.');
    listEl.replaceChildren(...res.data.map(sessionItem));
  }

  async function review(session) {
    const id = ++requestId;
    const buttons = listEl.querySelectorAll('button');
    buttons.forEach((b) => (b.disabled = true));
    setStatus(`"${session.title}" 대화를 정리하는 중…`);
    const res = await window.api.handoffPreview(source, session.path);
    if (id !== requestId) return;
    buttons.forEach((b) => (b.disabled = false));
    if (!res.ok) return setStatus(res.error, true);
    setStatus('');

    current = { ...res.data, source };
    $('handoff-text').value = current.text;
    $('handoff-summary').textContent =
      `최근 메시지 ${current.messageCount}개` +
      (current.omitted ? ` (앞의 ${current.omitted}개는 생략)` : '') +
      (current.redacted ? `, 가린 값 ${current.redacted}개` : '');

    $('handoff-profile').replaceChildren(
      ...lastProfiles.map((p) => {
        const option = document.createElement('option');
        option.value = p.id;
        option.textContent = p.name;
        return option;
      })
    );
    // 보통 기본 계정에서 쓰던 대화를 추가 계정으로 넘긴다.
    const other = lastProfiles.find((p) => !p.builtin);
    if (other) $('handoff-profile').value = other.id;
    show('review');
    $('handoff-text').scrollTop = 0;
  }

  async function start() {
    const text = $('handoff-text').value;
    if (!text.trim()) return toast('넘길 내용이 비어 있습니다.', true);
    const select = $('handoff-profile');
    startBtn.disabled = true;
    const data = await call(
      window.api.handoffStart({
        source: current.source,
        sessionId: current.sessionId,
        text,
        profileId: select.value,
      })
    );
    startBtn.disabled = false;
    if (!data) return;

    const name = select.selectedOptions[0].textContent;
    const where = current.source === 'remote' ? `SSH 연결(${targetInput.value.trim()})` : '이 PC';
    const steps = [
      data.launchError
        ? `"${name}" 창을 열지 못했습니다. 직접 열어 주세요. (${data.launchError})`
        : `"${name}" 창에서 Code 탭을 엽니다.`,
      `실행 위치는 ${where}, 폴더는 ${current.cwd || '작업하던 폴더'}로 고릅니다.`,
      '새 대화에 첫 메시지를 붙여넣습니다. 이미 복사해 뒀습니다.',
    ];
    sections.done.querySelector('h2').textContent = '인수인계 파일을 만들었습니다';
    $('handoff-steps').replaceChildren(
      ...steps.map((s) => {
        const li = document.createElement('li');
        li.textContent = s;
        return li;
      })
    );
    $('handoff-message').value = data.message;
    show('done');
    setTimeout(refresh, 900);
  }

  $('handoff-btn').addEventListener('click', async () => {
    show('pick');
    dialog.showModal();
    const saved = await call(window.api.handoffTarget());
    targetInput.value = saved || '';
    load();
  });

  dialog.querySelectorAll('[data-source]').forEach((b) =>
    b.addEventListener('click', () => {
      source = b.dataset.source;
      load();
    })
  );

  serverForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const saved = await call(window.api.handoffSetTarget(targetInput.value));
    if (saved === null) return;
    targetInput.value = saved;
    load();
  });

  $('handoff-setup').addEventListener('click', async () => {
    const saved = await call(window.api.handoffSetTarget(targetInput.value));
    if (saved === null) return;
    targetInput.value = saved;
    if (await call(window.api.handoffSetup())) {
      requestId++;
      setStatus('열린 터미널에서 서버 비밀번호를 넣고, 끝나면 새로고침을 눌러 주세요.');
    }
  });

  $('handoff-reload').addEventListener('click', load);
  $('handoff-back').addEventListener('click', () => show('pick'));
  startBtn.addEventListener('click', start);
  $('handoff-copy').addEventListener('click', async () => {
    if (await call(window.api.handoffCopy($('handoff-message').value))) toast('복사했습니다.');
  });
  dialog.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => dialog.close()));
  dialog.addEventListener('close', () => {
    requestId++;
    current = null;
    $('handoff-text').value = '';
  });
})();
