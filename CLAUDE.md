# AutoQ 유지보수 안내

사용자는 개발자가 아니다. 화면 문구와 설명은 쉬운 한국어로 쓴다. 의존성과 빌드 단계를 늘리지 않는다.

## 구조
- `autoq/web/logic.js` 순서 추천, 큐 표, 섞는 법, 가져오기 형식. 순수 함수만.
- `autoq/web/app.js` 화면. 프레임워크와 빌드 없음.
- `autoq/server.py` 화면이 부르는 기능. `api_이름` 메서드가 `/api/이름`이 된다.
- `autoq/spotify.py` 로그인(PKCE)과 플레이리스트.
- `autoq/store.py` 저장 파일.
- `install.sh` 설치와 업데이트. main 브랜치를 받는다.

## 지킬 것
- 저장소는 공개다. Client ID, 토큰, 개인 정보, 플레이리스트 내용을 넣지 않는다. Client secret은 쓰지 않는다.
- 원본 플레이리스트는 읽기만 한다. 새로 만드는 것은 사용자가 버튼을 누를 때만 한다.
- 오디오를 파일로 저장하거나, 복제 방지를 풀거나, 유튜브를 쓰는 기능은 넣지 않는다.
- 스포티파이 개발자 약관은 API를 쓰는 앱의 콘텐츠 분석을 금지한다. 소리 분석은 사용자가 정하기 전에는 합치지 않는다.
- 레코드박스 자동 조작은 사용자가 시험에 동의한 뒤에 붙인다. `ok`가 참인 곡만 대상으로 한다.
- 레코드박스와 스포티파이가 보여 주는 키는 틀리다는 것이 사용자의 판단이다. 자동으로 가져오거나 권하지 않는다.
- 저장 파일의 모양을 바꾸면 예전 파일도 읽히게 한다.

## 시험
```
python3 -m unittest discover tests
node --test tests/logic.test.mjs
uv run python -m autoq --browser
```
GitHub Actions가 Mac에서 설치와 창 열기까지 확인한다. 배포할 때는 `pyproject.toml`의 version을 올린다. (`uv lock`도 다시 실행)
