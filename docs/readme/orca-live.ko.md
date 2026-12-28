# Orca Live로 원격 프로젝트 함께 작업하기

호스트(A)와 게스트(B)는 각자의 Mac에서 Orca Live를 실행합니다. A는 SSH로 원격 서버에 연결하고 B는 초대 링크로 같은 서버의 Live 세션에 참여합니다. B에게 A의 SSH 개인 키나 로그인 암호를 전달할 필요가 없습니다. [Live에서 추가한 기능](../../README.md#live에서-추가한-기능)을 먼저 확인하거나, ZIP이 있다면 [설치와 연결](#설치와-연결)부터 시작하세요.

## 소스에서 빌드하기

이 포크를 클론한 뒤 `package.json`이 있는 저장소 최상위 폴더에서 아래 명령을 실행합니다. Mac 한 대에서 앱을 빌드한 뒤 같은 ZIP 파일을 두 Mac에 복사하면 됩니다. 앱에는 Linux x64 서버용 glibc와 musl 실행 파일이 포함됩니다.

빌드에 사용한 환경은 Apple Silicon Mac, 전체 Xcode, Python 3, Node.js 24.16 이상 24.x, pnpm 12.18.0, Bun 1.5.0, rustup, Zig 0.16.0입니다. Swift 빌드에 전체 Xcode가 필요합니다. 도구 설정은 [개발 환경 안내](../development.md)를 참고하세요.

```zsh
(
  set -e
  export ORCA_BACKGROUND_LAUNCH=1 ORCA_PNPM_GLOBAL_VIRTUAL_STORE=0
  export ORCA_BUILD_OUTPUT_CACHE=0 CARGO_BUILD_JOBS=2 RAYON_NUM_THREADS=2 GOMAXPROCS=2

  rustup toolchain install 1.101.0 --profile minimal --component clippy
  rustup target add --toolchain 1.101.0 x86_64-unknown-linux-musl
  pnpm install --frozen-lockfile
  pnpm -C mobile install --frozen-lockfile

  pnpm run build:native
  pnpm run build:desktop:assets
  node config/scripts/orcad-distribution/template/build-live-linux-server.mjs
  pnpm exec electron-builder --config config/orca-live-builder.config.cjs --mac --arm64 --dir --publish never

  cd dist-live
  codesign --verify --deep --strict 'mac-arm64/Orca Live.app'
  ditto -c -k --sequesterRsrc --keepParent 'mac-arm64/Orca Live.app' Orca-Live-mac-arm64.zip
  shasum -a 256 Orca-Live-mac-arm64.zip > Orca-Live-mac-arm64.zip.sha256
)
```

완성된 앱은 `dist-live/mac-arm64/Orca Live.app`에 있습니다. 두 번째 Mac에 `dist-live/Orca-Live-mac-arm64.zip`과 `.sha256` 파일을 함께 복사하고 두 파일이 있는 폴더에서 `shasum -a 256 -c Orca-Live-mac-arm64.zip.sha256`을 실행해 `OK`를 확인하세요.

## 설치와 연결

1. Apple Silicon Mac 두 대에서 각각 `Orca-Live-mac-arm64.zip`을 풀고 `Orca Live.app`을 응용 프로그램 폴더로 복사해 실행합니다. Orca Live는 별도의 데이터 폴더를 사용하므로 기존 Orca와 함께 설치할 수 있습니다. 이 빌드는 로컬 임시 서명만 적용했으며 Apple 공증을 거치지 않았습니다. macOS에서 실행을 제한할 수 있습니다.
2. 두 Mac과 본체를 같은 Tailscale 네트워크에 연결합니다. 본체에는 운영체제에서 사용할 수 있는 Tailscale IPv4 주소가 필요합니다. A는 본체의 SSH 포트에, B는 **본체의 Live 포트**에 접근할 수 있어야 합니다. 기본 Live 포트는 TCP 6868이며 세션 패널에 실제 주소와 포트가 표시됩니다.
3. A가 Orca Live에서 **SSH 호스트 추가**를 선택하고 본체의 Tailscale 호스트명 또는 IP와 SSH 계정을 입력합니다. 본체에서 Orca Live 서버를 실행한 뒤 그 서버에서 프로젝트를 엽니다. 이 앱은 Linux x64용 glibc와 musl 서버를 포함합니다. 원격 설치 경로는 `~/.orca-live-remote`입니다.
4. A가 하단 상태 표시줄의 두 사람 아이콘을 누르고 원격 서버 이름 옆의 **라이브 세션 시작**을 선택합니다. 로컬 Mac을 선택하면 그 Mac의 프로젝트가 공유됩니다. **게스트 초대 링크 복사**를 눌러 신뢰하는 B에게만 링크를 전달합니다.
5. B는 링크를 직접 열거나 하단의 두 사람 아이콘을 눌러 **초대 링크로 참여**에 링크를 붙여 넣습니다. 이름을 입력한 뒤 **참여**를 누릅니다. 처음에는 보기만 가능합니다. 사이드바에서 원격 프로젝트를 선택합니다.

## 게스트 권한 선택하기

게스트는 **보기 전용**으로 시작합니다. Live 패널에서 **개인 작업 요청** 또는 **전체 제어 요청**을 누르면 호스트에게 요청이 표시됩니다. 호스트는 요청을 거절하거나 원하는 권한을 직접 선택할 수 있습니다. **거절**을 누르면 기존 권한이 유지됩니다.

| 게스트가 할 수 있는 일            | 보기 전용 | 개인 작업 | 전체 제어 |
| --------------------------------- | --------- | --------- | --------- |
| 파일, 커서, 공유 터미널 열람      | 가능      | 가능      | 가능      |
| 프로젝트 파일 편집 및 저장        | 불가      | 가능      | 가능      |
| 본인 터미널 생성, 입력 및 종료    | 불가      | 가능      | 가능      |
| 호스트 터미널 입력 및 종료        | 불가      | 불가      | 가능      |
| 권한 변경, 초대 관리 및 세션 종료 | 불가      | 불가      | 불가      |

권한 변경은 이미 열려 있는 터미널에도 적용됩니다. 전체 제어를 허용해도 게스트의 창 크기로 호스트 터미널 크기를 바꾸지는 않습니다. 전체 제어 버튼이 보이지 않으면 두 Mac과 원격 Live 서버가 모두 새 버전인지 확인하세요.

> [!WARNING]
> 개인 작업과 전체 제어 모두 명령이 호스트의 서버 계정 권한으로 실행됩니다. 개인 작업은 앱에서 직접 제어할 수 있는 터미널을 제한합니다. 서버의 파일과 프로세스 접근 범위는 호스트 계정의 권한을 따릅니다.

## 함께 작업하기

- 두 사람이 같은 터미널이나 파일을 열면 이름과 색상으로 구분된 커서가 보입니다. 상대가 다른 탭에 있으면 상태 표시줄에서 작업 위치를 확인하고 세션 패널의 **탭으로 이동**을 눌러 해당 탭을 엽니다.
- 세션 패널에는 터미널의 현재 줄, 편집 중인 파일의 경로와 현재 줄의 내용, 활성 채팅 입력창의 초안이 보입니다. 각 미리보기는 최대 1,024자입니다. 화면에 표시되지 않는 암호 입력이나 앱 밖의 키 입력은 수집하지 않습니다.
- B는 **개인 작업** 이상에서 `⌘T`로 새 탭을 열고 명령을 입력할 수 있습니다. **전체 제어**에서는 A와 B가 같은 터미널에 입력하므로 명령이 섞이지 않게 차례로 입력하세요.
- B는 프로젝트에 있는 기존 텍스트 파일을 편집하고 `⌘S`로 저장할 수 있습니다. A는 B가 저장하기 전에도 편집 중인 줄의 내용을 볼 수 있습니다. 그사이 디스크의 파일이 바뀌면 덮어쓰기를 막기 위해 저장이 중단됩니다. 변경 내용을 따로 보관한 뒤 최신 파일과 비교해 합치세요.
- **일시 정지**는 내 위치와 초안 전송을 멈춥니다. 공유 터미널 출력과 저장된 파일은 계속 보입니다. A는 **보기만 허용**을 눌러 B의 입력과 저장 권한을 회수할 수 있습니다. **내보내기**는 기존 게스트 링크를 무효화하고, **세션 종료**는 연결과 초대를 모두 종료합니다. 실행을 시작한 명령은 별도로 확인하세요.

## 공유 범위와 연결 확인

선택한 서버에 등록된 **모든 프로젝트와 공유 터미널 내용**이 보입니다. 프로젝트 하나만 공개하려면 그 프로젝트만 등록한 별도 서버 환경을 사용하세요. 공유 중에는 프롬프트나 터미널에 민감한 정보를 입력하지 마세요.

- 서버가 Live 목록에 없으면 A가 이 빌드에서 추가한 SSH 호스트의 서버가 실행 중인지 확인합니다. 기존 Orca와 Orca Live는 앱 데이터와 원격 설치 경로를 따로 사용합니다.
- B가 참여하지 못하면 본체의 Live 패널에 표시된 주소와 포트에 대해 Tailscale 접근 규칙과 본체 방화벽을 확인합니다. B가 A의 Mac에만 접근할 수 있으면 연결되지 않습니다.
- 초대가 만료되었거나 게스트를 내보낸 뒤에는 A가 유효한 초대 링크를 다시 복사해야 합니다.

## 두 사람이 함께 확인하기

1. A와 B가 같은 파일을 엽니다. B의 화면에 A의 커서가 보이는지 확인합니다.
2. A가 **개인 작업**을 선택한 뒤 B가 새 터미널을 열고 `echo hello`를 입력합니다. A의 화면에 새 탭과 명령이 보이는지 확인합니다.
3. B가 기존 파일의 한 줄을 수정합니다. A는 저장 전에 해당 줄을 미리 보고, B가 저장한 뒤에는 파일에 변경 사항이 반영됐는지 확인합니다.
4. A가 **보기만 허용**을 누릅니다. B가 더 이상 터미널에 입력하거나 파일을 저장할 수 없는지 확인합니다.
