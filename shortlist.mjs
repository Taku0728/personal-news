function normalizeHeadline(text) {
  return text.normalize('NFKC').toLowerCase().replace(/[‐‑‒–—-]/g, ' ').replace(/\s+/g, ' ').trim();
}

function headlinePattern(aliases) {
  if (!aliases.length) return null;
  const alternatives = aliases.map(alias => {
    const term = normalizeHeadline(alias);
    const pattern = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const left = /^[a-z0-9]/.test(term) ? '(?<![a-z0-9])' : '';
    const right = /[a-z0-9]$/.test(term) ? '(?![a-z0-9])' : '';
    return left + pattern + right;
  });
  return new RegExp(alternatives.join('|'), 'u');
}

function readerProfile(env) {
  if (env.NEWS_PROFILE === undefined) return {brief:'幅広い分野から、出会えてよかったと思える話を選ぶ。',topics:[]};
  const profile = JSON.parse(env.NEWS_PROFILE);
  if (!record(profile) || !nonempty(profile.brief,2000) || !Array.isArray(profile.topics) || profile.topics.length > 100) {
    throw new Error('NEWS_PROFILE の brief と topics を確認してください');
  }
  for (const topic of profile.topics) {
    if (!record(topic) || !nonempty(topic.name,80) || !['strong','related','broad'].every(key =>
      Array.isArray(topic[key]) && topic[key].length <= 100 && topic[key].every(word => nonempty(word,100)))) {
      throw new Error('各テーマに name と strong・related・broad の語の配列を指定してください');
    }
  }
  return profile;
}

function headlineInterest(title,topics) {
  const normalized = normalizeHeadline(title);
  let topic = 'その他', tier = 0;
  for (const entry of topics) {
    const index = entry.levels.findIndex(pattern => pattern?.test(normalized));
    if (index >= 0 && 3 - index > tier) {
      tier = 3 - index;
      topic = entry.name;
    }
  }
  return {topic, tier};
}

function canonicalHeadlineUrl(raw) {
  if (!URL.canParse(raw)) return '';
  const url = new URL(raw);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return '';
  url.hash = '';
  for (const name of [...url.searchParams.keys()]) {
    if (/^(utm_|mc_(cid|eid)$|fbclid$|gclid$)/i.test(name)) url.searchParams.delete(name);
  }
  url.searchParams.sort();
  return url.href;
}

const headlineStopWords = new Set('a an and as at by for from how in is it of on or that the to with'.split(' '));

function headlineSignature(title) {
  const normalized = normalizeHeadline(title);
  const terms = new Set();
  const words = normalized.match(/[a-z0-9]+|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]+/gu) ?? [];
  for (const word of words) {
    if (headlineStopWords.has(word)) continue;
    if (/^[a-z0-9]/.test(word) || word.length <= 3) terms.add(word);
    else for (let index = 0; index + 3 <= word.length; index++) terms.add(word.slice(index, index + 3));
  }
  return {text:normalized, terms, numbers:(normalized.match(/\d+(?:[.,]\d+)*/g) ?? []).join('|')};
}

// 転載に近い見出しだけを束ねる。異なる数値の続報は別候補にする。
class HeadlineIndex {
  constructor() {
    this.exact = new Map();
    this.terms = new Map();
    this.signatures = new Map();
  }

