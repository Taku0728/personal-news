import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {DatabaseSync} from 'node:sqlite';

const sqlite = new DatabaseSync(':memory:');
for (const file of ['0000_news.sql','0001_selection.sql','0002_edition_revisions.sql','0003_publication_rehearsals.sql']) {
  sqlite.exec(await readFile(new URL('./drizzle/'+file,import.meta.url),'utf8'));
}
class Statement {
  constructor(query,args=[]) {this.sql = sqlite.prepare(query); this.args=args;}
  bind(...args) {this.args=args; return this;}
  all() {return {results:this.sql.all(...this.args)};}
  first(key) {return this.sql.get(...this.args)?.[key] ?? null;}
  run() {return this.sql.run(...this.args);}
}
const db = {prepare:sql => new Statement(sql),batch:queries => queries.map(q => ({results:q.sql.all(...q.args)}))};
const source = await readFile(new URL('./dist/server/index.js',import.meta.url),'utf8');
const worker = (await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'))).default;
const profile = await readFile(new URL('./profile.example.json',import.meta.url),'utf8');
const env = {DB:db,NEWS_PROFILE:profile};
const {shortlistHeadlines} = await import('data:text/javascript;base64,'+
  Buffer.from(source+'\nexport {shortlistHeadlines};').toString('base64'));
const now = Date.parse('2026-12-05T07:02:00+09:00');
Date.now = () => now;
const date = '2026-12-05';
const stamp = new Date(now-3600_000).toISOString();
let fetchCount=0;
globalThis.fetch = async (url, options) => {
  assert.equal(options.redirect,'manual');
  fetchCount++;
  const host = new URL(url).hostname;
  if (host === 'www.boj.or.jp') return new Response(null,{status:503});
  const entries = Array.from({length:8},(_,i) => '<item><title>'+host+' 新作 '+i+'</title><pubDate>'+stamp+'</pubDate><link>https://'+host+'/item/'+i+'</link></item>');
  return new Response('<rss><channel>'+entries.join('')+'</channel></rss>');
};
async function call(name,args={},path='/editorial/rpc') {
  const req = new Request('https://news.test'+path,{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})});
  const result = (await (await worker.fetch(req,env)).json()).result;
  if (result.isError) throw Error(result.content[0].text);
  return JSON.parse(result.content[0].text);
}
const search = [{source:'一次資料',title:'遊ぶたびに変わる音楽',stream:'interest',url:'https://music.test/new',publishedAt:stamp}];
const post = {source:'X',title:'公開された新しい取り組み',stream:'social',url:'https://publisher.example/report',publishedAt:stamp};
search.push(post);
const combined = shortlistHeadlines([post,{...post,source:'発表元',stream:'primary'}],[],{},date,JSON.parse(profile));
assert.equal(combined.pool.length,1);
assert.equal(combined.pool[0].reports,1);
assert.deepEqual(combined.pool[0].streams,['primary','social']);
const starting = await call('get_news_context');
assert.deepEqual(starting.issues,[]);
assert.deepEqual(starting.readerProfile,JSON.parse(profile));
const batch = await call('prepare_selection',{date,search});
assert.equal(batch.cards.length,24);
assert.equal(batch.baseline.length,1);
assert(batch.cards.some(card => card.url === post.url && card.routes.includes('social')));
assert(batch.failedSources.includes('日本銀行'));
assert(batch.rawCount>batch.cards.length);
const firstCount = fetchCount;
assert.deepEqual(await call('prepare_selection',{date,search}),batch);
assert.equal(fetchCount,firstCount);
const set = batch.cards.filter(c => batch.proposed.includes(c.id)).slice(0,6);
const reviews = set.map((c,i) => ({id:c.id,verified:true,worthwhile:true,topic:'表現',event:'出来事'+i,
  evidence:'公開された作品を確認。',value:0,impact:i,interest:10,primaryUrl:c.url}));
const baselineRead = batch.baseline.filter(id=>set.some(c=>c.id===id));
const recallCheck = {value:{id:set[0].id,reason:'判断への影響を照合'},interest:{id:set[0].id,reason:'内容への関心を照合'},
  impact:{id:null,reason:'広域の候補を比較し、大きな社会的変化は確認できず'}};
