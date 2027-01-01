// 每天自動抓「今天的表演時間」，輸出成 shows.json（給 Apps Script 讀）
// 1) 先用真正的瀏覽器開 USJ 官網時刻表頁（JavaScript 會執行，所以讀得到內容）
//    「時刻表」和「運行時間」是兩個分頁，第二個分頁沒點開時文字是隱藏的，所以直接讀網頁元素。
//    兩個分頁都讀到，就是「今天園區的完整設施名單」，App 會照這份名單自動上架／下架設施。
// 2) 官網讀不到或日期不是今天，改讀「ユニバリアル」每日更新頁
// 都失敗就不動 shows.json（保留上一份）。
// 只有「已經過了日本時間 10:00，而且今天一次都還沒抓成功」才算真的失敗（亮紅燈、寄信通知）；
// 清晨官網還沒放上今天的時刻表、或今天已經抓過成功的資料時，只記錄原因、不寄失敗信。
import fs from 'node:fs';
import puppeteer from 'puppeteer';

const argv = process.argv.slice(2);
const opt = (name, def) => { const i = argv.indexOf('--' + name); return i >= 0 && argv[i + 1] ? argv[i + 1] : def; };
const OUT = opt('out', 'shows.json');
const OFFICIAL = opt('official', 'https://www.usj.co.jp/web/ja/jp/attractions/show-and-attraction-schedule');
const FALLBACK = opt('fallback', 'https://usjreal.asumirai.info/show/usj-show-realtime.html');
const JST_NOW = new Date(Date.now() + 9 * 3600e3);
const TODAY = opt('date', JST_NOW.toISOString().slice(0, 10));   // 日本時間的今天
const JST_HOUR = Number(opt('hour', JST_NOW.getUTCHours() + JST_NOW.getUTCMinutes() / 60));   // --hour 只在測試時用
const ALERT_AFTER_HOUR = 10;   // 日本時間幾點以後還抓不到今天的資料，才寄失敗通知

const TIME_RE = /\d{1,2}:\d{2}|休演|休止中|随時運行/;
const SYMBOLS_RE = /^[〜～~\-から・＆&™®\s]+$/;

// 把文字行解析成 [{name, text}]：支援「名稱 時間…」同一行，或名稱一行、時間在後面幾行
export function parseEntries(lines) {
  const out = [];
  let cur = null;
  const flush = () => { if (cur && cur.name && cur.tokens.length && !/^(開始|次回|次の(公演|回)|終了|公演時間|時間|まもなく|本日)$/.test(cur.name.replace(/[\s:：]/g, ''))) out.push({ name: cur.name, text: cur.tokens.join(' ') }); cur = null; };
  for (const raw of lines) {
    const s = raw.replace(/^[-*•・]\s*/, '').replace(/^\d+\.\s*/, '').replace(/開始\s*\d{1,2}:\d{2}/g, '').trim();
    if (!s || /^\d+\.?$/.test(s)) continue;
    const m = s.match(TIME_RE);
    if (!m) {
      if (SYMBOLS_RE.test(s) && cur) { if (cur.tokens.length) cur.tokens.push(s); else { cur.name += s; if (/[＆&]/.test(s)) cur.joiner = true; } continue; }
      if (cur && cur.joiner && !cur.tokens.length) { cur.name += ' ' + s; cur.joiner = false; continue; }
      flush(); cur = { name: s, tokens: [], joiner: false };
      continue;
    }
    const namePart = s.slice(0, m.index).trim();
    const rest = s.slice(m.index);
    if (namePart && !SYMBOLS_RE.test(namePart)) {
      if (cur && cur.joiner && !cur.tokens.length) { cur.name += ' ' + namePart; cur.joiner = false; cur.tokens.push(rest); }
      else { flush(); cur = { name: namePart, tokens: [rest], joiner: false }; }
    } else if (cur) cur.tokens.push(s);
  }
  flush();
  return out;
}

