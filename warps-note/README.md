# WARPS Note

색상으로 정리하는 노트 앱(PWA·Android·Windows). 설치 없이 브라우저에서 실행되고, "홈 화면에 추가"하면 Android·iPad·PC에서 앱처럼 동작함. 오프라인에서도 사용할 수 있음.

## 주요 기능
| 영역 | 기능 |
|---|---|
| 노트 | 텍스트 / 체크리스트 / 손글씨 노트, 9가지 노트 색상, 고정, 폴더, 태그, 보관함, 휴지통(자동 비우기), 검색, 정렬, 격자·목록 보기, 복제, 버전 기록(최대 20개) |
| 서식 | 굵게·기울임·밑줄·취소선, 밑줄 종류(실선/이중/물결/점선/파선 + 색), 글씨 색, 형광펜 강조, 글꼴·크기, 제목, 목록, 체크박스, 정렬, 표, 링크, 날짜/시간 삽입(Ctrl+D), 음성 입력 |
| 손글씨 | 필압 감지(S Pen, Apple Pencil, Wacom), 손가락·마우스는 속도 기반 가상 필압, 펜·만년필·연필·붓·형광펜, 획 지우개·부분 지우개, 도형, 펜 뒷부분 지우개, 손바닥 무시, 핀치/휠 확대(25%~800%), 줄/모눈/도트 배경, 페이지 추가, PNG로 내보내기 |
| 사진 | 사진 삽입(자동 압축), 크기 조절, 전체 화면 뷰어(핀치·휠·더블탭 확대/축소, 회전, 저장) |
| 캘린더 | 월간 캘린더, 날짜별 노트·일기·할 일, 리마인더(반복: 매일/매주/매월/매년), 알림, Google 캘린더에 추가, .ics 내보내기 |
| 보안 | 마스터 비밀번호, 노트별 잠금(AES-256-GCM, PBKDF2-SHA256 310,000회), 앱 실행 시 잠금, 자동 잠금 |
| 동기화 | Google 계정 로그인, Google Drive 앱 전용 폴더(appDataFolder)에 동기화, 노트별로 마지막 수정본을 유지하는 병합 |
| 가져오기 | 다른 노트앱의 백업 파일(.doc/.dat/.backup, 기본 비밀번호 0000), 복호화된 JSON, .txt/.md |
| 백업 | WARPS 백업(일반/암호화) 내보내기·복원, 전체 Markdown 내보내기 |
| 화면 | 테마 9종(라이트/다크/세피아/오션/포레스트/사쿠라/OLED/슬레이트/고대비) + 시스템 따라가기, 강조 색상, 글꼴 5종, 글자 크기, 화면 밀도 |
| 자동 제목 | 제목을 비워 두면 첫 줄로 제목을 만들고, Claude 키가 있으면 내용을 요약한 짧은 제목으로 바꿈 |
| 그림 → 텍스트 | 노트 속 그림을 길게 누르면(PC는 오른쪽 클릭) "텍스트 가져오기". 표는 표로, 수식은 수식으로 들어감 |
| 손글씨 입력 | 텍스트 노트의 ✍가 버튼: 아래 입력창에 쓰면 커서 위치에 글자로 들어감. 손글씨 노트에는 텍스트 입력란이 있음 |
| 도움말 | 앱 안의 사용 설명서(❓)와 처음 실행 안내 |
| 사용자 정보 | 프로필 사진, 이름, 닉네임, 이메일, 전화번호, 생년월일, 소속, 직책, 홈페이지, 자기소개, 노트 서명, 사용 통계 |
| 손글씨 → 텍스트 | Android: ML Kit Digital Ink(기기 내, 오프라인, 무료) · 웹/선택: Claude |
| 손글씨 → 수식 | Claude가 LaTeX로 변환, KaTeX로 표시. 수식은 LaTeX 직접 입력·편집도 가능 |
| 캡처·사진 → 텍스트 | Android: ML Kit 한국어 OCR(기기 내) + 상태바·내비게이션 제거와 줄 이어붙이기 · Claude: UI 요소를 빼고 문단·목록·표로 정리 · 다른 앱에서 "공유 → WARPS Note"로 보내면 바로 노트가 됨 |

## 실행
```bash
cd warps-note && npm install && npm run serve
```
브라우저에서 `http://localhost:8080`을 열면 됨. `npm run build`가 웹 파일과 외부 라이브러리를 `www/`로 묶음. 서비스 워커와 Google 로그인은 `localhost`에서 실행하거나 HTTPS로 배포했을 때만 동작함.

## 배포 (GitHub Pages)
1. 저장소 Settings → Pages → Source를 **GitHub Actions**로 설정함.
2. `main` 브랜치에 push하면 `.github/workflows/pages.yml`이 `warps-note/` 폴더를 배포함.

