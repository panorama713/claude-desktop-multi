# Claude Desktop 다중 계정 실행기

Claude Desktop을 **계정별로 완전히 분리된 프로필**로 여러 개 동시에 실행하는 Windows 관리 도구입니다.
로그아웃/재로그인 없이 개인 계정과 회사 계정을 나란히 띄울 수 있고,
새 계정에 기존 계정의 **기능 설정만** (인증 정보는 빼고) 그대로 옮겨올 수 있습니다.

## 어떻게 동작하나

Claude Desktop은 Electron 앱이라 `--user-data-dir` 플래그를 지원합니다.
이 경로가 세션·쿠키·토큰이 저장되는 곳이자 단일 인스턴스 잠금의 기준이기도 해서,
프로필마다 다른 경로를 주면 **서로 다른 계정이 동시에** 뜹니다.

```
Claude.exe --user-data-dir="C:\Users\<사용자>\ClaudeMulti\profiles\<slug>"
```

다만 이 플래그를 붙여 `Claude.exe`를 직접 실행할 수는 없습니다.
Store(MSIX)로 설치된 Claude는 `C:\Program Files\WindowsApps\...` 아래에 있고,
그 경로의 exe는 파일 권한이 있어도 `CreateProcess`가 거부합니다
(Node에서는 `spawn EPERM`). 패키지 앱은 identity를 붙여줄 앱 모델을 거쳐야 뜨기 때문입니다.
그래서 실행은 `shell:AppsFolder\<AUMID>`로 활성화하고, 인자는 이 경로가 그대로 넘겨줍니다.

이 도구는 그 위에 프로필 관리, 실행 상태 추적, 설정 복제, 디스크 공유를 얹은 것입니다.

## 시작하기

```bash
npm install
```

개발 모드로 실행:

```bash
npm start
```

설치 파일(NSIS) 만들기 — `dist\Claude Multi Setup <버전>.exe` 가 생성됩니다:

```bash
npm run dist
```

아이콘을 다시 만들려면(설치된 Claude에서 로고를 가져옵니다):

```bash
npm run icon
```

## 기능

| 기능 | 설명 |
| --- | --- |
| 프로필 실행/정지 | 계정별 Claude를 띄우고 내립니다. 실행 중이면 PID가 표시됩니다 |
| 설정 복제 | 새 프로필을 만들 때 기존 프로필의 MCP 서버·테마·언어를 가져옵니다 |
| VM 이미지 공유 | 8.3GB짜리 Cowork VM 이미지를 정션 링크로 공유해 디스크를 아낍니다 |
| 대화 이어받기 | 하던 Claude Code 대화를 인수인계 파일로 정리해 다른 계정의 새 대화에서 이어갑니다 (아래 참고) |
| 바탕화면 바로가기 | 관리자를 거치지 않고 특정 계정으로 바로 실행합니다 |
| 용량 계산 | 프로필이 실제로 쓰는 디스크를 계산합니다(공유 폴더 제외) |
| 로그인 콜백 전달 | 브라우저 인증 콜백을 로그인 중인 계정으로 넘겨줍니다 (아래 참고) |

## 대화 이어받기

**대화 이어받기**를 누르고 작업 서버(SSH)나 이 PC의 Claude Code 대화를 고르면, 화면에 보였던
대화와 요약, 고친 파일, git 상태를 파일 하나로 정리합니다. 내용을 확인하고 계정을 고르면 그 계정의
Claude가 열리고, 새 대화에 붙여넣을 첫 메시지가 복사됩니다.

