// 見出しの配信元を固定し、個人の語彙や評価は外部に送らない。
const headlineFeeds = [
  ['note 今日の注目記事', 'social', 'https://note.com/notemagazine/m/mf2e92ffd6658/rss'],
  ['はてなブックマーク', 'social', 'https://b.hatena.ne.jp/hotentry.rss'],
  ['Hacker News', 'social', 'https://news.ycombinator.com/rss'],
  ['NHK 主要', 'broad', 'https://news.web.nhk/n-data/conf/na/rss/cat0.xml'],
  ['NHK 経済', 'broad', 'https://news.web.nhk/n-data/conf/na/rss/cat5.xml'],
  ['BBC World', 'broad', 'https://feeds.bbci.co.uk/news/world/rss.xml'],
  ['Deutsche Welle', 'broad', 'https://rss.dw.com/rdf/rss-en-all'],
  ['Al Jazeera', 'broad', 'https://www.aljazeera.com/xml/rss/all.xml'],
  ['国連ニュース', 'primary', 'https://news.un.org/feed/subscribe/en/news/all/rss.xml'],
  ['日本銀行', 'primary', 'https://www.boj.or.jp/rss/whatsnew.xml'],
  ['総務省統計局', 'primary', 'https://www.stat.go.jp/whatsnew/news.rdf'],
  ['JETRO', 'primary', 'https://www.jetro.go.jp/rss/biznews.xml'],
  ['米連邦準備制度', 'primary', 'https://www.federalreserve.gov/feeds/press_all.xml'],
  ['科学技術振興機構', 'discovery', 'https://www.jst.go.jp/rss/press.xml'],
  ['Nature', 'discovery', 'https://www.nature.com/nature.rss'],
  ['Science News', 'discovery', 'https://www.sciencenews.org/feed'],
  ['MIT News', 'discovery', 'https://news.mit.edu/rss/feed'],
  ['Smithsonian Magazine', 'discovery', 'https://www.smithsonianmag.com/rss/latest_articles/'],
  ['The Guardian Culture', 'discovery', 'https://www.theguardian.com/culture/rss'],
];
const feedByteLimit = 2 * 1024 * 1024;
const feedEntities = {amp:'&', lt:'<', gt:'>', quot:'"', apos:"'", nbsp:' ', ndash:'–', mdash:'—', rsquo:'’', lsquo:'‘', rdquo:'”', ldquo:'“'};

function decodeFeedText(text) {
  return text.replace(/&(#x[\da-f]+|#\d+|[\w]+);/gi, (original, entity) => {
    if (entity[0] !== '#') return feedEntities[entity] ?? original;
    const hex = entity[1].toLowerCase() === 'x';
    const code = parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
      ? String.fromCodePoint(code) : '\uFFFD';
  });
}

function feedAttribute(tag, attribute) {
  const pattern = new RegExp('\\s' + attribute + '\\s*=\\s*(["\'])(.*?)\\1', 'is');
  return decodeFeedText(pattern.exec(tag)?.[2] || '');
}

function feedUrl(raw, base) {
  if (!raw) return null;
  try {
    const url = new URL(raw, base);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return null;
    url.hash = '';
    return url.href;
  } catch { return null; }
}

