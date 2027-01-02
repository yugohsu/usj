// 每天讀一次日本的爆米花桶整理頁，輸出 popcorn.json（名稱、價格、販售地點、口味、期間）
// 只取「販售中」的款式；不抓圖片。資料不合理（太少、價格奇怪）就不更新，保留上一份。
import fs from 'node:fs';

const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
const OUT = opt('out', 'popcorn.json');
const URL_ = opt('url', 'https://castel.jp/p/2784');
const TODAY = opt('date', new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10));

const decode = (s) => s.replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&amp;/g, '&');
const text = (h) => decode(h.replace(/<script[\s\S]*?<\/script>/gi, '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '')).split('\n').map((x) => x.replace(/[\u00a0\u3000\s]+/g, ' ').trim()).filter(Boolean);
const MARK = /^[★☆◎●○◆◇■□▲△※①-⑳]/;
const iso = (y, m, d) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

export function parse(html) {
  const title = text((html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i) || [, ''])[1]).join(' ');
  const pd = text(html).join('\n').match(/(20\d\d)年(\d{1,2})月(\d{1,2})日時点/);
  const buckets = [];
  for (const sec of html.split(/<h2[^>]*>/i).slice(1)) {
    const head = text(sec.split(/<\/h2>/i)[0]).join(' ');
    if (/販売終了/.test(head)) break;
    if (!/^[①-⑳]/.test(head) || /休止/.test(head)) continue;
    const table = (sec.match(/<table[\s\S]*?<\/table>/i) || [''])[0];
    const row = {};
    for (const m of table.matchAll(/<th[^>]*>([\s\S]*?)<\/th>\s*<td[^>]*>([\s\S]*?)<\/td>/gi)) row[text(m[1]).join('')] = text(m[2]);
    const get = (re) => { const k = Object.keys(row).find((x) => re.test(x)); return k ? row[k] : []; };
    const price = Number((get(/値段|価格/).join(' ').match(/([\d,]+)\s*円/) || [, '0'])[1].replace(/,/g, ''));
    // 口味：有記號（★☆◎）就對到同記號的地點，沒有記號就是全部地點共用
    const byMark = {}; let common = [];
    get(/味|フレーバー/).forEach((l) => {
      const mk = MARK.test(l) ? l[0] : '';
      const fl = l.replace(MARK, '').replace(/※.*$/, '').split(/[、,／/]/).map((x) => x.trim()).filter(Boolean);
      if (mk && mk !== '※') byMark[mk] = (byMark[mk] || []).concat(fl); else if (mk !== '※') common = common.concat(fl);
    });
    const places = get(/場所/).filter((l) => l[0] !== '※').map((l) => {
      const mk = MARK.test(l) ? l[0] : '';
      return { place: l.replace(MARK, '').replace(/※.*$/, '').replace(/[（(][^（()）]*エリア[^（()）]*[)）]/g, '').trim(), flavors: byMark[mk] || common };
    }).filter((p) => p.place);
    const per = get(/期間/).join(' '), ds = [...per.matchAll(/(?:(20\d\d)年)?\s*(\d{1,2})月(\d{1,2})日/g)];
    let from = '', to = '';
    if (ds[0] && ds[0][1]) from = iso(ds[0][1], ds[0][2], ds[0][3]);
    if (ds[1] && from) { to = iso(ds[1][1] || from.slice(0, 4), ds[1][2], ds[1][3]); if (to < from) to = iso(Number(from.slice(0, 4)) + 1, ds[1][2], ds[1][3]); }
    buckets.push({ name: head.replace(/^[①-⑳]\s*/, ''), price, places, from, to });
  }
  return { title, page_date: pd ? iso(pd[1], pd[2], pd[3]) : '', buckets };
}

export function problem(r) {
  if (r.buckets.length < 4) return `只讀到 ${r.buckets.length} 款（頁面格式可能改了）`;
  const bad = r.buckets.filter((b) => !(b.price >= 1000 && b.price <= 20000) || !b.places.length);
  return bad.length > r.buckets.length / 3 ? '太多款沒有價格或地點：' + bad.map((b) => b.name).join('、') : '';
}

async function main() {
  const html = URL_.startsWith('http') ? await (async () => {
    const res = await fetch(URL_, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; USJ-Itinerary/1.0)', 'Accept-Language': 'ja' }, signal: AbortSignal.timeout(30000) });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return res.text();
  })() : fs.readFileSync(URL_, 'utf8');
  const r = parse(html), why = problem(r);
  if (why) throw new Error(why);
  r.buckets = r.buckets.filter((b) => b.price >= 1000 && b.price <= 20000 && b.places.length);
  fs.writeFileSync(OUT, JSON.stringify({ checked: TODAY, source: URL_, ...r }, null, 2) + '\n');
  console.log(`已更新 ${OUT}：${r.buckets.length} 款，頁面日期 ${r.page_date}\n` + r.buckets.map((b) => ` - ${b.name} ${b.price}円 ${b.places.map((p) => p.place + '[' + p.flavors.join('/') + ']').join('、')} ${b.from}~${b.to}`).join('\n'));
}
if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.error('爆米花桶這次沒更新：' + (e.message || e)); process.exit(1); });
