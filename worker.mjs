const articleLimit = 6;
const selectionPolicy = '当日号の作成は同じSiteの /editorial.txt に従い、prepare_selection → review_selection → publish_edition の順。未接続ツールは同じSiteの /editorial/rpc を使用。発行件数は固定しません。一次資料で確認でき、読者に価値がある候補だけを選び、おすすめ順に最大6件を掲載します。5件目・6件目も同じ基準で比較し、件数合わせはしません。';
const binaryAssets = new Map();
const privateHeaders = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };
const json = (value, status = 200) => Response.json(value, {status, headers: privateHeaders});

class InputError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function check(test, message, status) {
  if (!test) throw new InputError(message, status);
}

const nonempty = (value, limit) => typeof value === 'string' && !!value.trim() && value.length <= limit;
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function validateEdition(edition) {
  check(record(edition) && typeof edition.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(edition.date), '日付をYYYY-MM-DDで指定してください');
  const date = new Date(edition.date + 'T00:00:00Z');
  check(Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === edition.date, '日付が無効です');
  check(Array.isArray(edition.articles) && edition.articles.length <= articleLimit, `記事は1号に最大${articleLimit}本です`);
  const ids = new Set();
  const articles = edition.articles.map(article => {
    check(record(article) && nonempty(article.id, 96) && article.id.startsWith(edition.date + '-') && /^[a-z0-9-]+$/.test(article.id) && !ids.has(article.id), '日付を含む一意の記事IDを指定してください');
    ids.add(article.id);
    check(nonempty(article.title, 240), '記事の見出しを指定してください');
    check(Array.isArray(article.paragraphs) && article.paragraphs.length >= 1 && article.paragraphs.length <= 8 && article.paragraphs.every(p => nonempty(p, 2400)), '各記事に本文が必要です');
    check(record(article.source) && nonempty(article.source.label, 150) && nonempty(article.source.url, 2048) && URL.canParse(article.source.url), '各記事に出典のURLと名前が必要です');
    const url = new URL(article.source.url);
    check(url.protocol === 'https:' && !url.username && !url.password, '出典はHTTPSで指定してください');
    const cleaned = {id:article.id, title:article.title, paragraphs:article.paragraphs, source:{url:article.source.url, label:article.source.label}};
    if (article.image !== undefined) {
      check(nonempty(article.image, 2048) && nonempty(article.alt, 250), '図には画像と説明を指定してください');
      const external = URL.canParse(article.image) ? new URL(article.image) : null;
      const bundled = Object.hasOwn(ASSETS, article.image) && ASSETS[article.image].type.startsWith('image/');
      check(bundled || (external?.protocol === 'https:' && !external.username && !external.password), '図は同梱画像またはHTTPSの出典画像を指定してください');
      Object.assign(cleaned, {image:article.image, alt:article.alt});
    }
    return cleaned;
  });
  return {date:edition.date, articles};
}

async function bodyJSON(request) {
  check((request.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase() === 'application/json', 'JSONを指定してください', 415);
  const limit = 160 * 1024;
  check(Number(request.headers.get('Content-Length')) <= limit, 'データが大きすぎます', 413);
  check(request.body !== null, '内容が空です');
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let text = '', length = 0;
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      length += value.byteLength;
      check(length <= limit, 'データが大きすぎます', 413);
      text += decoder.decode(value, {stream:true});
    }
  } finally {
    reader.releaseLock();
  }
  try { return JSON.parse(text + decoder.decode()); }
  catch { throw new InputError('JSONを読み取れません'); }
}

async function loadState(db) {
  const [editions, ratings] = await db.batch([
    db.prepare('SELECT contents FROM editions ORDER BY date DESC'),
    db.prepare('SELECT article_id, vote FROM votes')
  ]);
  const issues = new Map();
  for (const row of editions.results) {
    const issue = JSON.parse(row.contents);
    issues.set(issue.date, issue);
  }
  const votes = {};
  for (const {article_id, vote} of ratings.results) {
    if (vote === null) delete votes[article_id];
    else votes[article_id] = vote;
  }
  return {issues:[...issues.values()].sort((a,b) => b.date.localeCompare(a.date)),votes};
}

async function putVote(db, input) {
  check(record(input) && nonempty(input.id, 96) && /^\d{4}-\d{2}-\d{2}-[a-z0-9-]+$/.test(input.id) && [null, 'good', 'bad'].includes(input.vote), '評価の形式が無効です');
  const day = input.id.slice(0, 10);
  const contents = await db.prepare('SELECT contents FROM editions WHERE date = ?').bind(day).first('contents');
  const issue = contents ? JSON.parse(contents) : null;
  check(issue?.articles.some(article => article.id === input.id), '記事が見つかりません', 404);
  await db.prepare('INSERT INTO votes(article_id, vote, updated_at) VALUES (?, ?, ?) ON CONFLICT(article_id) DO UPDATE SET vote = excluded.vote, updated_at = excluded.updated_at')
    .bind(input.id, input.vote, new Date().toISOString()).run();
  return {id:input.id, vote:input.vote};
}

