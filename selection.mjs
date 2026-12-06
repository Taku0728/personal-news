const selectionVersion = '2026-12-06.1';
const finalistLimit = 30;
const finalistRule = 'おすすめ以外の最終候補は通常10〜30件。個人の情報価値・純粋な興味・世界への影響のどれかに具体的な理由がある出来事だけを残す。少ない日には件数を埋めない。';
const tokyoDate = (now = Date.now()) => new Date(now + 9 * 3600_000).toISOString().slice(0, 10);
const dateField = {type:'string',format:'date'};
const searchCardSchema = {
  type:'object',additionalProperties:false, required:['title','url','publishedAt','source','stream'],
  properties:{
    title:{type:'string',maxLength:300},url:{type:'string',format:'uri'},
    publishedAt:{type:'string',format:'date-time'},source:{type:'string',maxLength:100},
    stream:{type:'string',enum:['interest','discovery','primary','broad','social']}
  }
};
const reviewArm = {type:'array',maxItems:6,uniqueItems:true,items:{type:'string'}};
const recallAxes = ['value','interest','impact'];
const axisCheckSchema = {
  type:'object',additionalProperties:false,required:['id','reason'],
  properties:{id:{type:['string','null']},reason:{type:'string',minLength:1,maxLength:240}}
};
const recallSchema = {
  type:'object',required:recallAxes,additionalProperties:false,
  properties:Object.fromEntries(recallAxes.map(axis=>[axis,axisCheckSchema]))
};
const selectionTools = [
  {name:'prepare_selection',description:'当日分の検索候補と日英の配信を統合し、比較用の関心検索候補を含む最大24件を保存します。再送時は保存済みの同じ候補を返します。',
    inputSchema:{type:'object',required:['date','search'],additionalProperties:false,
      properties:{date:dateField,search:{type:'array',maxItems:8,items:searchCardSchema}}}},
  {name:'review_selection',description:'精読した候補と根拠を保存し、おすすめ順に掲載すべき一次資料と点数を返します。',
    inputSchema:{type:'object',required:['date','reviews'],additionalProperties:false,
      properties:{date:dateField,reviews:{type:'array',maxItems:12,items:reviewInputSchema},baselineRead:reviewArm,proposedRead:reviewArm,recallCheck:recallSchema,
        finalistPicks:{type:'array',maxItems:finalistLimit,description:'精読していない候補から残す出来事をおすすめ順に指定。'+finalistRule,
          items:{type:'object',additionalProperties:false,required:['id','event','reason'],properties:{
            id:{type:'string'},event:{type:'string',minLength:1,maxLength:120},reason:{type:'string',minLength:1,maxLength:140}}}},
        external:{type:'array',maxItems:3,items:searchCardSchema,description:'初回の候補にない独立検索結果。入力順のIDはexternal-1、external-2、external-3。'}}}},
  {name:'get_selection_record',description:'非公開の選考記録を取得します。採点、比較候補、落選標本、掲載記事への最新評価を照合できます。',
    annotations:{readOnlyHint:true},inputSchema:{type:'object',required:['date'],additionalProperties:false,properties:{date:dateField,lookupUrl:{type:'string',format:'uri',description:'このURLを当初取得したか照合する'}}}}
];
function searchCards(input, cutoff, oldest = cutoff - 4 * 86400_000) {
  check(Array.isArray(input) && input.length <= 8, '追加の検索候補は8件までです');
  return input.map(card => {
    check(record(card) && nonempty(card.title,300) && nonempty(card.source,100) && nonempty(card.url,2048) &&
      !!canonicalHeadlineUrl(card.url) && ['interest','discovery','primary','broad','social'].includes(card.stream), '検索候補の形式が無効です');
    const at = Date.parse(card.publishedAt);
    check(Number.isFinite(at) && at <= cutoff && at >= oldest, '追加候補は直近96時間に公開されたものを指定してください');
    return {title:card.title,url:canonicalHeadlineUrl(card.url),source:card.source,stream:card.stream,publishedAt:new Date(at).toISOString()};
  });
}
function urlFingerprint(url) {
  return headlineHash(url) + '-' + headlineHash(url,1315423911);
}
function compactCard(item) {
  return {id:item.id,title:item.title,url:item.url,publishedAt:item.publishedAt,source:item.source,routes:item.streams};
}
// 通常順位を通らなかった見出しを、関心語の加点を使わず媒体を分散して拾う。
function recallAlternatives(pool, chosen) {
  const remaining = pool.filter(item=>!chosen.has(item.id)).sort((a,b)=>
    b.reports-a.reports || b.publishedAt.localeCompare(a.publishedAt) || a.id.localeCompare(b.id));
  const outlets = new Map();
  for (const item of remaining) {
    if (!outlets.has(item.source)) outlets.set(item.source,[]);
    outlets.get(item.source).push(item);
  }
  const alternatives = [];
  for (let round=0;alternatives.length<18;round++) {
    const before = alternatives.length;
    for (const items of outlets.values()) {
      if (items[round]) alternatives.push(compactCard(items[round]));
      if (alternatives.length===18) break;
    }
    if (alternatives.length===before) break;
  }
  return alternatives;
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
  const snapshot = {version:selectionVersion,curateFinalists:true,trial,preparedAt:new Date(started).toISOString(),rawCount:candidates.length+search.length,
    retrievedUrls:[...new Set([...search,...candidates].map(c=>canonicalHeadlineUrl(c.url)).filter(Boolean).map(urlFingerprint))],
    alternatives:recallAlternatives(pool,chosen),distinctCount:pool.length,sources,baseline,proposed:proposed.filter(id => chosen.has(id)),cards:combined.map(id => compactCard(byId.get(id))),sample};
  if (previous) {
    await db.prepare('UPDATE selection_runs SET candidates=?,prepared_at=? WHERE date=? AND candidates=? AND review IS NULL')
      .bind(JSON.stringify(snapshot),snapshot.preparedAt,args.date,previous).run();
  } else await db.prepare('INSERT INTO selection_runs(date,prepared_at,candidates) VALUES(?,?,?) ON CONFLICT(date) DO NOTHING')
    .bind(args.date,snapshot.preparedAt,JSON.stringify(snapshot)).run();
  const saved = await db.prepare('SELECT candidates FROM selection_runs WHERE date=?').bind(args.date).first('candidates');
  return selectionResponse(JSON.parse(saved));
}
function selectionResponse(snapshot) {
  return {version:snapshot.version,...(snapshot.curateFinalists ? {finalistRule} : {}),trial:snapshot.trial,rawCount:snapshot.rawCount,distinctCount:snapshot.distinctCount,
    failedSources:snapshot.sources.filter(entry => entry.status === 'error').map(entry => entry.source),
    alternatives:snapshot.alternatives,baseline:snapshot.baseline,proposed:snapshot.proposed,cards:snapshot.cards,rubric:reviewRubric};
}
async function reviewSelection(db,args) {
  const row = await db.prepare('SELECT candidates FROM selection_runs WHERE date=?').bind(args.date).first('candidates');
  check(row,'先にprepare_selectionを実行してください');
  check(Array.isArray(args.reviews) && args.reviews.length <= 12,'精読は最大12件です');
  const snapshot = JSON.parse(row);
  const audit = {};
  const cards = [...snapshot.cards];
  const proposed = [...snapshot.proposed];
  if (snapshot.alternatives) {
    const input = args.external ?? [];
    check(Array.isArray(input) && input.length <= 3,'追加照合は3件までです');
    const external = searchCards(input,Math.min(Date.now(),Date.parse(args.date+'T23:59:59.999+09:00')),Date.parse(snapshot.preparedAt)-4*86400_000);
    const seenUrls = new Set([...cards,...snapshot.alternatives].map(card=>canonicalHeadlineUrl(card.url)));
    if (external.length) {
      const {issues} = await loadState(db);
      for (const issue of issues.filter(issue=>issue.date < args.date)) {
        for (const article of issue.articles) seenUrls.add(canonicalHeadlineUrl(article.source.url));
      }
    }
    audit.external = external.map((card,i)=>{
      check(!seenUrls.has(card.url),'追加候補は既出です。保存済みの候補IDを使うか、新しい出来事を選んでください');
      seenUrls.add(card.url);
      return {...card,id:'external-'+(i+1)};
    });
    const supplemental = [...snapshot.alternatives,...audit.external];
    const reviewed = new Set(args.reviews.map(r=>r.id));
    check(audit.external.every(card=>reviewed.has(card.id)),'追加した候補は精読結果に含めてください');
    const added = supplemental.filter(card=>reviewed.has(card.id));
    cards.push(...added);
    proposed.push(...added.map(card=>card.id));
    audit.recallCheck = args.recallCheck;
    for (const axis of recallAxes) {
      const judgment = audit.recallCheck?.[axis];
      check(judgment && nonempty(judgment.reason,240) &&
        (judgment.id === null || reviewed.has(judgment.id)), '価値・興味・影響の3軸で漏れを照合し、精読IDまたは該当なしの根拠を残してください');
    }
  }
  const selectedFromAll = rankReviewed(cards,args.reviews);
  let selected = selectedFromAll, baselineSelected = [];
  if (snapshot.trial) {
    const reviewed = new Set(args.reviews.map(review => review.id));
    for (const [arm,allowed] of [[args.baselineRead,snapshot.baseline],[args.proposedRead,proposed]]) {
      check(Array.isArray(arm) && arm.length <= 6 && arm.length === new Set(arm).size &&
        arm.every(id => allowed.includes(id) && reviewed.has(id)), '比較期間は各方式で精読した候補IDを最大6件ずつ指定してください');
    }
    check(reviewed.size === new Set([...args.baselineRead,...args.proposedRead]).size,'精読結果と比較方式が一致しません');
    const proposedRank = rankReviewed(cards,args.reviews.filter(review => args.proposedRead.includes(review.id)));
    if (snapshot.alternatives) audit.proposedSelected = proposedRank.map(entry=>entry.id);
    else selected = proposedRank;
    baselineSelected = rankReviewed(cards,args.reviews.filter(review => args.baselineRead.includes(review.id))).map(entry => entry.id);
  }
  if (snapshot.curateFinalists) {
    audit.finalistPicks = validateFinalistPicks(args.finalistPicks,[...snapshot.cards,...snapshot.alternatives],args.reviews);
  }
  const review = JSON.stringify({...audit,reviews:args.reviews,selected,baselineSelected,
    baselineRead:args.baselineRead ?? [],proposedRead:args.proposedRead ?? args.reviews.map(review => review.id)});
  await db.prepare('UPDATE selection_runs SET review=?,reviewed_at=? WHERE date=? AND review IS NULL')
    .bind(review,new Date().toISOString(),args.date).run();
  const saved = await db.prepare('SELECT review FROM selection_runs WHERE date=?').bind(args.date).first('review');
  check(saved === review,'確定済みの採点があります。get_selection_recordで確認してください',409);
  return {selected};
}
async function selectionRecord(db,date,lookupUrl) {
  const raw = await db.prepare('SELECT candidates FROM selection_runs WHERE date=?').bind(date).first('candidates');
  if (!raw) return {date,prepared:false};
  const snapshot = JSON.parse(raw);
  const result = await db.prepare('SELECT review FROM selection_runs WHERE date=?').bind(date).first('review');
  const review = JSON.parse(result);
  const {issues,votes} = await loadState(db);
  const published = issues.find(issue => issue.date === date)?.articles.map(article => ({
    id:article.id,url:article.source.url,vote:votes[article.id] ?? null
  })) ?? [];
  const {retrievedUrls,...summary} = snapshot;
  let retrieved;
  if (lookupUrl !== undefined) {
    const url = canonicalHeadlineUrl(lookupUrl);
    check(url,'照合先のURLが無効です');
    retrieved = retrievedUrls ? retrievedUrls.includes(urlFingerprint(url)) : null;
  }
  return {date,prepared:true,...summary,review,published,retrieved};
}
async function checkSelectedEdition(db,issue) {
  const review = await db.prepare('SELECT review FROM selection_runs WHERE date=?').bind(issue.date).first('review');
  check(review,'当日号は /editorial.txt に従い prepare_selection と review_selection を先に実行してください',409);
  const selected = JSON.parse(review).selected;
  check(selected.length && selected.length === issue.articles.length &&
    selected.every((entry,i) => reviewSourceKey(entry.primaryUrl) === reviewSourceKey(issue.articles[i].source.url)),
    '一次資料と掲載順を確定済みの選考結果に合わせてください。候補がない日は前号を維持します',409);
}