  find(signature) {
    if (this.exact.has(signature.text)) return this.exact.get(signature.text);
    if (signature.terms.size < 5) return undefined;
    const counts = new Map();
    for (const term of signature.terms) {
      for (const id of this.terms.get(term) ?? []) counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    let best, bestRatio = 0;
    for (const [id, shared] of counts) {
      const prior = this.signatures.get(id);
      if (prior.numbers !== signature.numbers || prior.terms.size < 5) continue;
      const ratio = shared / (signature.terms.size + prior.terms.size - shared);
      if (ratio >= .78 && ratio > bestRatio) {
        best = id;
        bestRatio = ratio;
      }
    }
    return best;
  }

  add(id, signature) {
    this.exact.set(signature.text, id);
    this.signatures.set(id, signature);
    for (const term of signature.terms) {
      if (!this.terms.has(term)) this.terms.set(term, []);
      this.terms.get(term).push(id);
    }
  }
}

function headlineHash(value, start = 2166136261) {
  let hash = start;
  for (let i = 0; i < value.length; i++) hash = Math.imul(hash ^ value.charCodeAt(i), 16777619);
  return (hash >>> 0).toString(36);
}

function headlineFeedback(issues, votes, day, topics) {
  const byTopic = new Map();
  for (const issue of issues) {
    const daysAgo = (Date.parse(day) - Date.parse(issue.date)) / 86400000;
    if (daysAgo < 0 || daysAgo >= 90) continue;
    for (const article of issue.articles) {
      const vote = votes[article.id];
      if (vote !== 'good' && vote !== 'bad') continue;
      const {topic} = headlineInterest(article.title,topics);
      if (topic === 'その他') continue;
      if (!byTopic.has(topic)) byTopic.set(topic,{good:0,bad:0,days:new Set()});
      const entry = byTopic.get(topic);
      entry[vote]++;
      entry.days.add(issue.date);
    }
  }
  const boosts = new Map();
  for (const [topic, entry] of byTopic) {
    if (entry.days.size < 3) continue;
    const share = (entry.good + 5) / (entry.good + entry.bad + 10);
    boosts.set(topic, Math.max(-.5, Math.min(.5, 2 * (share - .5))));
  }
  return boosts;
}

function shortlistHeadlines(candidates, issues, votes, date, profile) {
  const topics = profile.topics.map(t => ({name:t.name,levels:[t.strong,t.related,t.broad].map(headlinePattern)}));
  const previous = new HeadlineIndex(), previousUrls = new Set();
  const recentTopics = new Map();
  const day = Date.parse(date);
  if (!Number.isFinite(day)) throw new Error('選考日が不正です');
  for (const issue of issues) {
    const daysAgo = (day - Date.parse(issue.date)) / 86400000;
    if (daysAgo < 0 || daysAgo >= 90) continue;
    for (const article of issue.articles) {
      previousUrls.add(canonicalHeadlineUrl(article.source.url));
      previous.add(article.id, headlineSignature(article.title));
      if (daysAgo <= 7) {
        const {topic} = headlineInterest(article.title,topics);
        recentTopics.set(topic, (recentTopics.get(topic) ?? 0) + 1);
      }
    }
  }
  const feedback = headlineFeedback(issues, votes, date,topics);
  const streamOrder = {primary:0,interest:1,discovery:2,broad:3,social:4};
  const urls = new Map(), clusters = [], index = new HeadlineIndex();
  const ordered = candidates.slice().sort((a,b) => (streamOrder[a.stream] - streamOrder[b.stream]) ||
    b.publishedAt.localeCompare(a.publishedAt) || a.url.localeCompare(b.url) || a.title.localeCompare(b.title));
  for (const item of ordered) {
    const url = canonicalHeadlineUrl(item.url);
    if (!url || !item.title.trim() || previousUrls.has(url)) continue;
    const timestamp = Date.parse(item.publishedAt);
    if (!Number.isFinite(timestamp) || timestamp >= Date.parse(date + 'T00:00:00+09:00') + 86400000) continue;
    const signature = headlineSignature(item.title);
    if (previous.find(signature) !== undefined) continue;
    const match = urls.get(url) ?? index.find(signature);
    let cluster = clusters[match];
    if (!cluster) {
      cluster = {item:{...item,url}, publishers:new Set(), routes:new Set(), urls:new Set()};
      clusters.push(cluster);
      index.add(clusters.length - 1, signature);
    }
    urls.set(url,match ?? clusters.length - 1);
    cluster.urls.add(url);
    cluster.routes.add(item.stream);
    if (item.stream !== 'social') cluster.publishers.add(item.source.replace(/^NHK .+$/, 'NHK'));
  }

  const midnight = Date.parse(date + 'T00:00:00+09:00');
  const pool = clusters.map(({item,publishers,routes,urls}) => {
    const {topic,tier} = headlineInterest(item.title,topics);
    const ageDays = Math.max(0, (Math.min(Date.now(), midnight + 86400_000) - Date.parse(item.publishedAt)) / 86400000);
    const freshness = 1.6 / (1 + ageDays / 2);
    const coverage = .35 * Math.max(0,Math.min(3,publishers.size - 1));
    const prior = feedback.get(topic) ?? 0;
    const score = tier + freshness + coverage + prior + (routes.has('primary') ? .35 : 0);
    return {
      ...item, id:'c'+headlineHash(item.url)+'-'+headlineHash(item.url,1315423911), topic, tier,
      streams:[...routes].sort(), urls:[...urls], reports:publishers.size, prior:+prior.toFixed(2), score:+score.toFixed(3)
    };
  });
  const used = new Set(), sourceUsage = new Map(), topicUsage = new Map();
  const shortlist = [];
  // 12枠ごとに広域3枠・関心が弱い探索2枠。候補不足時は全体から補う。
  const lanes = ['rank','broad','rank','discovery','rank','broad','rank','rank','discovery','broad','rank','rank'];
  function pick(lane) {
    let winner, best = -Infinity, bestTie = '';
    for (const item of pool) {
      if (used.has(item.id)) continue;
      if (lane === 'broad' && !item.streams.includes('broad')) continue;
      if (lane === 'discovery' && item.tier > 1) continue;
      const topicPenalty = item.topic === 'その他' ? 0 : (topicUsage.get(item.topic) ?? 0) * .9;
      const repetition = lane === 'discovery' && item.topic !== 'その他'
        ? .18 * Math.min(5,recentTopics.get(item.topic) ?? 0) : 0;
      const interest = lane === 'rank' ? 0 : -item.tier;
      const score = item.score + interest - 1.45 * (sourceUsage.get(item.source) ?? 0) - topicPenalty - repetition;
      const tie = headlineHash(date + item.id);
      if (score > best || (score === best && tie > bestTie)) {
        best = score; bestTie = tie; winner = item;
      }
    }
    return winner;
  }
  for (let slot = 0; slot < Math.min(24,pool.length); slot++) {
    const lane = lanes[slot % lanes.length];
    const item = pick(lane) ?? pick('rank');
    used.add(item.id);
    shortlist.push(item.id);
    sourceUsage.set(item.source,(sourceUsage.get(item.source) ?? 0) + 1);
    topicUsage.set(item.topic,(topicUsage.get(item.topic) ?? 0) + 1);
  }
  return {pool, shortlist};
}