async function publish(db, input, extendExisting = false, replaceIds) {
  const issue = validateEdition(input);
  const contents = JSON.stringify(issue);
  const stored = await db.prepare('SELECT contents FROM editions WHERE date = ?').bind(issue.date).first('contents');
  const previous = stored;
  const conflict = '同じ日付の既刊が更新されています。現在の内容を確認してください';
  if (!previous) await checkSelectedEdition(db,issue);
  if (previous && previous !== contents) {
    const oldArticles = JSON.parse(previous).articles;
    const existingIds = new Set(oldArticles.map(article => article.id));
    const retained = issue.articles.filter(article => existingIds.has(article.id));
    if (replaceIds !== undefined) {
      check(!extendExisting && JSON.stringify(replaceIds) === JSON.stringify(oldArticles.map(a => a.id)), conflict, 409);
      await checkSelectedEdition(db,issue);
      const oldSources = new Map(oldArticles.map(a => [a.id,reviewSourceKey(a.source.url)]));
      check(retained.every(a => oldSources.get(a.id) === reviewSourceKey(a.source.url)), '別の記事に以前の評価を引き継ぐことはできません',409);
    } else check(extendExisting === true && issue.articles.length > oldArticles.length &&
      JSON.stringify(retained) === JSON.stringify(oldArticles), conflict, 409);
  }
  if (stored && stored === contents) return {date:issue.date, created:false, inserted:false, articleCount:issue.articles.length};
  const saved = stored
    ? await db.prepare('UPDATE editions SET contents = ? WHERE date = ? AND contents = ? RETURNING contents').bind(contents, issue.date, stored).first('contents')
    : await db.prepare('INSERT INTO editions(date, contents) VALUES (?, ?) ON CONFLICT(date) DO NOTHING RETURNING contents').bind(issue.date, contents).first('contents');
  if (!saved) {
    const latest = await db.prepare('SELECT contents FROM editions WHERE date = ?').bind(issue.date).first('contents');
    check(latest === contents, conflict, 409);
  }
  return {date:issue.date, created:!previous && Boolean(saved), inserted:!stored && Boolean(saved), articleCount:issue.articles.length};
}

const editionSchema = {
  type:'object', required:['date','articles'], properties:{
    date:{type:'string',format:'date'}, articles:{type:'array',maxItems:articleLimit,items:{type:'object',
      required:['id','title','paragraphs','source'],properties:{
        id:{type:'string',description:'YYYY-MM-DDで始まる一意の英小文字・数字・ハイフンのID'},
        title:{type:'string'},paragraphs:{type:'array',items:{type:'string'},minItems:1},
        source:{type:'object',required:['label','url'],properties:{label:{type:'string'},url:{type:'string',format:'uri'}}},
        image:{type:'string',description:'必要なときのみ。出典が公開するHTTPSの図のURL'},alt:{type:'string',description:'図の内容'}
      }
    }}
  }
};
const mcpTools = [
  ...selectionTools,
  {name:'get_news_context',description:'最近90日分の記事、重複回避用の出典、記事ごとの最新評価を取得します。',inputSchema:{type:'object',properties:{},additionalProperties:false},annotations:{readOnlyHint:true}},
  {name:'publish_edition',description:'日本時間の日付で確定した号をおすすめ順に保存します。同じ日・同じ内容の再送は安全です。',inputSchema:{type:'object',required:['edition'],properties:{edition:editionSchema,replaceIds:{type:'array',maxItems:6,items:{type:'string'},description:'依頼により既刊を作り直す時のみ。置換前の記事IDを掲載順に指定'},extendExisting:{type:'boolean',description:'既刊の記事・相対順を保持して追加するときだけtrue'}},additionalProperties:false},annotations:{destructiveHint:false,idempotentHint:true}}
];