## 설치 파일 받기 (Windows · Android)
https://github.com/HAGILOVE/blank-app/releases/tag/android-latest 에서 받으면 됨. `warps-note/`가 바뀐 상태로 push할 때마다 GitHub Actions(`.github/workflows/build-apps.yml`)가 새로 빌드해 올림.
- **Windows**: `WARPS-Note-Windows.zip` → `WARPS-Note-Setup-<버전>.exe` 실행. 코드 서명 인증서가 없어 SmartScreen 경고가 나오면 "추가 정보 → 실행"을 누름.
- **Android**: `WARPS-Note-Android.zip` → APK 설치("알 수 없는 앱 설치" 허용 필요).

## Windows 앱
- 웹앱을 Electron으로 감싼 앱임(`warps-note/desktop/`). 필압 펜(Windows Ink), 오프라인 사용, 파일 저장, 인쇄를 지원함.
- 손글씨·캡처 인식은 Windows에서는 Claude API 키로 동작함(ML Kit는 Android 전용).
- Google 동기화: Cloud Console에서 OAuth 클라이언트 유형 **데스크톱 앱**을 만들어 클라이언트 ID와 보안 비밀번호를 앱 설정에 입력함. 로그인은 기본 브라우저에서 진행됨.
- 직접 빌드(Windows PC에서):
  ```bash
  cd warps-note && npm install && npm run build && cd desktop && npm install && npm run dist
  ```

## Android 앱 (APK)
- 직접 빌드하려면 Android Studio(SDK)와 JDK 21을 설치한 뒤 실행함:
  ```bash
  cd warps-note && npm install && npm run android:apk
  ```
- Play 스토어용 서명 APK가 필요하면 저장소 Secrets에 `WARPS_KEYSTORE_BASE64`, `WARPS_KEYSTORE_PASSWORD`, `WARPS_KEY_ALIAS`, `WARPS_KEY_PASSWORD`를 등록함. 등록하지 않으면 저장소에 포함된 디버그 키(`android/app/warps-debug.keystore`, 비밀번호 android)로 서명함.

## AI 인식 설정 (수식 인식, AI 정리)
앱의 설정 → 인식에 Anthropic API 키(console.anthropic.com에서 발급)를 입력함. 키는 기기에만 저장되고 동기화되지 않음. 기본 모델은 Claude Opus 5.5이고 Sonnet 5.5와 Haiku 5.5로 바꿀 수 있음. 인식 요청은 서버 측 거절 대체(fallbacks)를 켜서 보냄(Haiku 제외).

## Google 동기화 설정
1. Google Cloud Console에서 프로젝트를 만들고 **Google Drive API**를 사용 설정함.
2. OAuth 동의 화면을 구성함(외부 유형, 테스트 사용자에 본인 Gmail 추가).
3. 사용자 인증 정보에서 **OAuth 클라이언트 ID(웹 애플리케이션)**를 만들고, 승인된 JavaScript 원본에 배포 주소(예: `https://<user>.github.io`)를 추가함.
4. **Android 앱**에서 쓰려면 같은 프로젝트에 OAuth 클라이언트 ID를 하나 더 만듦: 유형 **Android**, 패키지 이름 `com.warps.note`, SHA-1 `E9:1D:66:34:26:B3:FD:D3:2F:80:71:A6:22:7D:CF:2E:05:4C:85:5F`(포함된 디버그 키 기준. 별도 릴리스 키로 서명하면 그 키의 SHA-1도 추가해야 함).
5. 앱의 설정 → Google 동기화에는 **웹 애플리케이션** 클라이언트 ID를 붙여넣음(Android 앱에서도 같은 웹 클라이언트 ID를 씀).

## 제한 사항
- **다른 노트앱 가져오기**: 백업 형식은 공식 문서가 없음. 가져오기 기능은 커뮤니티의 역분석 결과를 바탕으로 만들었음(AES-128-CBC, OpenSSL MD5 키 유도, 고정 솔트, 앞부분 오프셋 0 또는 28). 일부 앱 버전의 백업은 인식되지 않을 수 있음. 원래 앱에서 잠근 노트는 제목만 가져옴.
- **리마인더**: Android 앱은 시스템 알람으로 앱이 꺼져 있어도 알림이 옴. 웹앱은 앱이나 브라우저가 실행 중일 때만 정확함.
- **수식 인식**: ML Kit에는 수식 모델이 없어 Claude API 키가 필요함. 손글씨 → 텍스트와 캡처 → 텍스트는 Android에서 키 없이 기기 안에서 동작함.
- **스크린샷 자동 감지**: 캡처할 때마다 자동으로 처리하지 않음(백그라운드 저장소 감시 권한이 필요하기 때문). 캡처 후 "공유 → WARPS Note"를 누르거나 앱에서 이미지를 선택해야 함.
- **마스터 비밀번호**: 잊어버리면 잠긴 노트를 복구할 수 없음(서버에 저장하지 않음).
