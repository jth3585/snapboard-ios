# SnapBoard 내부 TestFlight 준비

목표는 본인 아이폰에서 **TestFlight로 설치**하는 것입니다. 이 절차는 외부 베타 배포나 앱스토어 심사 제출을 하지 않습니다. 기존 Safari 연결은 설치를 마칠 때까지 유지하세요.

## 1. 앱 등록

- [Apple Developer → Identifiers](https://developer.apple.com/account/resources/identifiers/list)에서 **+ → App IDs → App**을 선택합니다. Explicit 번들 ID는 프로젝트와 같은 `app.snapboard.mobile`을 사용합니다. 새 앱을 등록하는 경우 별도 기능을 켤 필요가 없습니다.
- [App Store Connect → 나의 앱](https://appstoreconnect.apple.com/apps)에서 **+ → 신규 앱**을 선택합니다. iOS, 앱 이름, 한국어, 등록한 번들 ID를 선택하고 팀 내에서 고유한 SKU를 입력합니다. 예시로 `snapboard-ios-001`을 쓸 수 있습니다.
- 다른 ID로 등록했다면 먼저 Xcode 프로젝트, `capacitor.config.json`, 기기용 빌드와 TestFlight 워크플로의 `IOS_BUNDLE_ID`를 일치시킵니다. 첫 업로드 후에는 같은 앱 레코드에서 번들 ID를 변경할 수 없습니다.

## 2. 업로드 권한 보호

저장소의 **Settings → Environments → New environment**를 열고 이름을 `testflight`로 만듭니다.

1. **Required reviewers**에 저장소 소유자인 본인을 지정합니다. 1인 팀이라면 본인이 실행한 작업도 검토할 수 있어야 합니다.
2. **Deployment branches and tags → Selected branches and tags → Add deployment branch or tag rule**에서 **Branch**와 `main`을 지정합니다. 태그에는 허용하지 않습니다.
3. 보호 규칙을 저장합니다. 일반 저장소 Secrets, Variables, 이슈, Actions의 실행 입력란에 키를 올리지 마세요. 보호 설정을 마친 후에만 해당 환경의 **Environment secrets**를 사용합니다.

## 3. Apple 인증 자료

[App Store Connect → 사용자 및 액세스 → 통합](https://appstoreconnect.apple.com/access/integrations/api)에서 **App Store Connect API**를 확인합니다. 처음이라면 계정 소유자의 접근 신청과 Apple 승인이 필요할 수 있습니다. 이미 신청 중이면 승인을 기다립니다.

앱 업로드에는 **App Store Connect 팀 API 키**를 사용합니다. 서명에는 아래에서 준비하는 배포용 인증서와 프로파일을 사용합니다. 팀 키는 역할 범위 내에서 팀 전체 앱에 적용됩니다. 기존의 광범위한 관리 키를 재사용하지 마세요. 별도 키를 만들고, 권한 부여가 적절한지 판단하기 어렵다면 여기서 멈추고 팀 관리자와 확인하세요. 개인용 API 키나 APNs 키는 이 워크플로와 호환되지 않습니다.

| testflight 환경의 비밀값 이름 | 입력 위치와 내용 |
|---|---|
| `APPLE_TEAM_ID` | [Apple Developer 계정](https://developer.apple.com/account)의 멤버십 정보에 있는 10자리 Team ID |
| `ASC_ISSUER_ID` | App Store Connect API의 Team Keys 화면에 있는 Issuer ID |
| `ASC_KEY_ID` | 사용할 팀 키의 Key ID |
| `ASC_PRIVATE_KEY` | 발급받은 .p8 파일 전체를 처음과 마지막 줄까지 줄바꿈 그대로 입력 |

키는 Apple에서 한 번만 다운로드할 수 있습니다. 원본을 안전하게 보관하고 채팅, 저장소 파일, 스크린샷으로 공유하지 마세요. 승인한 업로드 동안 GitHub 호스팅 실행기가 이 키를 사용합니다. 키를 잘못 공유했다면 Apple에서 폐기하세요. 더 이상 사용하지 않을 때에는 GitHub의 해당 환경에서도 삭제합니다.

## 4. 수동 서명 준비

[Apple Developer 인증서](https://developer.apple.com/account/resources/certificates/list)에서 배포용 인증서와 개인 키를 관리하세요. 이미 본인 권한으로 사용할 수 있는 배포용 .p12와 비밀번호가 있다면 재사용할 수 있습니다. 인증서 목록의 .cer만으로는 서명할 수 없습니다. 다른 앱이 사용하는 인증서를 폐기하지 마세요.

1. 필요한 경우 계정 소유자가 로컬 PC에서 CSR과 암호화한 개인 키를 만들고 Apple Distribution을 발급합니다. Apple에는 CSR만 제출합니다. 발급한 .cer와 같은 요청의 개인 키로 암호화한 .p12를 준비하세요.
2. [프로파일](https://developer.apple.com/account/resources/profiles/list)에서 Distribution → App Store Connect를 선택합니다. 명시적 App ID `app.snapboard.mobile`과 해당 .p12에 포함된 배포 인증서를 선택하고 프로파일을 생성해 .mobileprovision 파일을 받습니다.
3. 다음 세 값을 `testflight`의 Environment secrets에 추가하세요. 파일은 각각 원본 바이너리를 Base64로 한 번만 인코딩합니다. Base64 값도 해당 파일과 똑같이 보호하세요. 개인 키와 비밀번호를 채팅이나 저장소에 넣지 마세요.

| 환경 비밀값 이름 | 내용 |
|---|---|
| `IOS_DISTRIBUTION_P12_BASE64` | 개인 키를 포함한 배포용 .p12 파일의 Base64 |
| `IOS_DISTRIBUTION_P12_PASSWORD` | .p12 비밀번호 원문 |
| `IOS_APP_STORE_PROFILE_BASE64` | SnapBoard 전용 .mobileprovision의 Base64 |

배포 인증서는 팀 내 다른 앱의 서명에도 쓰일 수 있습니다. 소유자가 검토한 코드에만 배포 권한을 주고, 필요가 끝난 비밀값은 환경에서 제거하세요. 파일이 만료되거나 인증서를 바꾸면 프로파일도 확인하세요.

실행기는 원본 .p12를 메모리에서 OpenSSL 3으로 검증하고, 짝이 맞는 인증서와 개인 키를 macOS 임시 키체인에 등록합니다. 인증서를 변환하거나 개인 키를 별도 PEM 파일로 풀 필요가 없습니다. 서명 전 빌드의 키체인 테스트에는 실행 중 생성한 일회용 테스트 인증서만 사용합니다.

프로파일을 설치할 때 파일명에는 발급된 UUID의 대소문자를 그대로 사용합니다. Xcode의 `PROVISIONING_PROFILE_SPECIFIER`와 내보내기 옵션에는 파일 내부의 `Name`을 동일하게 전달합니다. 승인 후 설치한 파일이 원본과 같은지, Xcode가 실제 팀과 프로파일 이름을 그대로 읽었는지 검사합니다. 이름과 팀 ID는 출력하지 않습니다. 최종 확인 단계에서 서명된 앱에 포함된 프로파일을 원본과 대조합니다.

## 5. 실행 및 확인

1. **Actions → iOS device archive**의 성공 여부를 먼저 확인합니다. Xcode가 예시 팀과 프로파일 값으로 앱의 Release 서명 설정을 읽는지 검사합니다. 실제 인증서로 서명하거나 업로드하지 않습니다.
2. 저장소 소유자가 **Actions → TestFlight internal → Run workflow**에서 `main`을 선택합니다. 입력란에는 `TESTFLIGHT`만 입력합니다. 자격 증명을 입력하지 않습니다.
3. 승인 요청이 표시되면 **Review deployments**에서 커밋과 워크플로, 서명 코드를 확인한 뒤 `testflight`를 승인합니다. 신뢰하지 않는 변경이 포함된 실행은 승인하지 마세요.
4. 승인된 GitHub 호스팅 Mac에서 팀과 앱 ID, 프로파일 유형과 만료일, 배포용 인증서 지문을 확인합니다. Xcode가 지정된 프로파일과 임시 키체인의 인증서로 배포용 아카이브를 새로 만들면서 서명합니다. 내장 프로파일과 서명을 확인한 후 로컬로 IPA를 내보내 검증합니다. 이 검사가 끝나야 업로드 키 파일을 만들고 내부 테스트용 업로드를 한 번 시도합니다. 작업 종료 시 키 파일, 프로파일, 서명한 아카이브와 임시 키체인을 정리합니다.
5. [App Store Connect](https://appstoreconnect.apple.com/apps)에서 앱의 **TestFlight** 탭을 엽니다. Apple 처리가 완료된 뒤 필요한 수출 규정 관련 질문에 직접 답하고, 내부 테스트 그룹에 본인의 계정과 빌드를 추가합니다. 외부 테스터에게는 배포되지 않습니다.
6. 아이폰에서 [TestFlight](https://apps.apple.com/app/testflight/id899247664)를 열고 초대를 수락한 뒤 설치합니다. 앱을 처음 열면 태블릿과 같은 HTTPS 릴레이 주소를 저장하세요. Safari의 저장 공간은 앱으로 자동 이전되지 않습니다. 미수신 사진을 모두 받은 뒤에만 태블릿의 기기 교체를 진행합니다.

## 점검 기준

일반 푸시와 PR은 Apple 업로드를 시작하지 않습니다. 공개 저장소의 표준 macOS 실행기를 사용합니다. 빌드 결과나 서명 로그를 공개 아티팩트로 올리지 않습니다. 내부 업로드와 설치 가능 여부는 서로 다른 단계이며, Apple의 처리 완료 상태를 별도로 확인해야 합니다.

### 서명 및 업로드가 실패할 때

실패 메시지는 Xcode 출력에서 찾은 단서에 따라 미리 정한 문구만 표시합니다. 한 번에 여러 단서가 표시될 수 있습니다. 재시도하기 전에 App Store Connect의 TestFlight에서 해당 빌드가 처리 중인지 먼저 확인하세요.

- `SETTINGS`는 Xcode의 Release 설정이 예상과 다를 때 표시됩니다. `SIGN_ARCHIVE`는 배포용 빌드와 서명, `ARCHIVE_PROFILE`과 `ARCHIVE_SIGNATURE`는 아카이브의 프로파일과 서명 검증 과정에서 발생하는 오류입니다.
- `LOCAL_EXPORT`는 실행기 내부에서 서명한 IPA를 만들지 못한 경우입니다. `IPA_CONTENTS`와 `IPA_SIGNATURE`는 생성된 파일의 구성, 앱 정보 또는 서명 검증이 실패한 경우입니다. 이 단계에서 실패하면 Apple 업로드 명령은 실행되지 않습니다.
- `XCODE_DELIVERY`는 로컬 IPA 검증을 통과한 뒤 Xcode의 내부 배포 명령이 실패한 경우입니다. Xcode가 원래 아카이브를 다시 처리하므로 이 표시만으로 Apple의 접수 여부를 알 수 없습니다. 알려진 오류 도메인과 ITMS 번호가 있으면 원본 로그 대신 해당 코드만 함께 표시합니다.
- `ICON`, `INFO_PLIST`, `SDK`, `ORIENTATIONS`, `PRIVACY`는 각각 아이콘, 앱 설정, SDK 버전, iPad 화면 방향, 개인정보 보호 선언에 관한 메시지가 감지됐다는 뜻입니다. ITMS 번호만으로 원인을 추정하지 않습니다.
- 실패 시 Xcode 종료 코드와 임시 배포 로그 유무를 표시합니다. `Filtered` 행은 오류 문구 중 미리 허용한 단어를 순서대로 표시합니다. 단어가 생략되므로 원문과 의미가 다를 수 있습니다. 이름, 경로, 원문 로그를 공개하지 않고 임시 폴더를 정리합니다.
- `AGREEMENT`가 표시되면 계정 소유자가 Apple Developer 계정의 미동의 약관을 확인합니다.
- `AUTHENTICATION` 또는 `TEAM`이 표시되면 팀, 발급자, 키 ID와 비공개 키의 조합을 확인합니다.
- `P12_FORMAT`은 .p12 파일의 Base64가 온전한지 확인합니다. `P12_INTEGRITY`는 비밀번호와 파일의 조합 또는 손상 여부를 확인합니다. 파일을 만든 PC에서 같은 .p12를 다시 열어 볼 수 있습니다.
- `P12_DECODE` 또는 `P12_PAIR`는 파일에 포함된 개인 키와 인증서를 확인합니다. `KEYCHAIN_`으로 시작하는 오류는 파일 검증 이후 Mac 키체인 처리 단계에서 발생합니다.
- `CLOUD_SIGNING_ACCESS`는 Xcode가 클라우드 서명 접근 문제를 명시한 경우입니다. `CERTIFICATE`와 `PROFILE`은 배포 인증서나 프로비저닝 프로파일을 함께 점검할 단서입니다.
- `ACCESS_DENIED` 또는 `UNCLASSIFIED`만으로 필요한 Apple 역할을 판단할 수 없습니다. 팀 전체에 적용되는 키의 권한을 높이기 전에 계정 및 앱 설정을 확인하세요.

[Apple의 팀 키 관리 방법](https://developer.apple.com/help/app-store-connect/get-started/app-store-connect-api/) · [클라우드 관리 인증서](https://developer.apple.com/help/account/certificates/cloud-managed-certificates/) · [내부 테스터 안내](https://developer.apple.com/help/app-store-connect/test-a-beta-version/add-internal-testers/)
