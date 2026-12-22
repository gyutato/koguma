# koguma

- 무엇을 하는지(상태 전이, 조건, 명령)는 `spec/koguma.yaml`에 있고 koguma가 그 파일을 실행한다. 문서에 옮겨 적지 않는다. 입구는 `koguma spec`과 `koguma --help`다.
- 왜 그렇게 하는지는 `docs/adr/`에 있다. 동작, 데이터 구조, 화면의 방향을 바꾸는 일을 설계하기 전에 `docs/adr/README.md`의 목록을 보고 관계있는 ADR을 읽는다.
- ADR과 어긋나는 변경은 만들기 전에 사용자에게 그 ADR을 들어 묻는다. 앞으로의 작업까지 묶는 결정이 새로 정해지면 `docs/adr/README.md`에 적힌 대로 ADR을 쓴다.
