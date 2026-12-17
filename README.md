# 방탈출 예약 사이트

학교 방탈출용 예약 사이트입니다. **Node.js만 설치되어 있으면** 바로 실행됩니다.
학생들이 어디서든 들어올 인터넷 주소가 필요하면 아래 버튼으로 Render에 무료로 올릴 수 있습니다([3번](#3-인터넷에-올리기) 참고).

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/kimsuho0120-commits/escape-room-booking)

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

터미널의 `다른 기기 http://192.168.x.x:3000` 줄에 나온 주소로, 같은 와이파이에 연결된 휴대폰에서 접속할 수 있습니다. 처음 실행할 때 Windows 방화벽 창이 뜨면 **[허용]**을 눌러야 합니다.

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

## 3. 인터넷에 올리기

### A. Render에 무료로 올리기 (추천)

예약은 Render의 무료 Postgres 데이터베이스에 저장되어, 서버가 잠들거나 다시 켜져도 지워지지 않습니다. 카드 등록 없이 GitHub 계정으로 가입할 수 있습니다.

1. 위의 **Deploy to Render** 버튼을 누르고 GitHub 계정으로 로그인합니다.
2. Render가 GitHub 저장소 접근을 물으면 `escape-room-booking`을 허용합니다.
3. 설정 화면의 `ADMIN_PASSWORD` 칸에 운영진 비밀번호를 적습니다. 비워 두면 `config.js`의 `0000`이 쓰입니다.
4. **Deploy Blueprint**(또는 Apply)를 누르고 몇 분 기다립니다. 웹 서버와 데이터베이스가 함께 만들어집니다.
5. 웹 서비스 화면 위쪽의 `https://escape-room-booking-○○○○.onrender.com` 주소를 학생들에게 공유합니다. 운영진 페이지는 그 주소 뒤에 `/admin`을 붙이면 됩니다.

알아 둘 점

- **처음 열 때 느릴 수 있음:** 무료 서버는 15분 동안 아무도 안 들어오면 잠들고, 다음 접속 때 깨어나는 데 1분쯤 걸립니다. 예약은 지워지지 않습니다. 행사 당일에는 운영진 페이지를 열어 두면(30초마다 새로고침) 서버가 잠들지 않습니다.
- **데이터베이스는 30일 뒤 만료:** Render 무료 데이터베이스는 만든 날부터 30일 뒤 만료되고, 그 뒤 14일이 지나면 데이터가 삭제됩니다. 행사 1~2주 전에 배포하고, 행사가 끝나면 CSV를 받아 두세요.
- **코드를 고치면 자동 반영:** GitHub에 올리면 Render가 다시 배포합니다. 예약은 데이터베이스에 그대로 남습니다.
- **서버는 한 대만:** 인스턴스 수를 늘리면 같은 시간 중복 예약 방지가 깨집니다.

### B. 운영진 노트북에서 실행 + 터널

노트북에서 `node server.js`를 켜 둔 채로 [cloudflared](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/)를 설치하고 실행합니다.

```bash
cloudflared tunnel --url http://localhost:3000
```

`https://○○○.trycloudflare.com` 주소가 나오면 그 주소를 학생들에게 공유하면 됩니다. 개인정보가 노트북에만 저장된다는 장점이 있습니다. 다만 터널을 다시 켜면 주소가 바뀌고, 노트북이 꺼지거나 잠자기 모드가 되면 접속이 끊깁니다.

## 4. 데이터와 개인정보

- 노트북에서 실행하면 모든 예약·로그가 `data/db.json` 한 파일에 저장됩니다. Render에서는 Postgres 데이터베이스(`escape-room-db`)에 저장됩니다. 어느 쪽이든 서버를 꺼도 남아 있습니다.
- 학생 화면에서는 다른 팀 정보가 보이지 않고, 예약 조회 화면에서도 전화번호 가운데가 가려집니다.
- **행사가 끝나면** 운영진 페이지에서 CSV를 받아 둔 뒤 개인정보를 파기하세요. 노트북은 `data/db.json` 파일을, Render는 대시보드에서 `escape-room-db` 데이터베이스를 삭제하면 됩니다.

## 파일 구성

```
server.js          서버 (예약·취소·운영진 API, 실시간 알림)
storage.js         저장소 (파일 또는 Postgres)
render.yaml        Render 배포 설정
config.js          설정
config.local.js    이 컴퓨터 전용 설정·비밀번호 (직접 만듦, GitHub에 안 올라감)
public/index.html  예약 페이지
public/app.js
public/admin.html  운영진 페이지
public/admin.js
public/style.css   공포 테마 디자인
data/db.json       예약 데이터 (노트북에서 실행하면 자동 생성)
```