const ymd = (m) => `${m[1]}-${String(m[2]).padStart(2, '0')}-${String(m[3]).padStart(2, '0')}`;
const DATE_ONLY_RE = /^(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日(?:\s*[（(][日月火水木金土][）)])?$/;

// 官網（渲染後的文字）：日期標題 → 「時刻表」區段 → 「運行時間」區段
// dom：直接從網頁元素讀到的 { shows, operations }，有讀到就優先使用（不受電腦版／手機版版面影響）
export function parseOfficialText(text, today, dom) {
  const lines = text.split('\n').map((s) => s.replace(/[\u00a0\u3000]/g, ' ').trim()).filter(Boolean);
  const dates = lines.map((l) => l.match(DATE_ONLY_RE)).filter(Boolean).map(ymd);
  if (!dates.includes(today)) return { error: `官網頁面的日期不是今天（找到：${dates.slice(0, 3).join(', ') || '沒有日期'}）` };
  if (dom && dom.shows.length >= 5) return { shows: dom.shows, operations: dom.operations };
  const iShow = lines.findIndex((l) => /^時刻表$/.test(l));
  const iOp = lines.findIndex((l) => /^運行時間$/.test(l));
  if (iShow < 0) return { error: '官網頁面找不到「時刻表」區段' };
  const endShow = iOp > iShow ? iOp : lines.length;
  const stop = lines.findIndex((l, i) => i > Math.max(iOp, iShow) && /休止情報|お知らせ|Copyright|©|ご来場前に/.test(l));
  const shows = parseEntries(lines.slice(iShow + 1, endShow));
  const operations = iOp >= 0 ? parseEntries(lines.slice(iOp + 1, stop > 0 ? stop : lines.length)).filter((e) => /随時運行|[〜～]/.test(e.text)) : [];
  if (shows.length < 5) return { error: `官網只解析到 ${shows.length} 個表演（頁面格式可能改了）` };
  return { shows, operations };
}

// 「ユニバリアル」每日更新頁
export function parseFallbackText(text, today) {
  const lines = text.split('\n').map((s) => s.replace(/[\u00a0\u3000]/g, ' ').trim()).filter(Boolean);
  const SEC = /^(?:ユニバ\s*)?(?:期間限定！?イベント|人気のショー|ショー運営状況)$/;
  const first = lines.findIndex((l) => SEC.test(l));
  if (first < 0) return { error: '備援頁面找不到表演區段' };
  let heading = '';
  for (let i = first - 1; i >= Math.max(0, first - 8); i--) {
    const m = lines[i].match(/(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
    if (m && /[（(][日月火水木金土][）)]/.test(lines[i])) { heading = ymd(m); break; }
  }
  if (heading !== today) return { error: `備援頁面的日期不是今天（${heading || '找不到'}）` };
  const endRel = lines.slice(first + 1).findIndex((l) => /今日のショー時刻表はこちら|待ち時間ショートカット|休止のショー/.test(l));
  const region = lines.slice(first + 1, endRel >= 0 ? first + 1 + endRel : lines.length).filter((l) => !/^(?:ユニバ\s*)?(?:期間限定|人気のショー|ショー運営状況)/.test(l));
  const shows = parseEntries(region);
  if (shows.length < 5) return { error: `備援頁面只解析到 ${shows.length} 個表演` };
  return { shows, operations: [] };
}

// ready(text) 回傳 true 才算內容載入完成；等不到也照樣把目前的文字交回去，讓後面判斷原因
async function pageText(browser, url, ready, extract) {
  const page = await browser.newPage();
  try {
    await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36');
    await page.setExtraHTTPHeaders({ 'Accept-Language': 'ja,zh-TW;q=0.8,en;q=0.6' });
    const res = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    if (res && res.status() >= 400) throw new Error(`HTTP ${res.status()}`);
    if (ready) {
      // 官網的時刻表是頁面打開後才用 JavaScript 載入的：要等到真的出現時間，不能只看到「時刻表」標題就讀
      await page.waitForFunction(ready, { timeout: 40000, polling: 1000 }).catch(() => {});
    }
    const text = await page.evaluate(() => document.body ? document.body.innerText : '');
    return extract ? { text, extra: await page.evaluate(extract) } : { text, extra: null };
  } finally { await page.close(); }
}

// 官網：「時刻表」到「運行時間」之間出現時間，才算時刻表載入完成
function officialReady() {
  const t = document.body ? document.body.innerText : '';
  const i = t.indexOf('時刻表');
  if (i < 0) return false;
  const j = t.indexOf('運行時間', i);
  if (document.querySelectorAll('ul.attraction > li').length < 15) return false;   // 「運行時間」分頁也要載入完成
  return /\d{1,2}:\d{2}|休演|休止中/.test(t.slice(i));
}
// 官網兩個分頁的網頁元素：表演 ul.show、設施 ul.attraction（藏在分頁裡也讀得到）
function officialDom() {
  const clean = (x) => (x || '').replace(/[\u00a0\u3000\s]+/g, ' ').trim();
  const txt = (li, sel) => { const e = li.querySelector(sel); return clean(e && e.textContent); };
  const shows = [...document.querySelectorAll('ul.show > li')].map((li) => {
    const nameEl = li.querySelector('.show-name');
    const name = clean(nameEl && nameEl.textContent);
    const times = [...li.querySelectorAll('.show-times .time')].map((e) => clean(e.textContent)).filter((x) => /^\d{1,2}:\d{2}$/.test(x));
    let text = times.join(' ');
    if (!text && nameEl) { const c = li.cloneNode(true); c.querySelector('.show-name').remove(); text = clean(c.textContent); }
    return { name, text };
  }).filter((e) => e.name && /\d{1,2}:\d{2}|休演|休止/.test(e.text));
  const operations = [...document.querySelectorAll('ul.attraction > li')].map((li) => (
    { name: txt(li, '.attraction-name'), text: clean(txt(li, '.attraction-time') + ' ' + txt(li, 'p.attraction-status')) }
  )).filter((e) => e.name && e.text);
  return { shows, operations };
}
function fallbackReady() {
  const t = document.body ? document.body.innerText : '';
  return /ショー/.test(t) && /\d{1,2}:\d{2}/.test(t);
}

// 讀一次失敗（逾時、內容還沒出來）就再試一次
async function fetchWithRetry(browser, url, ready, parse, label, problems, extract) {
  let lastText = '';
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const got = await pageText(browser, url, ready, extract);
      lastText = got.text;
      const r = parse(lastText, TODAY, got.extra);
      if (!r.error) return { result: r, text: lastText };
      if (attempt === 2) problems.push(label + '：' + r.error);
    } catch (e) {
      if (attempt === 2) problems.push(label + '：' + String(e.message || e).slice(0, 120));
    }
  }
  return { result: null, text: lastText };
}

function readPrevious() {
  try { return JSON.parse(fs.readFileSync(OUT, 'utf8')); } catch (e) { return null; }
}

async function main() {
  const browser = await puppeteer.launch({
    headless: 'new',
    executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || undefined,
    args: ['--no-sandbox', '--disable-setuid-sandbox']
  });
  let result = null, source = '';
  const problems = [];
  let officialText = '';
  try {
    const off = await fetchWithRetry(browser, OFFICIAL, officialReady, parseOfficialText, '官網', problems, officialDom);
    officialText = off.text;
    if (off.result) { result = off.result; source = 'official'; }
    else {
      const fb = await fetchWithRetry(browser, FALLBACK, fallbackReady, parseFallbackText, '備援', problems);
      if (fb.result) { result = fb.result; source = 'usjreal'; }
    }
  } finally { await browser.close(); }
  console.log('今天（日本時間）：' + TODAY + '　現在：' + JST_NOW.toISOString().slice(11, 16));
  if (!result) {
    const prev = readPrevious();
    const haveToday = prev && prev.date === TODAY;
    const shouldAlert = !haveToday && JST_HOUR >= ALERT_AFTER_HOUR;
    console.log('這次沒抓到，不更新 ' + OUT + '：\n - ' + problems.join('\n - '));
    if (haveToday) console.log('今天已經有抓成功的資料（' + prev.fetched_at + '），沿用，不算失敗。');
    else if (!shouldAlert) console.log('日本時間還沒到 ' + ALERT_AFTER_HOUR + ':00（官網可能還沒放上今天的時刻表），先不算失敗，下一輪再抓。');
    if (!shouldAlert) process.exit(0);
    // 真的失敗：印出官網頁面開頭的文字，方便判斷官網版面是不是改了
    if (officialText) {
      const head = officialText.split('\n').map((x) => x.trim()).filter(Boolean).slice(0, 80).join('\n');
      console.error('\n===== 官網頁面文字（前 80 行，請整段複製給開發者）=====\n' + head + '\n===== 結束 =====');
    }
    console.error('已過日本時間 ' + ALERT_AFTER_HOUR + ':00，今天仍沒有抓到表演時間。');
    process.exit(1);
  }
  const next = { date: TODAY, fetched_at: new Date().toISOString(), source, shows: result.shows, operations: result.operations };
  let changed = true;
  try {
    const prev = JSON.parse(fs.readFileSync(OUT, 'utf8'));
    changed = JSON.stringify([prev.date, prev.source, prev.shows, prev.operations]) !== JSON.stringify([next.date, next.source, next.shows, next.operations]);
  } catch (e) { /* 第一次執行：沒有舊檔 */ }
  if (changed) { fs.writeFileSync(OUT, JSON.stringify(next, null, 2) + '\n'); console.log(`已更新 ${OUT}（來源：${source}，表演 ${next.shows.length} 個，運行時間 ${next.operations.length} 個）`); }
  else console.log('內容沒有變，不改檔案');
}

if (import.meta.url === `file://${process.argv[1]}`) main();
