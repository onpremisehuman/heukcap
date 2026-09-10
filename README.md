# 흙캡

[![Latest release](https://img.shields.io/github/v/release/onpremisehuman/heukcap?display_name=tag&sort=semver)](https://github.com/onpremisehuman/heukcap/releases/latest) [![License: MIT](https://img.shields.io/badge/license-MIT-2f855a)](LICENSE) [![Windows](https://img.shields.io/badge/platform-Windows%2010%2F11-0078D6)](https://github.com/onpremisehuman/heukcap/releases/latest)

화면을 한 번 녹화하고, 영상·자막·단계별 매뉴얼로 계속 활용하는 Windows용 로컬 화면 기록 도구입니다.

화면과 마이크 음성뿐 아니라 커서 이동과 클릭 과정도 함께 기록합니다. 녹화가 끝나면 흙캡에서 직접 편집하거나, 휴대용 `.heukcap` 작업파일을 사용 중인 Codex·Claude·Gemini에 맡길 수 있습니다. 흙캡 계정과 별도 API 키는 필요하지 않으며 원본과 작업자료는 사용자의 컴퓨터에 남습니다.

> 화면 녹화 하나 하자고 매달 구독료를 내기 아까우신가요? 필요한 기능은 직접 붙여서 쓰세요. **흙캡은 흙수저 캡처기입니다.**

## 최신 배포본

현재 최신 버전은 `v0.4.6`입니다. [GitHub Releases에서 NSIS 설치본·기관용 MSI·0.4.5→0.4.6 경량패치와 변경사항을 확인하세요.](https://github.com/onpremisehuman/heukcap/releases/tag/v0.4.6)

## 실제 설치판 실행 화면

아래 이미지는 Windows 설치판을 직접 실행해 촬영한 시작 화면입니다.

![흙캡 실제 설치판 시작 화면](docs/screenshots/app-start-screen.png)

## 주요 기능

- 모든 화면·영역·특정 창·개별 모니터 녹화
- 마이크 음성과 화면을 함께 기록하고 프로젝트별 볼륨·음소거 편집
- 영상과 분리된 커서 좌표·클릭 이벤트 기록 및 미리보기 재합성
- 클릭 지점 자동 줌, 줌 효과 다중 선택·일괄 삭제·복원
- 클립 분할·트림·삭제·드래그 재배치와 영상 크롭
- 원본 비율·16:9·9:16·1:1·4:3 출력, 전체 표시·화면 채우기
- 자막 프리셋 6종, 폰트·크기·위치·가로 정렬·색상 조절
- 인터넷 업로드 없는 선택형 로컬 한국어 자막 전사
- 프로젝트 보관함, 자동 복구본, 휴대용 `.heukcap` 저장
- MP4 내보내기 진행률과 중지·임시 파일 자동 정리
- F9 녹화 시작·종료와 프리미어 계열 편집 단축키
- 기존 AI 구독을 활용하는 `AI에게 맡기기` 요청문 생성

## 기능 화면

아래 기능 화면은 개인정보가 없는 합성 프로젝트로 실제 흙캡 UI를 구동해 촬영했습니다.

### 녹화 대상과 마이크

영역·창·모니터를 화면 위에서 선택하고 설명 음성을 받을 마이크를 고릅니다. 영역·모니터·창 녹화는 Windows Graphics Capture를 사용해 화면 프레임과 커서를 같은 시간축으로 기록합니다.

![흙캡 녹화 대상과 마이크 선택](docs/screenshots/audio-capture-picker.png)

### 편집 화면과 타임라인

VIDEO·AUDIO·CLICK·ZOOM·TEXT 트랙을 한 화면에서 확인합니다. 빈 타임라인을 클릭하면 재생헤드가 이동하며, 영상이 끝나면 자동으로 첫 프레임으로 돌아갑니다.

### 화면·특정 창 선택

녹화 전에 실제 화면 위에서 모니터·창·영역을 고릅니다. 다중 모니터에서는 화면별 선택이 가능하고, 특정 창 모드에서는 창 위에 이름과 크기가 표시됩니다.

![흙캡 모니터 선택 오버레이](docs/screenshots/capture-selector-screen.png)

![흙캡 특정 창 선택 오버레이](docs/screenshots/capture-selector-window.png)

### 프로젝트 보관함

열 수 있는 정상 프로젝트를 먼저 보여주고, 첫 프레임이 없는 실패 기록은 오류 로그 폴더로 구분합니다.

![흙캡 프로젝트 보관함](docs/screenshots/project-library.png)

### 자막 편집과 로컬 전사

자막 위치·가로 정렬·폰트·색상·배경을 조절하고, 외부 업로드 없이 현재 PC에서 한국어 자막을 만들 수 있습니다. 반복·짧은 말·추임새를 임의로 요약하지 않으며 생성된 자막은 직접 수정할 수 있습니다.

![흙캡 자막 스타일 편집](docs/screenshots/subtitle-editor.png)

![흙캡 로컬 자막 만들기](docs/screenshots/local-caption-editor.png)

### 마이크와 음성 편집

다음 녹화에 사용할 마이크를 고르고 현재 프로젝트의 설명 음성을 음소거하거나 볼륨을 조절합니다. 편집값은 미리보기와 최종 MP4에 동일하게 적용됩니다.

![흙캡 마이크와 음성 편집](docs/screenshots/audio-editor.png)

### AI에게 맡기기

무료 로컬 자막이나 단계별 매뉴얼 작업을 고르면 사용 중인 에이전트에 붙여넣을 요청문과 `.heukcap` 작업파일을 준비합니다. 이미 만든 자막이 있으면 재전사하지 않고 현재 문구와 타이밍을 그대로 사용하는 선택이 기본입니다.

![흙캡 AI에게 맡기기](docs/screenshots/agent-handoff.png)

## 사용 순서

1. 상단의 녹화 대상 메뉴에서 모든 화면·영역·창·모니터 중 하나를 고릅니다.
2. 필요한 경우 마이크를 선택한 뒤 `녹화 시작` 또는 F9를 누릅니다.
3. 작업을 마치면 F9 또는 녹화 종료 버튼으로 편집 화면으로 돌아옵니다.
4. 타임라인과 오른쪽 패널에서 클립·줌·화면·음성·자막을 편집합니다.
5. `프로젝트 저장`으로 `.heukcap`을 만들고 `MP4 내보내기`로 최종 영상을 생성합니다.
6. 자막이나 매뉴얼을 에이전트에게 맡기려면 `AI에게 맡기기`의 요청문을 사용 중인 에이전트 대화창에 붙여넣습니다.

## 저장 위치

- 녹화 원본: `%USERPROFILE%\Videos\흙캡\Projects`
- 저장한 `.heukcap`: `%USERPROFILE%\Videos\흙캡\Packages`
- MP4 내보내기: 각 프로젝트의 `exports` 폴더

이전 v0.2의 `%USERPROFILE%\Videos\Focus Capture\Projects`도 보관함에서 계속 읽습니다.

## AI에게 맡기기

흙캡은 별도 AI 서버나 회원계정을 운영하지 않습니다. 앱은 원본 영상·음성·클릭·커서·편집 정보를 `.heukcap`에 정리하고, 사용자가 이미 구독 중인 에이전트가 그 작업을 이어받도록 돕습니다.

```text
흙캡 녹화 또는 기존 영상
          ↓
      .heukcap
          ↓
내 Codex·Claude·Gemini
          ↓
자막·HTML 매뉴얼·수정 프로젝트·최종 MP4
```

함께 배포되는 [`heukcap-project` 스킬](agent-skills/heukcap-project/SKILL.md)은 다음 작업을 로컬 우선 방식으로 수행합니다.

- 들리는 발화를 생략·요약하지 않는 한국어 자막
- 목소리 자연스러움을 우선하는 약한 배경 노이즈·음량 정리
- 실제 클릭 시각과 화면 변화에 기반한 단계별 HTML 매뉴얼
- 원본을 변경하지 않는 비파괴 편집 제안
- 수정된 새 `.heukcap` 재패키징과 최종 MP4 렌더링

## 실행 환경

- Windows 10/11 64비트
- 일반 설치본에는 FFmpeg·FFprobe·Python·NumPy·OpenCV·Pillow·whisper.cpp·WebView2 오프라인 설치 파일 포함
- 한국어 전사 모델은 첫 사용 시 약 181MB를 한 번 내려받으며 이후 전사는 PC 안에서 처리

## 현재 범위

- 마이크 음성은 녹음하지만 시스템 재생 소리는 아직 함께 녹음하지 않습니다.
- 여러 모니터에 걸친 `모든 화면` 녹화는 호환 방식으로 동작합니다. 움직임이 많은 화면은 한 모니터·영역·창 녹화를 권장합니다.
- 렌더링은 CPU 기반이어서 4K 또는 다중 모니터 원본에서는 시간이 걸릴 수 있습니다.
- Windows Authenticode 코드서명이 없어 SmartScreen 경고가 나올 수 있습니다.

## 소스 개발

Node.js 22, Rust stable, Python 3.11, Visual Studio 2022 C++ Build Tools가 필요합니다.

```powershell
npm install
npm run tauri dev
```

릴리스 설치 파일 생성:

```powershell
$env:TAURI_SIGNING_PRIVATE_KEY="개인키 파일 경로 또는 내용"
npm run build:installer
```

일반 사용자용 NSIS EXE는 `src-tauri/target/release/bundle/nsis`, 기관 배포용 MSI는 `src-tauri/target/release/bundle/msi`에 생성됩니다.

<details>
<summary><strong>버전별 변경 기록</strong></summary>

### v0.4.6

- 자막 입력 중 `Ctrl+Enter`로 현재 재생헤드에 3초 자막 생성
- 자막 블록 시작·끝 드래그 조절과 타임라인 좌표 정렬
- 최종 영상 4× 배속 렌더링, 프로젝트명 기반 MP4 저장
- 새 녹화 종료 후 원본 화면에 딱 맞는 기본 보기

### v0.4.5

- 최종 영상 속도 1×·1.25×·1.5×·1.75×·2× 선택
- 영상·음성·자막·커서·클릭·줌 효과에 같은 배속 적용

### v0.4.4

- 특정 창 녹화 시작 실패 시 호환 캡처 방식으로 자동 전환
- 기존 설치본용 경량 패치와 자동 백업·복원

### v0.4.3

- 재생 완료 시 자동 정지하고 재생헤드를 첫 프레임으로 복귀
- 새 녹화와 `원본 화면 비율` 프로젝트의 캔버스를 실제 영상 비율로 교정

### v0.4.2

- 영역·모니터·창 녹화를 Windows Graphics Capture로 전환
- 영상 프레임과 커서의 공통 시간축 적용
- 빈 타임라인 클릭 이동, 편집 단축키 범위 확대, 중간 재생 복구
- 앱 화면 버전 표시와 F9 녹화 시작·종료

### v0.4.1

- 자막 기본 가운데 정렬, 폰트·가로 정렬 선택
- 자막 외곽선 표현 정리와 기존 로컬 자막 재사용

### v0.4.0

- 선택형 로컬 한국어 자막 전사와 중지 기능

### v0.3.7~v0.3.9

- 줌 다중 선택·일괄 삭제, 영상 크롭, MP4 내보내기 중지
- 창 녹화 홀수 해상도 처리, 녹화 종료 표시 복구
- 흙캡 프로젝트 스킬 설치·패키징 흐름 정리

### v0.3.4~v0.3.6

- FFmpeg·Python·OpenCV·WebView2를 포함한 오프라인 전체 설치본
- 마이크 녹음, 화면 선택 오버레이, 프리미어 계열 편집 단축키
- 설치판 초기화와 화면 선택 핫픽스

### v0.3.2~v0.3.3

- 프로젝트 보관함, 실패 기록 분리, 커서 시간축 보정
- 서명 검증 기반 인앱 업데이트와 다운로드 진행률

</details>

<details>
<summary><strong>배포·보안 참고</strong></summary>

- Tauri 업데이트 서명은 다운로드 파일의 출처와 무결성을 검증하지만 Windows Authenticode 코드서명과는 별개입니다.
- 현재 공개 설치본은 Authenticode 코드서명되지 않아 SmartScreen 경고가 나올 수 있습니다.
- 공개키만 저장소에 포함하고 업데이트 서명 개인키는 저장소 밖과 GitHub Actions Secret에 보관합니다.
- 포크 저장소는 자체 서명키를 생성하고 `tauri.conf.json`의 공개키와 GitHub Secret을 교체해야 합니다.
- 실제 녹화 원본, `.heukcap`, MP4, `reports/`, `.env`, 빌드 캐시는 공개 저장소에 포함하지 않습니다.

</details>

## 저작권과 라이선스

Copyright © 2026 onpremisehuman.

흙캡 자체 코드는 [MIT License](LICENSE)에 따라 자유롭게 사용·수정·배포할 수 있습니다. FFmpeg, OpenCV, Tauri 등 외부 구성요소는 각 프로젝트의 라이선스를 따르며 자세한 내용은 [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)에 있습니다.
