const reviewRubric = [
  '一次資料を確認できた候補だけverified:true。確認した事実・比較条件・制約をevidenceに短く記す。未確認はverified:false。見出しや宣伝の印象だけで採点しない。',
  '3軸をそれぞれ0〜10の整数で付ける。価値は読者の判断や理解がどれだけ変わるか。0=既知の反復、5=既存の問いに新しい手掛かり、10=具体的な意思決定や重要な前提を変える。',
  '世界への影響は対象の広さ・変化の大きさ・持続性。0=実質的変化なし、5=一分野で実測された変化、10=複数分野または大規模な人口に及ぶ持続的変化。報道本数・話題性は点数に含めない。将来の波及は裏付けの強さに応じて割り引く。',
  '面白さ・興味は、読者が内容そのものに惹かれる度合い。0=惹かれる理由が見当たらない、5=少し読んでみたい、10=役に立つかを問わず思わず読みたい。未評価を嫌い扱いせず語の一致数に比例させない。',
  '他候補と同じ尺度で独立採点し、価値と興味の違いに注意する。同じ出来事には全候補で同じevent、同テーマには同じtopicを付け、採用点に合わせて評価を盛らない。'
].join('\n');

const reviewScoreSchema = {type:'integer', minimum:0, maximum:10};
const reviewInputSchema = {
  type:'object', additionalProperties:false, required:['id','verified'],
  properties:{
    id:{type:'string',minLength:1,maxLength:160},
    verified:{type:'boolean'},
    value:reviewScoreSchema, impact:reviewScoreSchema, interest:reviewScoreSchema,
    worthwhile:{type:'boolean',description:'事実を確認し、少なくとも一つの軸で今日掲載する具体的な理由がある'},
    primaryUrl:{type:'string',format:'uri',maxLength:2048},
    evidence:{type:'string',minLength:1,maxLength:480},
    event:{type:'string',minLength:1,maxLength:120},
    topic:{type:'string',minLength:1,maxLength:80}
  },
  allOf:[{
    if:{properties:{verified:{const:true}}},
    then:{required:['worthwhile','value','impact','interest','primaryUrl','evidence','event','topic']},
    else:{maxProperties:3,propertyNames:{enum:['id','verified','evidence']}}
  }]
};

function normalizeReviewLabel(value) {
  return value.normalize('NFKC').trim().toLowerCase().replace(/[\s_\-‐‑–—・]+/gu,'');
}

function reviewSourceKey(source) {
  const url = new URL(source);
  url.hash = '';
  for (const name of [...url.searchParams.keys()]) {
    if (/^(?:utm_|fbclid$|gclid$)/i.test(name)) url.searchParams.delete(name);
  }
  url.searchParams.sort();
  return url.href;
}

function reviewPoints({value,impact,interest}) {
  return 45 * value + 25 * impact + 30 * interest;
}

function rankReviewed(shortlist, reviews) {
  check(Array.isArray(shortlist) && shortlist.length <= 36, '通常候補24件に精読対象を最大12件追加できます');
  check(Array.isArray(reviews) && reviews.length <= shortlist.length, '精読の結果は一次選考の候補数以内で送ってください');
  const candidateIds = new Set(shortlist.map(candidate => candidate.id));
  const reviewedIds = new Set();
  const scored = [];
  for (const review of reviews) {
    check(record(review) && Object.keys(review).every(key => Object.hasOwn(reviewInputSchema.properties,key)), '精読結果に未対応の項目があります');
    const {id,verified,value,impact,interest,primaryUrl,evidence,event,topic} = review;
    check(nonempty(id,160) && candidateIds.has(id) && !reviewedIds.has(id), '一次選考候補のIDを重複なく指定してください');
    reviewedIds.add(id);
    check(typeof verified === 'boolean', '一次資料の確認有無を指定してください');
    if (!verified) {
      check(Object.keys(review).every(key => ['id','verified','evidence'].includes(key)) &&
        (evidence === undefined || nonempty(evidence,480)), '未確認の候補にはID・確認有無と任意の見送り理由だけを指定してください');
      continue;
    }
    check([value,impact,interest].every(n => Number.isInteger(n) && n >= 0 && n <= 10), '3軸をそれぞれ0〜10の整数で採点してください');
    check(nonempty(evidence,480) && nonempty(event,120) && normalizeReviewLabel(event) && nonempty(topic,80) && normalizeReviewLabel(topic), '確認した事実・出来事・テーマを指定してください');
    check(nonempty(primaryUrl,2048) && URL.canParse(primaryUrl), '一次資料のURLが無効です');
    const url = new URL(primaryUrl);
    check(url.protocol === 'https:' && !url.username && !url.password, '一次資料はHTTPSのURLで指定してください');
    const points = reviewPoints(review);
    check(typeof review.worthwhile === 'boolean', '今日掲載する理由の有無を指定してください');
    if (review.worthwhile) scored.push({...review, score:points / 100});
  }
  scored.sort((a,b) => b.score-a.score || b.value-a.value || b.impact-a.impact ||
    b.interest-a.interest || (a.id === b.id ? 0 : a.id < b.id ? -1 : 1));
  const selected = [];
  const events = new Set();
  const sources = new Set();
  for (const candidate of scored) {
    const event = normalizeReviewLabel(candidate.event);
    const source = reviewSourceKey(candidate.primaryUrl);
    if (events.has(event) || sources.has(source)) continue;
    selected.push(candidate);
    events.add(event);
    sources.add(source);
    if (selected.length === articleLimit) break;
  }
  return selected;
}