const finalistPicks = batch.alternatives.slice(0,4).map((c,i)=>({id:c.id,event:'新しい出来事'+i,reason:'地元で初めて参加できる'}));
const eclipse = {date,finalistPicks,reviews,baselineRead,proposedRead:set.map(c=>c.id),recallCheck};
assert(batch.alternatives.length > 0 && batch.alternatives.length <= 18);
assert(batch.alternatives.every(c=>!batch.cards.some(a=>a.id===c.id)));
await assert.rejects(call('review_selection',{...eclipse,recallCheck:undefined}),/3軸/);
assert.equal((await call('get_selection_record',{date,lookupUrl:batch.alternatives[0].url})).retrieved,true);
assert.equal((await call('get_selection_record',{date,lookupUrl:'https://absent.test/story'})).retrieved,false);
await assert.rejects(call('review_selection',{...eclipse,proposedRead:[]}));
await assert.rejects(call('review_selection',{...eclipse,finalistPicks:undefined}),/最終候補/);
await assert.rejects(call('review_selection',{...eclipse,finalistPicks:[{...finalistPicks[0],id:set[0].id}]}),/未精読/);
await assert.rejects(call('review_selection',{...eclipse,finalistPicks:[{...finalistPicks[0],event:reviews[0].event}]}),/同じ出来事/);
const {selected} = await call('review_selection',eclipse);
assert.equal(selected.length,6);
assert(selected.every(r=>r.value===0 && r.interest===10));
assert.equal(selected[0].score,4.25);
assert.deepEqual((await call('review_selection',eclipse)).selected,selected);
const articles = selected.map((r,i)=>({id:date+'-test-'+i,title:'作品'+i,paragraphs:['概要'],source:{label:'作品公式',url:r.primaryUrl}}));
await assert.rejects(call('publish_edition',{edition:{date,articles:articles.slice().reverse()}}));
const edition = {date,articles};
assert.equal((await call('publish_edition',{edition})).created,true);
assert.equal((await call('publish_edition',{edition})).created,false);
const state = await call('get_news_context');
assert.equal(state.issues.length,starting.issues.length+1);
assert.deepEqual(state.issues.slice(1),starting.issues);
const rated = await worker.fetch(new Request('https://news.test/api/votes',{
  method:'PUT',headers:{'Content-Type':'application/json','Origin':'https://news.test','oai-authenticated-user-id':'owner'},
  body:JSON.stringify({id:articles[0].id,vote:'good'})
}),env);
assert.equal(rated.status,200);
const audit = await call('get_selection_record',{date});
assert.equal(audit.review.selected.length,6);
assert.equal(audit.trial,true);
assert.equal(audit.sample.length,3);
assert.equal(audit.published[0].url,articles[0].source.url);
assert.equal(audit.published[0].vote,'good');
const readerRequest = new Request('https://news.test/api/editions',{headers:{'oai-authenticated-user-id':'owner'}});
// 一覧へのリンクを直接開いたときも、日付を保ったまま同じ読者画面を返す。
for (const path of ['/', '/finalists', '/finalists?date='+date, '/?view=finalists']) {
  const page = await worker.fetch(new Request('https://news.test'+path),{DB:db});
  assert.equal(page.status,200);
  assert.match(await page.text(),/<a href="\/finalists" id="view-finalists"/);
}
const fetched = await worker.fetch(readerRequest,{DB:db});
const readerIssues=(await fetched.json()).issues;
const remaining=readerIssues[0].finalists;
assert.deepEqual(remaining.map(c=>c.title),finalistPicks.map(c=>c.event));
assert(remaining.every(c=>c.source && !Object.hasOwn(c,'score') && !articles.some(a=>a.source.url===c.url)));
assert(readerIssues.slice(1).every(i=>i.finalists===null));
const {issueFinalists} = await import('data:text/javascript;base64,'+Buffer.from(source+'\nexport {issueFinalists};').toString('base64'));
const extra = {...reviews[0],id:'extra',event:'別の候補',primaryUrl:'https://alt.example/research'};
assert.deepEqual(issueFinalists({selected,reviews:[...reviews,extra,{...extra,id:'twice'}, {verified:false}]},articles),
  [{title:extra.event,url:extra.primaryUrl,score:3}]);
