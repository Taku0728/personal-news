import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {DatabaseSync} from 'node:sqlite';

const sqlite = new DatabaseSync(':memory:');
for (const file of ['0000_news.sql','0001_selection.sql','0002_edition_revisions.sql']) {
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
async function call(name,args={}) {
  const req = new Request('https://news.test/editorial/rpc',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})});
  const result = (await (await worker.fetch(req,env)).json()).result;
  if (result.isError) throw Error(result.content[0].text);
  return JSON.parse(result.content[0].text);
}
const search = [{source:'一次資料',title:'遊ぶたびに変わる音楽',stream:'interest',url:'https://music.test/new',publishedAt:stamp}];
const starting = await call('get_news_context');
assert.deepEqual(starting.issues,[]);
assert.deepEqual(starting.readerProfile,JSON.parse(profile));
const batch = await call('prepare_selection',{date,search});
assert.equal(batch.cards.length,24);
assert.equal(batch.baseline.length,1);
assert(batch.failedSources.includes('日本銀行'));
assert(batch.rawCount>batch.cards.length);
const firstCount = fetchCount;
assert.deepEqual(await call('prepare_selection',{date,search}),batch);
assert.equal(fetchCount,firstCount);
const set = batch.cards.filter(c => batch.proposed.includes(c.id)).slice(0,6);
const reviews = set.map((c,i) => ({id:c.id,verified:true,worthwhile:true,topic:'表現',event:'出来事'+i,
  evidence:'公開された作品を確認。',value:0,impact:i,interest:10,primaryUrl:c.url}));
const baselineRead = batch.baseline.filter(id=>set.some(c=>c.id===id));
const eclipse = {date,reviews,baselineRead,proposedRead:set.map(c=>c.id)};
await assert.rejects(call('review_selection',{...eclipse,proposedRead:[]}));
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
const fetched = await worker.fetch(readerRequest,{DB:db});
assert.equal((await fetched.json()).issues[0].finalists.length,0);
const {issueFinalists} = await import('data:text/javascript;base64,'+Buffer.from(source+'\nexport {issueFinalists};').toString('base64'));
const extra = {...reviews[0],id:'extra',event:'別の候補',primaryUrl:'https://alt.example/research'};
assert.deepEqual(issueFinalists({selected,reviews:[...reviews,extra,{...extra,id:'twice'}, {verified:false}]},articles),
  [{title:extra.event,url:extra.primaryUrl,score:3}]);
const updated = {date,articles:articles.map((a,i)=>({...a,title:'改訂'+i}))};
await assert.rejects(call('publish_edition',{edition:updated,replaceIds:['stale']}));
await call('publish_edition',{edition:updated,replaceIds:articles.map(a=>a.id)});
assert.equal(JSON.parse(sqlite.prepare('select contents from edition_revisions where date=?').get(date).contents).articles[0].title,articles[0].title);
sqlite.close();
console.log('候補統合・部分的な配信停止・比較・面白さ単独の採用・順序・再送・既刊保全を確認');
