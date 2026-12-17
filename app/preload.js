// renderer가 쓸 수 있는 것은 이 셋뿐이다: 상태 받기, 상태 바뀜 듣기, 글자 복사.
// sandbox 안의 preload라 electron 모듈 중 contextBridge, ipcRenderer만 쓴다.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('koguma', {
  state: () => ipcRenderer.invoke('state'),
  onState: (fn) => ipcRenderer.on('state', (_, s) => fn(s)),
  copy: (text) => ipcRenderer.invoke('copy', String(text)),
});