// RSS 2.0、RDF、Atomの項目直下のメタデータだけを読む。DTDは展開しない。
function parseHeadlineFeed(xml, base) {
  const rows = [];
  const stack = [];
  let item = null, entryDepth = 0, field = '', recognized = false;
  const parts = /<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<((?:"[^"]*"|'[^']*'|[^'">])*)>|([^<]+)/g;
  for (const match of xml.matchAll(parts)) {
    const tag = match[2];
    if (tag === undefined) {
      if (field && (match[1] !== undefined || match[3] !== undefined)) {
        const text = match[1] ?? decodeFeedText(match[3]);
        item[field] += text.slice(0, Math.max(0, 2400 - item[field].length));
      }
      continue;
    }
    if (tag.startsWith('!')) continue;
    const ending = tag.startsWith('/');
    const name = /^\/?([^\s/>]+)/.exec(tag)?.[1]?.toLowerCase();
    if (!name) continue;
    if (ending) {
      if (stack.pop() !== name) throw new Error('不正なXML');
      if (item && stack.length === entryDepth) field = '';
      if (item && stack.length < entryDepth) {
        rows.push(item);
        item = null;
      }
      continue;
    }
    if (!stack.length) recognized = ['rdf:rdf','rss','feed','atom:feed'].includes(name);
    const short = name.split(':').pop();
    const selfClosing = tag.endsWith('/');
    if (recognized && !item && ['item','entry'].includes(short) && !selfClosing) {
      item = {title:'',link:'',pubdate:'',date:'',published:'',updated:'',alternate:''};
      entryDepth = stack.length + 1;
    } else if (item && stack.length === entryDepth) {
      if (short === 'link' && (!feedAttribute(tag,'rel') || feedAttribute(tag,'rel') === 'alternate')) {
        const href = feedAttribute(tag,'href');
        if (href) item.alternate = href;
      }
      if (!selfClosing && ['title','link','pubdate','date','published','updated'].includes(short)) field = short;
    }
    if (!selfClosing) stack.push(name);
  }
  if (!recognized || stack.length) throw new Error('RSS・Atom形式を確認できません');
  return rows.map(row => {
    const rawDate = (row.pubdate || row.published || row.date || row.updated).trim();
    const normalized = rawDate.replace(/\s+([TZ])/g,'$1').replace(/T\s+/g,'T');
    return {
      title: decodeFeedText(row.title).replace(/<\/?(?:a|b|br|code|em|i|span|strong|sub|sup)\b[^>]*>/gi,' ').replace(/\s+/g,' ').trim().slice(0,300),
      url: feedUrl(row.link.trim() || row.alternate, base),
      timestamp: Date.parse(normalized),
    };
  });
}

async function readHeadlineXml(url, fetcher) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6500);
  try {
    const result = await fetcher(url, {
      headers:{Accept:'application/rss+xml, application/atom+xml, application/rdf+xml, application/xml, text/xml, */*;q=0.1'},
      signal:controller.signal, redirect:'manual',
    });
    if (!result.ok || !result.body) throw new Error('HTTP ' + result.status);
    if (Number(result.headers.get('Content-Length')) > feedByteLimit) throw new Error('配信サイズ超過');
    const reader = result.body.getReader();
    let received = 0;
    const chunks = [];
    try {
      for (;;) {
        const {done,value} = await reader.read();
        if (done) break;
        received += value.byteLength;
        if (received > feedByteLimit) {
          await reader.cancel();
          throw new Error('配信サイズ超過');
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    const bytes = new Uint8Array(received);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk,offset);
      offset += chunk.byteLength;
    }
    const prefix = new TextDecoder().decode(bytes.subarray(0,180));
    const encoding = /<\?xml[^>]*encoding=["']([^"']+)/i.exec(prefix)?.[1] || 'utf-8';
    return new TextDecoder(encoding).decode(bytes);
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

async function collectFeedHeadlines(date, fetcher = fetch) {
  const cutoff = Math.min(Date.now(), Date.parse(date + 'T23:59:59.999+09:00'));
  if (!Number.isFinite(cutoff)) throw new Error('候補収集の日付が不正です');
  const oldest = cutoff - 4 * 86400_000;
  const batches = new Array(headlineFeeds.length);
  let next = 0;
  async function collectNext() {
    while (next < headlineFeeds.length) {
      const index = next++;
      const [source,stream,url] = headlineFeeds[index];
      try {
        const rows = parseHeadlineFeed(await readHeadlineXml(url,fetcher),url);
        const valid = rows.filter(row => row.title && row.url && Number.isFinite(row.timestamp));
        if (rows.length && !valid.length) throw new Error('見出し・リンク・公開日を確認できません');
        const candidates = valid.filter(row => row.timestamp >= oldest && row.timestamp <= cutoff)
          .map(row => ({title:row.title,url:row.url,source,stream,publishedAt:new Date(row.timestamp).toISOString()}));
        batches[index] = {source:{source,stream,status:'ok',received:rows.length,eligible:candidates.length},candidates};
      } catch (error) {
        batches[index] = {source:{source,stream,status:'error',reason:String(error.message).slice(0,100)},candidates:[]};
      }
    }
  }
  await Promise.all(Array.from({length:4}, collectNext));
  const sources = batches.map(batch => batch.source);
  const candidates = batches.flatMap(batch => batch.candidates);
  return {candidates,sources};
}