function validateFinalistPicks(picks,cards,reviews) {
  check(Array.isArray(picks) && picks.length <= finalistLimit,'最終候補をおすすめ順で最大30件指定してください。該当なしは空配列です');
  const byId = new Map(cards.map(card=>[card.id,card]));
  const used = new Set(reviews.map(r=>r.id));
  const events = new Set(reviews.filter(r=>r.event).map(r=>normalizeReviewLabel(r.event)));
  return picks.map(pick=>{
    check(record(pick) && byId.has(pick.id) && !used.has(pick.id),'最終候補には未精読の候補IDを重複なく指定してください');
    check(nonempty(pick.event,120) && nonempty(pick.reason,140),'最終候補の見出しと残す具体的な理由が必要です');
    const event = normalizeReviewLabel(pick.event);
    check(event && !events.has(event),'同じ出来事は最終候補に一度だけ載せてください');
    used.add(pick.id);
    events.add(event);
    return {id:pick.id,event:pick.event.trim(),reason:pick.reason.trim()};
  });
}

function issueFinalists(review,articles,cards = [],proposed = [],alternatives = [],picks = review?.finalistPicks) {
  const occupied = new Set(articles.map(a => reviewSourceKey(a.source.url)));
  if (!review || review.selected.length !== articles.length ||
    !review.selected.every(r => occupied.has(reviewSourceKey(r.primaryUrl)))) return null;

  const events = new Set([...articles.map(a=>a.title),...review.selected.map(r=>r.event)].map(normalizeReviewLabel));
  const reviewedIds = new Set(review.reviews.map(r=>r.id));
  const byId = new Map([...cards,...alternatives].map(card=>[card.id,card]));
  const remaining = [];
  function append(title,url,details) {
    const key = reviewSourceKey(url), event = normalizeReviewLabel(title);
    if (remaining.length >= finalistLimit || occupied.has(key) || events.has(event)) return;
    remaining.push({title,url,...details});
    events.add(event);
    occupied.add(key);
  }
  const scored = review.reviews.filter(r=>r.verified && r.worthwhile).sort((a,b)=>reviewPoints(b)-reviewPoints(a));
  for (const candidate of scored) {
    append(candidate.event,candidate.primaryUrl,{score:reviewPoints(candidate)/100});
  }
  if (picks) {
    for (const pick of picks) {
      const card = byId.get(pick.id);
      if (card && !reviewedIds.has(card.id)) append(pick.event,card.url,{source:card.source});
    }
    return remaining;
  }
  // 見出し選考の記録がない既刊は、当時の一次選考に残った候補を表示する。
  for (const id of new Set([...proposed,...cards.map(card=>card.id)])) {
    const card = byId.get(id);
    if (card && !reviewedIds.has(id)) append(card.title,card.url,{source:card.source});
  }
  return remaining;
}

async function readerState(db) {
  const state = await loadState(db);
  const runs = await db.prepare(`SELECT date, review,
    json_extract(candidates,'$.cards') AS cards, json_extract(candidates,'$.proposed') AS proposed,
    json_extract(candidates,'$.alternatives') AS alternatives
    FROM selection_runs WHERE review IS NOT NULL`).all();
  const records = new Map(runs.results.map(row=>[row.date,row]));
  return {votes:state.votes,issues:state.issues.map(issue=>{
    const row = records.get(issue.date);
    const review = row && JSON.parse(row.review);
    const finalists = row ? issueFinalists(review,issue.articles,
      JSON.parse(row.cards) ?? [],JSON.parse(row.proposed) ?? [],JSON.parse(row.alternatives) ?? []) : null;
    return {...issue,finalists};
  })};
}