async function rpc(request, env, db = env.DB) {
  const message = await bodyJSON(request);
  check(record(message) && message.jsonrpc === '2.0' && typeof message.method === 'string', 'JSON-RPC 2.0を指定してください');
  const {id, method, params} = message;
  const reply = result => json({jsonrpc:'2.0', id:id ?? null, result});
  const err = (code, message) => json({jsonrpc:'2.0', id:id ?? null, error:{code,message}});
  if (method === 'server/discover') return reply({supportedVersions:['2026-07-28'],capabilities:{tools:{}}});
  if (method === 'initialize') return reply({protocolVersion:'2025-11-25',capabilities:{tools:{}},serverInfo:{name:'daily-edition',version:'1.0.0'}});
  if (method.startsWith('notifications/')) return new Response(null,{status:202});
  if (method === 'tools/list') return reply({tools:mcpTools});
  if (method !== 'tools/call') return err(-32601, '未対応の操作です');
  if (!record(params) || !mcpTools.some(tool => tool.name === params.name)) return err(-32602, '未対応のツールです');
  try {
    let value;
    const args = params.arguments ?? {};
    if (selectionTools.some(tool => tool.name === params.name)) {
      check(typeof args.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(args.date), '選考日を指定してください');
      if (params.name === 'prepare_selection') value = await prepareSelection(db,args,readerProfile(env));
      if (params.name === 'review_selection') value = await reviewSelection(db,args);
      if (params.name === 'get_selection_record') value = await selectionRecord(db,args.date,args.lookupUrl);
    } else if (params.name === 'publish_edition') {
      value = await publish(db, params.arguments?.edition, params.arguments?.extendExisting,params.arguments?.replaceIds);
      console.info('news.publish', JSON.stringify(value));
    } else {
      const {issues,votes} = await loadState(db);
      const cutoff = new Date(Date.now() + 9 * 3600_000 - 89 * 86400_000).toISOString().slice(0, 10);
      console.info('news.context', JSON.stringify({date:tokyoDate(), latest:issues[0]?.date, articles:issues[0]?.articles.length}));
      value = {readerProfile:readerProfile(env), selectionPolicy, maxArticles:articleLimit, issues:issues.filter(i => i.date >= cutoff).map(i => ({
        date:i.date, articles:i.articles.map(a => ({id:a.id,title:a.title,source:a.source,vote:votes[a.id] || null}))
      }))};
    }
    return reply({content:[{type:'text',text:JSON.stringify(value)}]});
  } catch (error) {
    if (!(error instanceof InputError)) throw error;
    return reply({isError:true,content:[{type:'text',text:error.message}]});
  }
}

function serveAsset(path, method) {
  if (path === '/' || path === '/finalists') path = '/index.html';
  if (!Object.hasOwn(ASSETS,path)) return json({error:'見つかりません'},404);
  const {type,binary,data} = ASSETS[path];
  let payload = null;
  if (method === 'GET') {
    if (!binary) payload = data;
    else {
      if (!binaryAssets.has(path)) binaryAssets.set(path, Uint8Array.from(atob(data), character => character.charCodeAt(0)));
      payload = binaryAssets.get(path);
    }
  }
  return new Response(payload,{headers:{'Content-Type':type,'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Cache-Control':'private, no-cache'}});
}

// 検証でも同じ選考・発行処理を通し、書き込み先だけを専用テーブルに分ける。
function rehearsalDatabase(db, slot) {
  check(slot === 'a' || slot === 'b', '検証先が不正です');
  return {
    prepare(sql) {
      return db.prepare(sql.replace(/\b(editions|selection_runs)\b/g, 'rehearsal_' + slot + '_$1'));
    },
    batch(statements) { return db.batch(statements); }
  };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const {method} = request;
    try {
      const rehearsal = /^\/editorial\/rehearsal\/([ab])\/rpc$/.exec(url.pathname);
      if (url.pathname === '/mcp' || url.pathname === '/editorial/rpc' || rehearsal) {
        check(method === 'POST', 'POSTを使用してください', 405);
        const origin = request.headers.get('Origin');
        check(!origin || origin === url.origin, '送信元を確認できません', 403);
        // 非公開Siteの入口で、所有者または認証済みサービスだけが許可される。
        return await rpc(request, env, rehearsal ? rehearsalDatabase(env.DB, rehearsal[1]) : env.DB);
      }
      if (url.pathname.startsWith('/api/')) {
        check(!!request.headers.get('oai-authenticated-user-id'), 'サインインしてください', 401);
        if (url.pathname === '/api/editions' && method === 'GET') return json(await readerState(env.DB));
        if (url.pathname === '/api/votes' && method === 'PUT') {
          check(request.headers.get('Origin') === url.origin, '送信元を確認できません', 403);
          return json(await putVote(env.DB, await bodyJSON(request)));
        }
        return json({error:'未対応の操作です'},404);
      }
      check(method === 'GET' || method === 'HEAD', '未対応の操作です', 405);
      return serveAsset(url.pathname, method);
    } catch (error) {
      if (error instanceof InputError) return json({error:error.message},error.status);
      throw error;
    }
  }
};
