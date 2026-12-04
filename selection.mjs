const selectionVersion = '2026-12-04.1';
const tokyoDate = (now = Date.now()) => new Date(now + 9 * 3600_000).toISOString().slice(0, 10);
const dateField = {type:'string',format:'date'};
const searchCardSchema = {
  type:'object',additionalProperties:false, required:['title','url','publishedAt','source','stream'],
  properties:{
    title:{type:'string',maxLength:300},url:{type:'string',format:'uri'},
    publishedAt:{type:'string',format:'date-time'},source:{type:'string',maxLength:100},
    stream:{type:'string',enum:['interest','discovery','primary','broad']}
  }
};
const reviewArm = {type:'array',maxItems:6,uniqueItems:true,items:{type:'string'}};
const selectionTools = [
  {name:'prepare_selection',description:'当日分の検索候補と日英の配信を統合し、比較用の関心検索候補を含む最大24件を保存します。再送時は保存済みの同じ候補を返します。',
    inputSchema:{type:'object',required:['date','search'],additionalProperties:false,
      properties:{date:dateField,search:{type:'array',maxItems:8,items:searchCardSchema}}}},
  {name:'review_selection',description:'精読した候補と根拠を保存し、おすすめ順に掲載すべき一次資料と点数を返します。',
    inputSchema:{type:'object',required:['date','reviews'],additionalProperties:false,
      properties:{date:dateField,reviews:{type:'array',maxItems:12,items:reviewInputSchema},baselineRead:reviewArm,proposedRead:reviewArm}}},
  {name:'get_selection_record',description:'非公開の選考記録を取得します。採点、比較候補、落選標本、掲載記事への最新評価を照合できます。',
    annotations:{readOnlyHint:true},inputSchema:{type:'object',required:['date'],additionalProperties:false,properties:{date:dateField}}}
];
function searchCards(input, cutoff) {
  check(Array.isArray(input) && input.length <= 8, '追加の検索候補は8件までです');
  return input.map(card => {
    check(record(card) && nonempty(card.title,300) && nonempty(card.source,100) && nonempty(card.url,2048) &&
      !!canonicalHeadlineUrl(card.url) && ['interest','discovery','primary','broad'].includes(card.stream), '検索候補の形式が無効です');
    const at = Date.parse(card.publishedAt);
    check(Number.isFinite(at) && at <= cutoff && at >= cutoff - 4 * 86400_000, '追加候補は直近96時間に公開されたものを指定してください');
    return {title:card.title,url:canonicalHeadlineUrl(card.url),source:card.source,stream:card.stream,publishedAt:new Date(at).toISOString()};
  });
}
function compactCard(item) {
  return {id:item.id,title:item.title,url:item.url,publishedAt:item.publishedAt,source:item.source,routes:item.streams};
}
async function prepareSelection(db, args, profile) {
  const previous = await db.prepare('SELECT candidates FROM selection_runs WHERE date=?').bind(args.date).first('candidates');
  if (previous) {
    const prior = JSON.parse(previous);
    const reviewed = await db.prepare('SELECT review FROM selection_runs WHERE date=?').bind(args.date).first('review');
    if (reviewed || prior.sources.some(s => s.status === 'ok') || args.date !== tokyoDate()) return selectionResponse(prior);
  }
  check(args.date === tokyoDate(), '当日の選考だけを開始できます');
  const started = Date.now();
  const search = searchCards(args.search,started);
  const [{sources,candidates},{issues,votes}] = await Promise.all([collectFeedHeadlines(args.date),loadState(db)]);
  check(sources.some(s => s.status === 'ok') && (candidates.length || search.length),'配信を取得できません。取得元を確認して再試行してください',503);
  const {pool,shortlist} = shortlistHeadlines([...search,...candidates],issues.filter(issue => issue.date < args.date),votes,args.date,profile);
  const byId = new Map(pool.map(item => [item.id,item]));
  const byUrl = new Map(pool.flatMap(item => item.urls.map(url => [url,item])));
  const matched = search.map(card => byUrl.get(card.url));
  const baseline = [...new Set(matched.filter((item,i) => item && search[i].stream === 'interest').map(item => item.id))].slice(0,6);
  const previousDays = await db.prepare('SELECT count(*) AS n FROM selection_runs WHERE date < ? AND review IS NOT NULL').bind(args.date).first('n');
  const trial = previousDays < 14;
  const additional = matched.filter((item,i) => item && search[i].stream !== 'interest').map(item => item.id);
  const proposed = [...new Set([...additional,...shortlist])];
  const combined = [...new Set([...(trial ? baseline : []), ...proposed])].slice(0,24);
  const chosen = new Set(combined);
  const sample = pool.filter(item => !chosen.has(item.id))
    .sort((a,b) => headlineHash(args.date+a.id).localeCompare(headlineHash(args.date+b.id))).slice(0,3).map(compactCard);
  const snapshot = {version:selectionVersion,trial,preparedAt:new Date(started).toISOString(),rawCount:candidates.length+search.length,
    distinctCount:pool.length,sources,baseline,proposed:proposed.filter(id => chosen.has(id)),cards:combined.map(id => compactCard(byId.get(id))),sample};
  if (previous) {
    await db.prepare('UPDATE selection_runs SET candidates=?,prepared_at=? WHERE date=? AND candidates=? AND review IS NULL')
      .bind(JSON.stringify(snapshot),snapshot.preparedAt,args.date,previous).run();
  } else await db.prepare('INSERT INTO selection_runs(date,prepared_at,candidates) VALUES(?,?,?) ON CONFLICT(date) DO NOTHING')
    .bind(args.date,snapshot.preparedAt,JSON.stringify(snapshot)).run();
  const saved = await db.prepare('SELECT candidates FROM selection_runs WHERE date=?').bind(args.date).first('candidates');
  return selectionResponse(JSON.parse(saved));
}
function selectionResponse(snapshot) {
  return {version:snapshot.version,trial:snapshot.trial,rawCount:snapshot.rawCount,distinctCount:snapshot.distinctCount,
    failedSources:snapshot.sources.filter(entry => entry.status === 'error').map(entry => entry.source),
    baseline:snapshot.baseline,proposed:snapshot.proposed,cards:snapshot.cards,rubric:reviewRubric};
}
async function reviewSelection(db,args) {
  const row = await db.prepare('SELECT candidates FROM selection_runs WHERE date=?').bind(args.date).first('candidates');
  check(row,'先にprepare_selectionを実行してください');
  check(Array.isArray(args.reviews) && args.reviews.length <= 12,'精読は最大12件です');
  const snapshot = JSON.parse(row);
  const ranked = rankReviewed(snapshot.cards,args.reviews);
  let selected = ranked, baselineSelected = [];
  if (snapshot.trial) {
    const reviewed = new Set(args.reviews.map(review => review.id));
    for (const [arm,allowed] of [[args.baselineRead,snapshot.baseline],[args.proposedRead,snapshot.proposed]]) {
      check(Array.isArray(arm) && arm.length <= 6 && arm.length === new Set(arm).size &&
        arm.every(id => allowed.includes(id) && reviewed.has(id)), '比較期間は各方式で精読した候補IDを最大6件ずつ指定してください');
    }
    check(reviewed.size === new Set([...args.baselineRead,...args.proposedRead]).size,'精読結果と比較方式が一致しません');
    selected = rankReviewed(snapshot.cards,args.reviews.filter(review => args.proposedRead.includes(review.id)));
    baselineSelected = rankReviewed(snapshot.cards,args.reviews.filter(review => args.baselineRead.includes(review.id))).map(entry => entry.id);
  }
  const review = JSON.stringify({reviews:args.reviews,selected,baselineSelected,
    baselineRead:args.baselineRead ?? [],proposedRead:args.proposedRead ?? args.reviews.map(review => review.id)});
  await db.prepare('UPDATE selection_runs SET review=?,reviewed_at=? WHERE date=? AND review IS NULL')
    .bind(review,new Date().toISOString(),args.date).run();
  const saved = await db.prepare('SELECT review FROM selection_runs WHERE date=?').bind(args.date).first('review');
  check(saved === review,'確定済みの採点があります。get_selection_recordで確認してください',409);
  return {selected};
}
async function selectionRecord(db,date) {
  const raw = await db.prepare('SELECT candidates FROM selection_runs WHERE date=?').bind(date).first('candidates');
  if (!raw) return {date,prepared:false};
  const snapshot = JSON.parse(raw);
  const result = await db.prepare('SELECT review FROM selection_runs WHERE date=?').bind(date).first('review');
  const review = JSON.parse(result);
  const {issues,votes} = await loadState(db);
  const published = issues.find(issue => issue.date === date)?.articles.map(article => ({
    id:article.id,url:article.source.url,vote:votes[article.id] ?? null
  })) ?? [];
  return {date,prepared:true,...snapshot,review,published};
}
async function checkSelectedEdition(db,issue) {
  const review = await db.prepare('SELECT review FROM selection_runs WHERE date=?').bind(issue.date).first('review');
  check(review,'当日号は /editorial.txt に従い prepare_selection と review_selection を先に実行してください',409);
  const selected = JSON.parse(review).selected;
  check(selected.length && selected.length === issue.articles.length &&
    selected.every((entry,i) => reviewSourceKey(entry.primaryUrl) === reviewSourceKey(issue.articles[i].source.url)),
    '一次資料と掲載順を確定済みの選考結果に合わせてください。候補がない日は前号を維持します',409);
}

