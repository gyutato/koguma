// 보드 창의 스크린샷(개발용). main.js를 그대로 띄우고, 창이 다 그려지면 찍고 끝낸다.
//   SHOT_OUT=/tmp/x/normal-light SHOT_THEME=light|dark SHOT_STEPS=first,full,open,proposals \
//   KOGUMA_BIN=fixtures/fake-koguma.js KOGUMA_FIXTURE=normal electron scripts/shot.js
// first: 창 크기 그대로(첫 화면), full: 페이지 전체, open: 첫 하다 만 task를 펼친 첫 화면,
// proposals|dump|parked: 아래 막대의 그 목록을 펼친 첫 화면.
// main.js는 스스로 띄우는 창을 showInactive로 보이므로, 찍는 동안 키보드 focus를 가져가지 않는다.
// 클릭은 페이지 안의 DOM click으로만 하고, 클립보드는 쓰지 않는다.
const { app, nativeTheme } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const out = process.env.SHOT_OUT;
const steps = (process.env.SHOT_STEPS || 'first,full').split(',');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
nativeTheme.themeSource = process.env.SHOT_THEME || 'light';
fs.mkdirSync(path.dirname(out), { recursive: true });

app.on('browser-window-created', (_, win) => {
  win.webContents.once('did-finish-load', async () => {
    const wc = win.webContents;
    const js = (code) => wc.executeJavaScript(code);
    for (let i = 0; i < 100; i++) {
      if (await js('document.body.dataset.rendered === "1" && document.fonts.status === "loaded"')) break;
      await sleep(100);
    }
    await sleep(400);
    wc.debugger.attach('1.3');
    const cdp = (m, p) => wc.debugger.sendCommand(m, p);
    const shoot = async (name) => {
      const { data } = await cdp('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(`${out}-${name}.png`, Buffer.from(data, 'base64'));
    };
    const reset = () => js('window.scrollTo(0, 0); document.activeElement && document.activeElement.blur(); true');
    const [w, hgt] = win.getContentSize();
    for (const step of steps) {
      if (step === 'first') await shoot('first');
      if (step === 'full') {
        const full = await js('document.documentElement.scrollHeight');
        await cdp('Emulation.setDeviceMetricsOverride', { width: w, height: full, deviceScaleFactor: 0, mobile: false });
        await sleep(300);
        await shoot('full');
        await cdp('Emulation.clearDeviceMetricsOverride');
        await sleep(200);
      }
      if (step === 'open') {
        await js('document.querySelector(".row") && document.querySelector(".row").click(); true');
        await sleep(200);
        await shoot('open');
        await js('document.querySelector(".row") && document.querySelector(".row").click(); true');
      }
      if (['proposals', 'dump', 'parked'].includes(step)) {
        await js(`document.querySelector('[data-k="key:${step}"]').click(); true`);
        await sleep(200);
        await shoot(step);
        await js(`document.querySelector('[data-k="key:${step}"]').click(); true`);
      }
      if (step === 'narrow') {
        await cdp('Emulation.setDeviceMetricsOverride', { width: 500, height: hgt, deviceScaleFactor: 0, mobile: false });
        await sleep(300);
        await shoot('narrow');
        const full = await js('document.documentElement.scrollHeight');
        await cdp('Emulation.setDeviceMetricsOverride', { width: 500, height: full, deviceScaleFactor: 0, mobile: false });
        await sleep(300);
        await shoot('narrow-full');
        await cdp('Emulation.clearDeviceMetricsOverride');
      }
      await reset();
    }
    // 겹침과 넘침 점검: 가로로 넘치는 요소와 잘린(줄임표) 칸의 수
    const report = await js(`(() => {
      const over = [...document.querySelectorAll('main *, footer *, header *')].filter(e => getComputedStyle(e).display !== 'inline' && !e.classList.contains('cut') && e.scrollWidth > e.clientWidth + 1).map(e => e.className || e.tagName);
      const pageOver = document.documentElement.scrollWidth > document.documentElement.clientWidth;
      const cut = [...document.querySelectorAll('.cut')].filter(e => e.scrollWidth > e.clientWidth + 1).length;
      const left = document.querySelector('.left') || document.querySelector('#s-left');
      const lastLeft = document.querySelector('.left > li:last-child') || document.querySelector('#s-left + .empty');
      const footTop = document.querySelector('footer').getBoundingClientRect().top;
      return { pageOver, over, cut, leftBottom: lastLeft ? Math.round(lastLeft.getBoundingClientRect().bottom) : null, footTop: Math.round(footTop), viewport: innerHeight };
    })()`);
    console.log(`SHOT ${path.basename(out)} ${JSON.stringify(report)}`);
    app.quit();
  });
});

require('../main.js');