- **같은 대화를 그대로 여는 기능이 아닙니다.** 다른 조직에서 만든 대화를 이어가면 서버가 403으로
  거부할 수 있어서([문서](https://platform.claude.com/docs/en/build-with-claude/preserved-thinking#another-organization-403)),
  새 대화가 읽을 기록을 만듭니다. 원본 대화는 읽기만 합니다.
- 만드는 동안 AI를 쓰지 않으므로 원래 계정의 사용량이 다 떨어져도 됩니다.
- 비밀번호나 키처럼 보이는 값은 가리지만 전부 걸러내지는 못합니다. 넘기기 전에 내용을 확인하세요.
- 작업 서버는 처음 한 번 **연결 등록**이 필요합니다. 이 앱 전용 SSH 키를 서버의
  `~/.ssh/authorized_keys`에 넣으며, 비밀번호는 열린 터미널에서 직접 입력합니다. 연결을 끊으려면
  그 파일에서 `claude-multi`로 끝나는 줄을 지우세요.
- 파일은 대화가 있던 컴퓨터의 `~/.claude/handoffs/`에 저장됩니다.

## 설정 복제가 가져오는 것 / 안 가져오는 것

**화이트리스트 방식**입니다. 명시적으로 허용한 키만 복사하고 나머지는 전부 두고 옵니다.
블랙리스트로 하면 앱 업데이트로 새 인증 키가 생겼을 때 조용히 새기 때문입니다.

가져옴:

- `claude_desktop_config.json` — `mcpServers`, `coworkUserFilesPath`
- `preferences` — `sidebarMode`, `dockBounceEnabled`, `coworkWebSearchEnabled`,
  `coworkScheduledTasksEnabled`, `ccdScheduledTasksEnabled`, `coworkHipaaRestricted`, `remoteToolsDeviceName`
- `config.json` — `locale`, `userThemeMode`, `updaterLastSeenVersion`

안 가져옴 (계정에 묶인 것 전부):

- `oauth:tokenCache`, `oauth:tokenCacheV2`, `lastKnownAccountUuid` — 인증 토큰
- `ant-did`, `ant-device-registry.json`, `buddy-tokens.json` — 기기/계정 식별자
- `bypassPermissionsGateByAccount`, `coworkModelAutoFallbackByAccount` — 계정 UUID로 키가 잡힌 설정
- `dxt:allowlist*` — 조직에 묶인 확장 허용 목록
- `Network/`(쿠키), `Local Storage/`, `Session Storage/`, `IndexedDB/`, `Partitions/` — 세션 저장소
- `epitaxyPrefs`, `claude-code-sessions/`, `local-agent-mode-sessions/` — 대화·세션 기록

여기에 더해, 허용 목록에 있더라도 **키나 값에 계정 UUID가 섞여 있으면 자동으로 차단**합니다
(`src/main/cloneConfig.js`의 `looksAccountScoped`).

## 디스크 공간

기본 프로필은 약 9.2GB인데 그중 `vm_bundles/claudevm.bundle` 한 파일이 8.3GB입니다.
Cowork VM 이미지라 계정과 무관합니다.

새 프로필은 **빈 상태(약 50MB)로 시작**하고, Cowork VM을 실제로 쓸 때만 이미지를 받습니다.
여러 계정에서 Cowork를 쓸 계획이면 관리 화면에서 **VM 이미지 공유**를 켜세요.
`vm_bundles`, `claude-code`, `claude-code-vm`을 기본 계정 쪽으로 정션 링크해 중복 다운로드를 막습니다.

> 프로필을 삭제할 때는 정션을 먼저 끊고 지웁니다. 공유 원본은 절대 삭제되지 않습니다.

## 구조

```
src/
├─ main/
│  ├─ index.js         Electron 메인, IPC 배선, --launch <slug> 라우팅
│  ├─ paths.js         경로 상수와 비교용 정규화
│  ├─ appLocator.js    Claude.exe·AUMID 동적 탐색 (MSIX 업데이트 내성)
│  ├─ appLaunch.js     프로세스 생성 (MSIX는 앱 모델, 그 외는 직접 spawn)
│  ├─ profileStore.js  profiles.json 레지스트리 (원자적 쓰기)
│  ├─ launcher.js      프로필 → 실행 인자 조립
│  ├─ instances.js     실행 인스턴스 탐지 / 종료 / 포커스
│  ├─ cloneConfig.js   기능 설정만 복제
│  ├─ diskLink.js      정션 링크 생성/해제
│  ├─ profileOps.js    생성·삭제 등 위험한 복합 작업
│  ├─ handoff.js       대화 목록 조회, 인수인계 파일 만들기
│  ├─ transcript.js    대화 기록에서 화면에 보였던 내용만 추출
│  ├─ remote.js        작업 서버 SSH 연결
│  ├─ deepLink.js      claude:// 콜백을 로그인 중인 계정으로 전달
│  └─ shortcuts.js     바탕화면 바로가기
├─ preload/index.js    contextIsolation IPC 브리지
└─ renderer/           UI
```

데이터는 프로젝트 폴더가 아니라 여기 저장됩니다:

- 레지스트리: `%USERPROFILE%\ClaudeMulti\profiles.json`
- 프로필 본체: `%USERPROFILE%\ClaudeMulti\profiles\<slug>\`

`%LOCALAPPDATA%`가 더 자연스러운 자리지만 거기 두지 않습니다. 아래 "정션이 막히는 환경" 참고.

## 구현 시 주의했던 것들

**Claude Code CLI 오탐.** `%APPDATA%\Claude\claude-code\<버전>\claude.exe`도 프로세스 이름이
`claude.exe`라 그냥 세면 데스크톱 앱으로 잡힙니다. `--user-data-dir`도 없어서 기본 계정으로
오인되고, 그대로 두면 "정지"가 사용자의 CLI 세션을 죽입니다. 실행 파일 경로로 걸러냅니다.

**Electron 자식 프로세스.** 렌더러·GPU·유틸리티 프로세스도 `--user-data-dir`을 그대로
물고 있어서 한 인스턴스가 10개로 보입니다. 자식에는 항상 `--type=`이 붙으므로 그걸로 거릅니다.

**MSIX 버전 경로.** 설치 경로에 버전이 박혀 있어(`Claude_1.32352.0.0_x64__pzs8sxrjxfjjc`)
업데이트마다 바뀝니다. 경로를 캐시에 박지 않고 실행할 때마다 다시 찾습니다.
바로가기도 `Claude.exe`가 아니라 이 관리 앱을 가리키게 하고, 아이콘도 앱에 동봉된 것을 써서
업데이트에 안 깨지게 했습니다.

**MSIX exe는 직접 띄울 수 없음.** `WindowsApps` 아래 exe는 `BUILTIN\Users`에 Read&Execute가
있어도 `CreateProcess`가 `ERROR_ACCESS_DENIED`로 막습니다 — Node에서 `spawn EPERM`으로 보이던
그 오류입니다. 그런데 `explorer.exe shell:AppsFolder\...`나 `claude://` 프로토콜은 인자를 못
넘기니, 프로필 분리의 전부인 `--user-data-dir`이 죽습니다. 인자를 살리면서 앱 모델을 거치는
길은 `Start-Process -FilePath 'shell:AppsFolder\<AUMID>' -ArgumentList ...` 하나였습니다.
셸이 프로세스를 만들기 때문에 PID는 돌려받지 못하지만, 실행 상태는 어차피 `--user-data-dir`로
다시 조회하므로 문제되지 않습니다.

**정션이 막히는 환경.** 일부 시스템에서는 `AppData` 트리 전체(`AppData\Local\Temp` 제외)가
리파스 포인트 통과를 막습니다. 정션 생성은 성공하는데 읽으려 하면 `ENOENT`가 나서,
공유 기능이 조용히 반쯤 망가진 상태가 됩니다. 그래서 두 가지를 했습니다.

### 현재 1, 2 방식은 안됨
~~1. 프로필 저장 위치를 `%USERPROFILE%\ClaudeMulti`로 옮겼습니다.~~   
~~2. 공유를 켜기 전에 `diskLink.probe()`로 해당 위치를 실제로 시험하고, 만든 정션이
   통과되지 않으면 되돌린 뒤 이유를 알려줍니다. 반쯤 걸린 링크를 남기지 않습니다.~~

### 현재 다중 로그인 가능한 방식(이유는 아래)
1. 이메일 로그인을 합니다.
2. `코드로 로그인`만 로그인 완료 됩니다. 

## 추가 계정 로그인 (중요) < 현재 적용 안됨

추가 계정에서 로그인하면 **로그인이 끝나지 않습니다.** Google 로그인 등은 시스템 브라우저로
나갔다가 `claude://` 로 돌아오는데, Windows에 등록된 그 핸들러가 이렇게 생겼습니다.

```
"C:\Program Files\WindowsApps\Claude_<버전>_x64__...\app\Claude.exe" "%1"
```

`--user-data-dir`이 없습니다. 그래서 콜백이 **항상 기본 계정으로** 가고, 기본 계정은 이미
로그인돼 있으니 `second-instance: suppressing duplicate argv` 로 버립니다. 추가 계정은
콜백을 영영 못 받습니다.

이 도구는 콜백을 대신 받아 로그인 중인 계정으로 넘겨줍니다. 켜려면 두 단계가 필요합니다.

1. 관리 화면 상단 배너에서 **등록** — 이 앱을 `claude` 링크의 기본 앱 후보로 올립니다.
2. **Windows 설정 > 앱 > 기본 앱**에서 `Claude Multi`를 찾아 `claude` 링크의 기본 앱으로 지정.

2단계를 사람이 해야 하는 이유가 있습니다. Claude Desktop은 MSIX 패키지라 프로토콜 등록이
패키지 매니페스트를 통해 이뤄지고, 셸이 그쪽을 우선합니다. `HKCU\SOFTWARE\Classes\claude`
를 미끼 스크립트로 바꿔놓고 `claude://` 를 호출해도 미끼는 전혀 불리지 않습니다 — 실측으로
확인했습니다. 그리고 기본 앱 전환은 `UserChoice` 키에 OS가 검증하는 해시가 붙어 있어서
프로그램이 몰래 바꾸는 것이 의도적으로 막혀 있습니다.

전달 규칙은 단순합니다. **지금 떠 있으면서 아직 로그인 안 된 프로필**이 로그인 진행 중인
프로필입니다. 그런 게 하나면 그리로 보내고, 없으면 원래대로 기본 계정으로 보냅니다.
둘 이상이면 어느 계정인지 물어봅니다.

> 등록해도 기본 계정 로그인은 그대로 동작합니다. 로그인 대기 중인 프로필이 없으면
> 기본 계정으로 넘기기 때문입니다.

## 알려진 제약

- **계정마다 각각 유효한 Claude 계정·구독이 필요합니다.** 이 도구는 계정을 분리해 줄 뿐
  구독을 우회하지 않습니다.
- 추가 계정 로그인에는 위의 "추가 계정 로그인" 설정이 필요합니다. 안 하면 로그인이
  완료되지 않습니다.
- MSIX 설치본에서는 실행이 앱 모델(`shell:AppsFolder`)을 거치기 때문에 PID를 즉시 알 수
  없습니다. 실행 표시는 다음 상태 조회(최대 5초)에서 붙습니다.
- 실행 상태 조회에 PowerShell을 쓰기 때문에 5초마다 짧게 프로세스가 하나 뜹니다.
  창이 가려져 있으면 폴링을 멈춥니다.