function issueFinalists(review,articles) {
  const occupied = new Set(articles.map(a => reviewSourceKey(a.source.url)));
  if (!review || review.selected.length !== articles.length ||
    !review.selected.every(r => occupied.has(reviewSourceKey(r.primaryUrl)))) return null;
  const events = new Set(review.selected.map(r => normalizeReviewLabel(r.event)));
  const finalists = [];
  const candidates = review.reviews.filter(r => r.verified).map(r => ({
    title:r.event,url:r.primaryUrl,score:reviewPoints(r)/100
  })).sort((a,b) => b.score-a.score);
  for (const candidate of candidates) {
    const event = normalizeReviewLabel(candidate.title);
    const url = reviewSourceKey(candidate.url);
    if (events.has(event) || occupied.has(url)) continue;
    events.add(event);
    occupied.add(url);
    finalists.push(candidate);
  }
  return finalists;
}
async function readerState(db) {
  const state = await loadState(db);
  const runs = await db.prepare('SELECT date, review FROM selection_runs WHERE review IS NOT NULL').all();
  const records = new Map(runs.results.map(row => [row.date,JSON.parse(row.review)]));
  return {votes:state.votes,issues:state.issues.map(issue => ({
    ...issue,finalists:issueFinalists(records.get(issue.date),issue.articles)
  }))};
}
