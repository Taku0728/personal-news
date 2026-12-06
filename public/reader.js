"use strict";
const byId = (id) => document.getElementById(id);
const story = byId("story");
const archiveSheet = byId("archive-sheet");
const installSheet = byId("install-sheet");
const dateShort = new Intl.DateTimeFormat("ja-JP", {month:"long",day:"numeric",timeZone:"UTC"});
const dayName = new Intl.DateTimeFormat("ja-JP", {weekday:"long",timeZone:"UTC"});
const dateLong = new Intl.DateTimeFormat("ja-JP", {year:"numeric",month:"long",day:"numeric",weekday:"short",timeZone:"UTC"});
let editions = [];
let votes = {};
let selected = -1;
let currentArticle;
let loading = false;
let lastLoaded = 0;
const saving = new Set();
const voteErrors = new Set();
const dateValue = (iso) => new Date(iso + "T00:00:00Z");
function element(tag, className, label) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (label) el.textContent = label;
  return el;
}
function icon(name) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("class","ico"); svg.setAttribute("aria-hidden","true");
  const use = document.createElementNS(ns, "use");
  use.setAttribute("href", "#i-" + name); svg.append(use);
  return svg;
}
function route(day, articleId) {
  const url = new URL(location.href);
  url.searchParams.delete("date"); url.searchParams.delete("article");
  if (articleId) {
    url.pathname = "/";
    url.searchParams.delete("view");
  }
  if (day !== editions[0].date || articleId) url.searchParams.set("date",day);
  if (articleId) url.searchParams.set("article",articleId);
  return url;
}
function go(day, articleId) {
  const target = route(day, articleId);
  if (location.href === target.href) return;
  history.pushState({storyFromList:Boolean(articleId)}, "", target);
  renderRoute();
}
function summaryRow(article, index) {
  const li = element("li");
  const button = element("button");
  button.type = "button";
  button.dataset.article = article.id;
  const rank = element("span","rank",String(index + 1).padStart(2,"0"));
  const title = element("span","headline",article.title);
  button.append(rank,title,icon("next"));
  button.addEventListener("click", () => go(editions[selected].date, article.id));
  li.append(button);
  return li;
}
function showIssue(index) {
  selected = index;
  const issue = editions[index];
  const date = dateValue(issue.date);
  byId("edition-header").hidden = false;
  byId("year").textContent = issue.date.slice(0,4) + "年";
  byId("edition-tag").textContent = index === 0 ? "最新号" : "バックナンバー";
  byId("date-title").replaceChildren(dateShort.format(date),element("span","",dayName.format(date)));
  byId("headlines").replaceChildren(...issue.articles.map(summaryRow));
  const finalists = issue.finalists ?? [];
  const issueSearch = index === 0 ? "" : "?date=" + encodeURIComponent(issue.date);
  byId("view-top").href = "/" + issueSearch;
  byId("view-finalists").href = "/finalists" + issueSearch;
  byId("issue-views").hidden = false;
  byId("top-count").textContent = issue.articles.length + "件";
  byId("finalist-count").textContent = issue.finalists == null ? "" : finalists.length + "件";
  byId("finalists-empty").hidden = finalists.length > 0;
  byId("finalists-empty").textContent = issue.finalists == null
    ? "この号には表示できる選考記録がありません。" : "この号の候補はすべて掲載済みか、選考で除外されました。";
  byId("finalist-list").replaceChildren(...finalists.map(candidate => {
    const row = element("li");
    const link = element("a","finalist-title",candidate.title);
    link.href = candidate.url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.append(icon("link"));
    const label = Number.isFinite(candidate.score)
      ? "精読済み · " + candidate.score.toFixed(2) + " / 10点" : candidate.source;
    link.append(element("small","",label));
    row.append(link);
    return row;
  }));
  byId("daynav").hidden = false;
  byId("previous").disabled = index === editions.length - 1;
  byId("next").disabled = index === 0;
  byId("latest").disabled = index === 0;
  byId("load-status").hidden = issue.articles.length !== 0;
  byId("load-status").textContent = issue.articles.length === 0 ? "この号の掲載記事はありません。" : "";
  document.title = dateShort.format(date) + "号｜News";
  window.scrollTo(0,0);
}
function closeStory() {
  if (history.state?.storyFromList) history.back();
  else {
    history.replaceState(null,"",route(editions[selected].date));
    renderRoute();
  }
}
function renderRoute() {
  if (!editions.length) return;
  const params = new URL(location.href).searchParams;
  const index = editions.findIndex(issue => issue.date === params.get("date"));
  const nextIndex = index < 0 ? 0 : index;
  if (nextIndex !== selected) showIssue(nextIndex);
  const issue = editions[selected];
  const finalists = (location.pathname === "/finalists" || params.get("view") === "finalists") && !params.has("article");
  byId("finalists").hidden = !finalists;
  byId("headlines").hidden = finalists;
  byId("view-top").setAttribute("aria-current", finalists ? "false" : "page");
  byId("view-finalists").setAttribute("aria-current", finalists ? "page" : "false");
  const articleIndex = issue.articles.findIndex(a => a.id === params.get("article"));
  if (articleIndex !== -1) {
    openStory(issue.articles[articleIndex],articleIndex);
  } else if (story.open) {
    story.close();
    document.title = dateShort.format(dateValue(issue.date)) + "号｜News";
    document.querySelector('#headlines button[data-article="'+CSS.escape(currentArticle.id)+'"]')?.focus({preventScroll:true});
    currentArticle = undefined;
  }
}
function navigateIssue(index) {
  archiveSheet.close();
  go(editions[index].date);
  byId("date-title").focus({preventScroll:true});
}
function showArchive() {
  const entries = editions.map((issue,index) => {
    const row = element("li");
    const choose = element("button","",dateLong.format(dateValue(issue.date)));
    choose.type = "button";
    if (index === selected) {
      choose.setAttribute("aria-current","date");
      choose.append(element("small","","表示中"));
    } else if (index === 0) choose.append(element("small","","最新号"));
    choose.addEventListener("click",() => navigateIssue(index));
    row.append(choose);
    return row;
  });
  byId("editions-list").replaceChildren(...entries);
  archiveSheet.showModal();
}
function publicationParagraph(value) {
  const p = element("p");
  const pieces = value.split(/(\*\*[^*]+\*\*)/u);
  for (const piece of pieces) {
    if (piece.startsWith("**") && piece.endsWith("**")) p.append(element("strong","",piece.slice(2,-2)));
    else p.append(piece);
  }
  return p;
}
function httpsUrl(url) {
  const target = new URL(url);
  if (target.protocol !== "https:") throw new TypeError("出典にHTTPSのURLを指定してください");
  return target;
}
function externalLink(className, label, href, symbol) {
  const link = element("a",className,label);
  link.href = httpsUrl(href).href;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.append(icon(symbol));
  return link;
}
function refreshVoteControls(id) {
  if (currentArticle?.id !== id) return;
  for (const button of story.querySelectorAll("[data-vote]")) {
    button.setAttribute("aria-pressed", String(votes[id] === button.dataset.vote));
  }
  byId("vote-status").textContent = voteErrors.has(id)
    ? "評価を保存できませんでした。もう一度タップしてください。" : "";
}
async function saveVote(id, value) {
  let confirmed = votes[id] ?? null;
  votes[id] = confirmed === value ? null : value;
  voteErrors.delete(id);
  refreshVoteControls(id);
  if (saving.has(id)) return;
  saving.add(id);
  try {
    // 記事ごとに直列で保存し、通信中の操作は最後の選択にまとめる。
    for (;;) {
      const requested = votes[id];
      try {
        const response = await fetch("/api/votes", {
          method: "PUT", headers: {"Content-Type": "application/json"},
          body: JSON.stringify({id, vote: requested}), keepalive: true
        });
        if (!response.ok) throw new Error("評価の保存に失敗しました");
        confirmed = requested;
      } catch (error) {
        if (votes[id] !== requested) continue;
        votes[id] = confirmed;
        voteErrors.add(id);
        console.error("評価を保存できませんでした", error);
        return;
      }
      if (votes[id] === requested) return;
    }
  } finally {
    saving.delete(id);
    refreshVoteControls(id);
  }
}
function rateButton(id,vote,label) {
  const button = element("button","square");
  button.type = "button"; button.dataset.vote = vote;
  button.setAttribute("aria-label",label); button.title = label; button.append(icon("upvote"));
  button.addEventListener("click",() => saveVote(id,vote));
  return button;
}
function openStory(article,index) {
  currentArticle = article;
  const rank = element("div","story-rank",String(index+1).padStart(2,"0"));
  const title = element("h2","",article.title); title.id = "story-title";
  title.tabIndex = -1;
  title.autofocus = true;
  const body = element("div","story-body");
  body.append(...article.paragraphs.map(publicationParagraph));
  if (article.image) {
    const image = element("img");
    const url = new URL(article.image,location.origin);
    if (url.origin !== location.origin && url.protocol !== "https:") throw new TypeError("画像URLが無効です");
    image.src = url.href; image.alt = article.alt || ""; image.decoding = "async"; image.loading = "lazy";
    body.append(image);
  }
  const source = externalLink("text-link",article.source.label,article.source.url,"link");
  const request = "この記事について、出典の内容と追加の一次資料を確かめ、分かったことと未確認の点を日本語で整理してください。\n\n" + article.title + "\n" + article.source.url;
  const chatURL = new URL("https://chatgpt.com/"); chatURL.searchParams.set("q",request);
  const discuss = externalLink("outline discuss","GPTに相談",chatURL.href,"link");
  discuss.prepend(icon("chat"));
  const rating = element("div","rating"); rating.setAttribute("role","group"); rating.setAttribute("aria-label","記事の評価");
  rating.append(rateButton(article.id,"good","見たいニュース"),rateButton(article.id,"bad","見たくないニュース"));
  const actions = element("div","story-actions"); actions.append(discuss,rating);
  const status = element("p","vote-status"); status.id = "vote-status"; status.setAttribute("role","status");
  byId("story-content").replaceChildren(rank,title,body,source,actions,status);
  byId("story-date").textContent = dateLong.format(dateValue(editions[selected].date));
  refreshVoteControls(article.id);
  document.title = article.title + "｜News";
  if (!story.open) {
    story.showModal();
    title.focus({preventScroll: true});
  }
  byId("story-reader").scrollTop = 0;
}
async function load({manual = false} = {}) {
  if (loading) return;
  loading = true;
  const refresh = byId("refresh");
  refresh.disabled = true;
  refresh.textContent = "更新中…";
  byId("retry").hidden = true;
  byId("paper").setAttribute("aria-busy","true");
  if (!editions.length) byId("load-status").textContent = "紙面を読み込み中…";
  try {
    const response = await fetch("/api/editions", {cache:"no-store", signal:AbortSignal.timeout(20000)});
    if (!response.ok) throw new Error("取得失敗");
    const data = await response.json();
    const nextEditions = data.issues.sort((a,b) => b.date.localeCompare(a.date));
    const changed = JSON.stringify(editions) !== JSON.stringify(nextEditions);
    const scrollY = window.scrollY;
    const storyScroll = byId("story-reader").scrollTop;
    const hadEditions = editions.length > 0;
    editions = nextEditions;
    // 保存中・保存失敗の評価は、再取得で上書きしない。
    const nextVotes = data.votes;
    for (const id of new Set([...saving, ...voteErrors])) nextVotes[id] = votes[id];
    votes = nextVotes;
    byId("load-status").hidden = editions.length > 0 && editions.every(issue => issue.articles.length > 0);
    if (!editions.length) byId("load-status").textContent = "まだ発行された号がありません。";
    else if (changed) {
      selected = -1;
      renderRoute();
      if (hadEditions) {
        window.scrollTo(0,scrollY);
        byId("story-reader").scrollTop = storyScroll;
      }
    }
    if (currentArticle) refreshVoteControls(currentArticle.id);
    lastLoaded = Date.now();
    const today = new Intl.DateTimeFormat("sv-SE",{timeZone:"Asia/Tokyo"}).format(new Date());
    const pending = editions.length && editions[0].date < today;
    const status = byId("refresh-status");
    status.hidden = !pending && !manual;
    status.textContent = pending
      ? "本日の号はまだ発行されていません。最新の掲載は" + dateShort.format(dateValue(editions[0].date)) + "号です。"
      : "最新の掲載を確認しました。";
  } catch (error) {
    byId("load-status").hidden = false;
    byId("load-status").textContent = editions.length ? "更新できませんでした。表示中の紙面はそのまま残しています。" : "紙面を読み込めませんでした。";
    byId("retry").hidden = false;
    console.error("紙面を取得できませんでした",error);
  } finally {
    loading = false;
    refresh.disabled = false;
    refresh.textContent = "更新";
    byId("paper").setAttribute("aria-busy","false");
  }
}
byId("previous").addEventListener("click",() => navigateIssue(selected + 1));
byId("next").addEventListener("click",() => navigateIssue(selected - 1));
byId("latest").addEventListener("click",() => navigateIssue(0));
byId("archive").addEventListener("click",showArchive);
byId("install").addEventListener("click",() => installSheet.showModal());
byId("close-story").addEventListener("click",closeStory);
byId("retry").addEventListener("click",() => load({manual:true}));
byId("refresh").addEventListener("click",() => load({manual:true}));
function refreshWhenVisible() {
  if (document.visibilityState === "visible" && Date.now() - lastLoaded > 15000) load();
}
document.addEventListener("visibilitychange",refreshWhenVisible);
window.addEventListener("pageshow",refreshWhenVisible);
window.addEventListener("online",() => load());
setInterval(refreshWhenVisible,60000);
story.addEventListener("cancel",event => {event.preventDefault(); closeStory();});
for (const sheet of [archiveSheet,installSheet]) {
  sheet.querySelector("[data-close]").addEventListener("click",() => sheet.close());
  sheet.addEventListener("click",event => {
    const bounds = sheet.getBoundingClientRect();
    if (event.target === sheet && (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom)) sheet.close();
  });
}
document.addEventListener("pointerdown", () => { document.documentElement.dataset.input = "pointer"; }, true);
document.addEventListener("keydown", event => {
  if (!event.metaKey && !event.ctrlKey && !event.altKey) delete document.documentElement.dataset.input;
}, true);
window.addEventListener("popstate",renderRoute);
load();
