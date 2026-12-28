# Orca Live로 원격 프로젝트 함께 작업하기

A와 B가 각자 Mac에서 Orca Live를 실행합니다. A는 SSH로 원격 본체에 연결하고 B는 초대 링크로 본체의 Live 세션에 참여합니다. B에게 A의 SSH 개인 키나 로그인 암호를 전달할 필요가 없습니다.

## 설치와 연결

1. 두 Apple Silicon Mac에서 `Orca-Live-mac-arm64.zip`을 풀고 `Orca Live.app`을 응용 프로그램 폴더로 복사합니다. 이 빌드는 로컬 임시 서명만 적용했으며 Apple 공증을 거치지 않았습니다. macOS에서 실행을 제한할 수 있습니다.
2. 두 Mac과 본체를 같은 Tailscale 네트워크에 연결합니다. 본체에는 운영체제에서 사용할 수 있는 Tailscale IPv4 주소가 필요합니다. A는 본체의 SSH 포트에, B는 **본체의 Live 포트**에 접근할 수 있어야 합니다. 기본 Live 포트는 TCP 6868이며 세션 패널에 실제 주소와 포트가 표시됩니다.
3. A가 Orca Live에서 **SSH 호스트 추가**를 선택하고 본체의 Tailscale 호스트명 또는 IP와 SSH 계정을 입력합니다. 본체에서 Orca Live 서버를 실행한 뒤 그 서버에서 프로젝트를 엽니다. 이 앱은 Linux x64용 glibc와 musl 서버를 포함합니다. 원격 설치 경로는 `~/.orca-live-remote`입니다.
4. A가 하단 상태 표시줄의 두 사람 아이콘을 누르고 **원격 서버 이름 옆의 라이브 세션 시작**을 선택합니다. 로컬 Mac을 선택하면 그 Mac의 프로젝트가 공유됩니다. **게스트 초대 링크 복사**를 눌러 신뢰하는 B에게만 링크를 전달합니다.
5. B가 링크를 열거나 두 사람 아이콘 → **초대 링크로 참여**에 붙여 넣고 이름을 입력한 후 **참여**를 누릅니다. 처음에는 보기만 가능합니다. 사이드바에서 원격 프로젝트를 선택합니다.

## 함께 작업하기

- 두 사람이 같은 터미널이나 파일을 열면 이름과 색상으로 구분된 커서가 보입니다. 다른 탭에 있을 때는 상태 표시줄에서 상대의 위치를 확인하고 세션 패널의 **탭으로 이동**으로 따라갑니다.
- 패널에는 터미널에 표시된 현재 줄, 편집 중인 파일 경로와 줄, 포커스가 있는 채팅 입력창의 초안이 보입니다. 각 미리보기는 최대 1,024자입니다. 화면에 표시되지 않는 암호 입력이나 앱 밖의 키 입력은 수집하지 않습니다.
- B가 **작업 권한 요청**을 누르고 A가 **작업 허용**을 누르면 B가 `⌘T`로 새 터미널 탭을 만들고 자신이 연 터미널에 입력할 수 있습니다. 명령은 **본체에서 A가 사용하는 계정의 권한**으로 실행됩니다.
- B는 기존 프로젝트의 텍스트 파일을 편집하고 `⌘S`로 저장할 수 있습니다. 저장 전에는 편집 중인 줄이 미리 보입니다. 같은 파일을 동시에 수정해 디스크의 버전이 달라지면 저장이 거절됩니다. 변경 내용을 따로 보관한 뒤 최신 파일과 비교해 합치세요.
- **일시 정지**는 내 위치와 초안 전송을 멈춥니다. 공유 터미널 출력과 저장된 파일은 계속 보입니다. A는 **보기만 허용**으로 입력과 저장 권한을 회수할 수 있습니다. **내보내기**는 기존 게스트 링크를 무효화하고, **세션 종료**는 연결과 초대를 모두 종료합니다. 실행을 시작한 명령은 별도로 확인하세요.

## 공유 범위와 연결 확인

선택한 서버에 등록된 **모든 프로젝트와 공유 터미널 내용**이 보입니다. 프로젝트 하나만 공개하려면 그 프로젝트만 등록한 별도 서버 환경을 사용하세요. 공유 중에는 프롬프트나 터미널에 민감한 정보를 입력하지 마세요.

- 서버가 Live 목록에 없으면 A가 이 빌드에서 추가한 SSH 호스트의 서버가 실행 중인지 확인합니다. 기존 Orca와 Orca Live는 앱 데이터와 원격 설치 경로를 따로 사용합니다.
- B가 참여하지 못하면 본체의 Live 패널에 표시된 주소와 포트에 대해 Tailscale 접근 규칙과 본체 방화벽을 확인합니다. B가 A의 Mac에만 접근할 수 있으면 연결되지 않습니다.
- 초대가 만료되었거나 게스트를 내보낸 뒤에는 A가 유효한 초대 링크를 다시 복사해야 합니다.

## 이 체크아웃에서 다시 빌드하기

현재 Mac의 `orca-live/orca` 폴더에서 실행합니다. 상위 폴더에 준비된 Node, pnpm, Rust 도구와 이 저장소에 설치된 의존성을 사용합니다. Linux 서버를 만들 때는 Zig와 Rust의 `x86_64-unknown-linux-musl` 대상이 필요합니다.

```zsh
source ../.toolchain/env.sh
export RUSTUP_HOME="$(cd ../.toolchain/rustup && pwd)"
export CARGO_HOME="$(cd ../.toolchain/cargo && pwd)"
export CARGO_BUILD_JOBS=2 RAYON_NUM_THREADS=2 GOMAXPROCS=2
pnpm run build:native &&
  pnpm run build:desktop:assets &&
  node config/scripts/orcad-distribution/template/build-live-linux-server.mjs &&
  pnpm exec electron-builder --config config/orca-live-builder.config.cjs --mac --arm64 --dir &&
  codesign --verify --deep --strict 'dist-live/mac-arm64/Orca Live.app' &&
  ditto -c -k --sequesterRsrc --keepParent 'dist-live/mac-arm64/Orca Live.app' dist-live/Orca-Live-mac-arm64.zip
```

실제 네트워크에서 확인할 때는 B가 같은 파일을 열고 A의 커서가 보이는지, 작업 허용 후 B가 새 터미널을 열면 A에게 탭과 입력이 보이는지 확인합니다. 파일을 저장하기 전과 저장한 뒤의 A 화면을 비교하고, 마지막으로 A가 권한을 회수했을 때 B의 새 입력이 막히는지 확인합니다.