const crowded = [...batch.cards,...batch.alternatives].filter(c=>!set.some(a=>a.id===c.id)).slice(0,30);
assert.equal(crowded.length,30);
const fullSlate = crowded.map((c,i)=>({id:c.id,event:'追加の話題'+i,reason:'新しい発表'}));
const picked = (picks,other=[])=>issueFinalists({selected,reviews:[...reviews,...other],finalistPicks:picks},
  articles,batch.cards,batch.proposed,batch.alternatives);
assert.equal(picked(fullSlate,[extra]).length,30);
assert.equal(picked(fullSlate,[extra])[0].title,extra.event);
assert.deepEqual(picked([],[{...extra,worthwhile:false}]),[]);
assert.equal(issueFinalists({selected,reviews},articles,batch.cards,batch.proposed).length,18);
const updated = {date,articles:articles.map((a,i)=>({...a,title:'改訂'+i}))};
await assert.rejects(call('publish_edition',{edition:updated,replaceIds:['stale']}));
await call('publish_edition',{edition:updated,replaceIds:articles.map(a=>a.id)});
assert.equal(JSON.parse(sqlite.prepare('select contents from edition_revisions where date=?').get(date).contents).articles[0].title,articles[0].title);
console.log('候補統合・部分的な配信停止・比較・面白さ単独の採用・順序・再送・既刊保全を確認');

for (const slot of ['a','b']) {
  const path = '/editorial/rehearsal/' + slot + '/rpc';
  assert.equal((await call('get_selection_record',{date},path)).prepared,false);
  assert(!(await call('get_news_context',{},path)).issues.some(issue => issue.date === date));
  await call('prepare_selection',{date,search},path);
  await call('review_selection',eclipse,path);
  assert.equal((await call('publish_edition',{edition},path)).inserted,true);
  assert.equal((await call('publish_edition',{edition},path)).inserted,false);
  assert.deepEqual((await call('get_selection_record',{date},path)).published.map(a=>a.id),articles.map(a=>a.id));
}
assert.equal((await call('get_news_context')).issues[0].articles[0].title,updated.articles[0].title);
console.log('独立した2回の未発行からの選考、保存、再送、読み戻しと本番の既刊保全を確認');
// 一度も収集されなかった実際のニュース、通常枠外の候補、従来方式だけの候補を同じ最終選考に戻す。
const recoveryPath='/editorial/rehearsal/b/rpc';
sqlite.prepare('UPDATE rehearsal_b_selection_runs SET review=NULL WHERE date=?').run(date);
const absent = {title:'国際協定の発効日が決定',source:'模擬国際報道',publishedAt:'2026-12-04T13:45:08Z',
  stream:'broad',url:'https://international.example/agreement'};
const baselineId=batch.baseline[0], outside=batch.alternatives[0];
const selectedIds=[baselineId,outside.id,'external-1'];
const candidates=[batch.cards.find(c=>c.id===baselineId),outside,absent];
const compare=selectedIds.map((id,i)=>({...reviews[0],id,event:'比較'+i,primaryUrl:candidates[i].url,
  value:10-i,interest:9,impact:9}));
const rescue={date,finalistPicks:[],external:[absent],reviews:compare,baselineRead:[baselineId],proposedRead:[outside.id,'external-1'],
  recallCheck:{value:{id:baselineId,reason:'判断が変わる'},impact:{id:'external-1',reason:'国際主要面と市場データを照合'},
    interest:{id:outside.id,reason:'通常候補にない関心の切り口'}}};
await assert.rejects(call('review_selection',{...rescue,external:[{...absent,url:outside.url}]},recoveryPath),/既出/);
const rescued=await call('review_selection',rescue,recoveryPath);
assert.deepEqual(rescued.selected.map(c=>c.id),selectedIds);
assert.deepEqual(await call('review_selection',rescue,recoveryPath),rescued);
const record=await call('get_selection_record',{date,lookupUrl:absent.url},recoveryPath);
assert.equal(record.retrieved,false);
assert.equal(record.review.external[0].url,absent.url);
assert(!record.review.proposedSelected.includes(baselineId));
sqlite.close();
