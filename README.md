# 방탈출 예약 사이트

학교 방탈출용 예약 사이트입니다. 외부 패키지가 없어 **Node.js만 설치되어 있으면** 바로 실행됩니다.

- 09:00 ~ 11:00, 15분 간격 8타임 (09:00, 09:15, … 10:45)
- 한 타임에는 한 팀만 예약할 수 있음. 여러 팀이 동시에 눌러도 한 팀만 성공
- 한 학생은 한 팀에만 들어갈 수 있음(같은 학번 중복 예약 불가)
- 팀원 4~6명, 전원의 이름·학번·전화번호 필수
- 예약을 취소하면 그 시간이 바로 다시 열리고, 열려 있는 모든 화면에 실시간으로 반영됨
- 운영진 페이지(`/admin`): 타임별 명단, 취소 내역, 활동 로그(예약·취소·실패·로그인), CSV 다운로드, 운영진 강제 취소

## 1. 실행하기

1. [Node.js](https://nodejs.org) LTS 버전을 설치합니다 (18 이상).
2. 이 폴더에서 터미널(명령 프롬프트)을 열고 실행합니다.

```bash
node server.js
```

3. 브라우저에서 접속합니다.
   - 예약 페이지: http://localhost:3000
   - 운영진 페이지: http://localhost:3000/admin

터미널에 `같은 와이파이 http://192.168.x.x:3000` 주소가 함께 나옵니다. 같은 와이파이에 연결된 휴대폰에서는 그 주소로 접속할 수 있습니다.

## 2. 꼭 바꿀 설정 (`config.js`)

| 항목 | 설명 |
| --- | --- |
| `adminPassword` | 운영진 비밀번호. **아래 `config.local.js`에 적으세요.** 아무 데도 없으면 실행할 때마다 임시 비밀번호가 터미널에 나옵니다. |
| `eventDates` | 행사 날짜. 예: `['2026-12-21']`. 적어 두면 이미 시작한 시간은 자동으로 예약·취소가 막힙니다. 여러 날이면 날짜를 여러 개 적으세요(날짜 탭이 생깁니다). |
| `notice` | 장소·집합 안내 문구 |
| `studentIdPattern` | 학번 형식. 기본은 숫자 4~10자리. 5자리만 받으려면 `'^[0-9]{5}$'` |
| `startTime`, `endTime`, `slotMinutes` | 운영 시간과 간격 |
| `minMembers`, `maxMembers` | 팀 인원 |

### 비밀번호는 `config.local.js`에

이 저장소는 공개라서 `config.js`에 비밀번호를 적어 올리면 누구나 볼 수 있습니다. 대신 같은 폴더에 `config.local.js` 파일을 만들어 아래처럼 적으세요. 이 파일은 `.gitignore`에 들어 있어 GitHub에 올라가지 않고, 여기 적은 값이 `config.js`보다 우선합니다.

```js
module.exports = {
  adminPassword: '비밀번호',
};
```

설정을 바꾼 뒤에는 서버를 껐다(Ctrl + C) 다시 켜세요.

## 3. 학생들이 밖에서(데이터로) 접속하게 하려면

학교 와이파이는 기기끼리 접속을 막는 경우가 많습니다. 그럴 때 쓸 수 있는 방법입니다.

**A. 운영진 노트북에서 실행 + 터널 (무료, 가장 간단)**
노트북에서 `node server.js`를 켜 둔 채로 [cloudflared](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/)를 설치하고 실행합니다.

```bash
cloudflared tunnel --url http://localhost:3000
```

`https://○○○.trycloudflare.com` 주소가 나오면 그 주소를 학생들에게 공유하면 됩니다. 개인정보가 노트북에만 저장된다는 장점이 있습니다. 다만 터널을 다시 켜면 주소가 바뀌고, 노트북이 꺼지거나 잠자기 모드가 되면 접속이 끊깁니다.

**B. 호스팅 서비스에 올리기 (Railway, Render 등)**
시작 명령은 `node server.js`, 비밀번호는 환경변수 `ADMIN_PASSWORD`로 넣으세요.
⚠ 예약 데이터는 파일(`data/db.json`)에 저장됩니다. 무료 호스팅은 재시작할 때 파일이 지워지는 경우가 많으니, **영구 저장 디스크(Volume)** 를 연결하고 환경변수 `DATA_DIR`를 그 경로로 지정해야 합니다.

## 4. 데이터와 개인정보

- 모든 예약·로그는 `data/db.json` 한 파일에 저장됩니다. 서버를 꺼도 남아 있습니다.
- 학생 화면에서는 다른 팀 정보가 보이지 않고, 예약 조회 화면에서도 전화번호 가운데가 가려집니다.
- **행사가 끝나면** 운영진 페이지에서 CSV를 받아 둔 뒤 `data/db.json`을 지워 개인정보를 파기하세요. 새로 시작할 때도 이 파일을 지우면 됩니다.

## 파일 구성

```
server.js          서버 (예약·취소·운영진 API, 저장, 실시간 알림)
config.js          설정
config.local.js    이 컴퓨터 전용 설정·비밀번호 (직접 만듦, GitHub에 안 올라감)
public/index.html  예약 페이지
public/app.js
public/admin.html  운영진 페이지
public/admin.js
public/style.css   공포 테마 디자인
data/db.json       예약 데이터 (실행하면 자동 생성)
```
