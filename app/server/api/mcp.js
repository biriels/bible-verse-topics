// Holy Algorithm app for ChatGPT: a small, read-only MCP server (Streamable HTTP, stateless JSON responses).
// Tools: find_verses, get_verse, is_it_in_the_bible, verse_of_the_day, reading_plan_2027.
// Data is loaded once per instance from pinned, checksum-checked files in the public bible-verse-topics repo.
'use strict';
const crypto = require('crypto');
const { BOOKS, findBook } = require('../lib/books');
const BOOK_OBJ = BOOKS.map(([name, osis, chapters], i) => ({ name, osis, chapters, order: i + 1 }));

const SITE = 'https://holyalgorithm.app';
const APP_STORE = 'https://apps.apple.com/app/holy-algorithm/id6845108360';
const PIN = 'e2860528bc8ef34f074287858302d8093076dc7c';
const FILES = {
  data: ['app-data.json', '351fe14c64ced94024dfed8b25a07256c0364ae8'],
  BSB: ['bsb.json', '10df7d343476be4656d22a3bb95e093dd110752d'],
  KJV: ['kjv.json', 'fd33c015a2c2a5176b80ff06e6cc242f93cd686e'],
};
const cache = {};
async function load(key) {
  if (cache[key]) return cache[key];
  const [name, sha] = FILES[key];
  cache[key] = (async () => {
    const r = await fetch(`https://raw.githubusercontent.com/azyryaev-ux/bible-verse-topics/${PIN}/app/${name}`);
    if (!r.ok) throw new Error('data fetch failed: ' + name);
    const buf = Buffer.from(await r.arrayBuffer());
    const h = crypto.createHash('sha1').update(buf).digest('hex');
    if (h !== sha) throw new Error('data checksum mismatch: ' + name);
    return JSON.parse(buf.toString('utf8'));
  })();
  cache[key].catch(() => { delete cache[key]; });
  return cache[key];
}

// ---- references ----
const REF_RE = /^\s*((?:[1-3]|i{1,3}|1st|2nd|3rd|first|second|third)?\s*[a-z][a-z.\s]*?)\s*(\d+)(?:\s*(?::|\.|v|vv|\s)\s*(\d+))?(?:\s*[-–—]\s*(\d+)(?:\s*(?::|\.)\s*(\d+))?)?\s*$/i;
function parseRef(input) {
  const m = String(input || '').trim().match(REF_RE);
  if (!m) return null;
  const book = findBook(m[1]);
  if (!book) return null;
  let ch = Number(m[2]); let v = m[3] ? Number(m[3]) : null; let endCh = null; let endV = null;
  if (m[4]) {
    if (m[5]) { endCh = Number(m[4]); endV = Number(m[5]); }
    else if (v !== null) { endCh = ch; endV = Number(m[4]); }
    else endCh = Number(m[4]);
  }
  if (book.chapters === 1 && v === null && !m[4]) { v = ch; ch = 1; }
  if (ch < 1 || ch > book.chapters) return null;
  return { book, ch, v, endCh, endV };
}
function fmt(r) {
  const name = r.book.name === 'Psalms' && (r.endCh === null || r.endCh === r.ch) ? 'Psalm' : r.book.name;
  let s = `${name} ${r.ch}`;
  if (r.v !== null) s += `:${r.v}`;
  if (r.endCh !== null) s += r.endCh === r.ch && r.endV !== null ? `-${r.endV}` : `-${r.endCh}${r.endV !== null ? ':' + r.endV : ''}`;
  return s;
}
const MAX_VERSES = 40;
const HEAD = /(psalm|song|choirmaster|chief musician|maskil|maschil|michtam|miktam|shiggaion|of david|of asaph|sons of korah|of solomon|of moses|prayer of|according to|neginoth|gittith|alamoth|sheminith|stringed|degrees|ascents|for the director|to bring to remembrance|dedication|of the house|lilies|sabbath)/i;
function stripHeading(t, v) {
  t = t.replace(/^[א-ת]\s+[A-Z]+\.\s+/, '');
  if (v !== 1) return t;
  const START = /^(A |An |Of |For the |To the |When |According |With |Upon |On |Set to |Prayer|The prayer|Michtam|Maschil|Shiggaion|Song|Psalm)/;
  for (let i = 0; i < 8; i++) {
    const m = t.match(/^([^.]{2,220}?\.)\s+/);
    if (!m || !START.test(m[1]) || !(HEAD.test(m[1]) || /^When /.test(m[1]))) break;
    t = t.slice(m[0].length);
  }
  return t;
}
async function passage(refStr, tr) {
  const r = parseRef(refStr);
  if (!r) return null;
  const bible = await load(tr === 'KJV' ? 'KJV' : 'BSB');
  const book = bible[r.book.order - 1];
  if (!book) return null;
  const out = [];
  const lastCh = r.endCh || r.ch;
  for (let c = r.ch; c <= lastCh && out.length < MAX_VERSES; c++) {
    const verses = book[c - 1];
    if (!verses) return null;
    const from = c === r.ch && r.v ? r.v : 1;
    const to = c === lastCh ? (r.endV || (r.endCh ? verses.length : r.v || verses.length)) : verses.length;
    for (let v = from; v <= to && out.length < MAX_VERSES; v++) {
      if (verses[v - 1] === undefined) return null;
      out.push({ verse: `${c}:${v}`, text: r.book.name === 'Psalms' ? stripHeading(verses[v - 1], v) : verses[v - 1] });
    }
  }
  return out.length ? { reference: fmt(r), verses: out } : null;
}
const balance = (t) => { const o = (t.match(/[“‘]/g) || []).length; const c = (t.match(/[”’]/g) || []).length - (t.match(/\w’\w/g) || []).length; if (c > o) t = t.replace(/[”’]\s*$/, ''); if (o > c) t = t.replace(/^\s*[“‘]/, ''); return t; };
const passageText = (p) => balance(p.verses.map((x) => x.text).join(' '));

// The BSB leaves out 16 verses the KJV has (Matthew 17:21, Mark 7:16, John 5:4 and 13 more).
// A verse missing from one translation is not a verse that does not exist: quote the KJV and say so.
async function fillFromKjv(p) {
  const gaps = p.verses.filter((v) => !v.text.trim());
  if (!gaps.length) return 0;
  const kjv = await passage(p.reference, 'KJV');
  if (!kjv) return 0;
  const text = new Map(kjv.verses.map((v) => [v.verse, v.text]));
  let filled = 0;
  for (const v of p.verses) {
    if (v.text.trim() || !text.get(v.verse)) continue;
    v.text = text.get(v.verse);
    v.from = 'KJV';
    filled++;
  }
  return filled;
}

// ---- matching ----
const STOP = new Set('a an the of for to in on at my me i am im is are be about with and or bible verse verses scripture what does say says when feeling feel felt some give need help please so has have had got get tomorrow today tonight really very just going through having been this that it its our we you your can will would should just still'.split(' '));
const norm = (s) => String(s || '').toLowerCase().replace(/(neighb|hon|lab|fav|savi|col|behavi|harb|splend|rig|vap|val|ard)our/g, '$1or').replace(/['’]/g, '').replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
const SYN = { anxious: 'anxiety', worried: 'anxiety worry', worry: 'anxiety', nervous: 'anxiety', panic: 'panic anxiety', dad: 'father parent', father: 'father parent', mum: 'mother parent', mom: 'mother parent', mother: 'mother parent', parents: 'parent', died: 'death', passed: 'death', dying: 'death', dead: 'death', lost: 'loss losing death', lonely: 'loneliness', alone: 'loneliness', sad: 'depression sadness', depressed: 'depression', scared: 'fear', afraid: 'fear', frightened: 'fear', grieving: 'grief', mourning: 'grief', sick: 'illness healing', ill: 'illness healing', dog: 'pet', cat: 'pet', puppy: 'pet', angry: 'anger', mad: 'anger', stressed: 'stress', tired: 'rest burnout', exhausted: 'rest burnout', baby: 'baby', pregnant: 'pregnancy', exam: 'exams', test: 'exams test', interview: 'interview', fired: 'losing job', unemployed: 'losing job', broke: 'debt money', breakup: 'breakup', dumped: 'breakup', cheated: 'cheated', divorced: 'divorce', hopeless: 'hope', insecure: 'self worth confidence', ugly: 'body image', worthless: 'self worth', overthinking: 'overthinking', cant: '', sleep: 'insomnia sleep' };
const toks0 = (s) => norm(s).split(' ').filter((w) => w && !STOP.has(w));
const stem = (w) => w.replace(/(ies)$/, 'y').replace(/(s)$/, '');
const toks = (s) => toks0(s).flatMap((w) => (SYN[w] !== undefined ? [w, ...SYN[w].split(' ')] : [w]).filter(Boolean)).map(stem);
const near = (a, b) => { if (a === b) return true; let i = 0; while (i < a.length && i < b.length && a[i] === b[i]) i++; return i >= 4 && i >= Math.min(a.length, b.length) - 3; };
const ctoks = (text) => toks0(text).map(stem);
let DF = null; let NDOC = 1;
function buildDf(texts) { DF = new Map(); NDOC = texts.length; for (const t of texts) for (const w of new Set(ctoks(t))) DF.set(w, (DF.get(w) || 0) + 1); }

// Every ranking uses the index, so build it before the first tool call rather than inside find_verses.
// Built lazily there, the first is_it_in_the_bible answer after a deploy came from an empty index and
// differed from every answer after it.
async function ensureIndex() {
  const d = await load('data');
  if (!DF) buildDf([...d.situations.map((s) => s.phrase), ...d.topics.map((t) => t.title.replace(/^Bible Verses (About|for) /i, ''))]);
  return d;
}
const alts = (w) => [w, ...(SYN[w] ? SYN[w].split(' ') : [])].filter(Boolean).map(stem);
const idf = (w) => { let df = 0; for (const [k, n] of DF) if (alts(w).some((x) => near(x, k))) df = Math.max(df, n); return Math.log(1 + NDOC / (1 + df)); };
function score(q, text) {
  const raw = toks0(q); if (!raw.length) return 0;
  const b = ctoks(text);
  let got = 0; let all = 0;
  for (const w of raw) { const wt = DF ? idf(w) : 1; all += wt; if (alts(w).some((x) => b.some((y) => near(x, y)))) got += wt; }
  const want = raw.flatMap(alts);
  const cover = b.length ? b.filter((y) => want.some((x) => near(x, y))).length / b.length : 0;
  return got / all + 0.3 * cover + (norm(text).includes(norm(q)) ? 1 : 0);
}

// ---- tools ----
const TEMPLATE = 'ui://widget/verses-v1.html';
const meta = (invoking, invoked) => ({ 'openai/outputTemplate': TEMPLATE, 'openai/toolInvocation/invoking': invoking, 'openai/toolInvocation/invoked': invoked });
const TOOLS = [
  { name: 'find_verses', title: 'Find Bible verses for a situation or feeling',
    description: 'Use this when the user wants Bible verses for a feeling, need or life situation, for example anxiety, grief, a job interview, exams, surgery, a breakup, a new baby or Christmas. Returns hand-picked verses from Holy Algorithm with a one-line reason for each and the verse text (Berean Standard Bible).',
    inputSchema: { type: 'object', properties: { situation: { type: 'string', description: 'The feeling or situation in a few words, e.g. "anxiety", "job interview", "death of a parent".' } }, required: ['situation'], additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false, destructiveHint: false }, _meta: meta('Finding verses…', 'Verses ready') },
  { name: 'get_verse', title: 'Look up a Bible verse or passage',
    description: 'Use this to quote a Bible verse or short passage word for word by reference, for example "John 3:16" or "Psalm 23". Returns exact text from the Berean Standard Bible (default) or the King James Version, both public domain. Up to 40 verses.',
    inputSchema: { type: 'object', properties: { reference: { type: 'string', description: 'A Bible reference such as "Romans 8:28", "1 Cor 13:4-7" or "Psalm 23".' }, translation: { type: 'string', enum: ['BSB', 'KJV'], description: 'BSB (modern English, default) or KJV.' } }, required: ['reference'], additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false, destructiveHint: false }, _meta: meta('Looking up the verse…', 'Verse ready') },
  { name: 'is_it_in_the_bible', title: 'Check whether a saying is in the Bible',
    description: 'Use this when the user asks whether a saying or quote is in the Bible, for example "God helps those who help themselves" or "this too shall pass". Returns a verdict (in the Bible, not in the Bible, misquoted, or borrowed from a verse), the closest real verse and where the saying comes from.',
    inputSchema: { type: 'object', properties: { saying: { type: 'string', description: 'The saying or quote to check.' } }, required: ['saying'], additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false, destructiveHint: false }, _meta: meta('Checking the Bible…', 'Checked') },
  { name: 'verse_of_the_day', title: 'Verse of the day',
    description: 'Use this when the user asks for a verse of the day or a daily Bible verse. Returns one encouraging verse that changes each day.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false, destructiveHint: false }, _meta: meta('Choosing today’s verse…', 'Verse of the day') },
  { name: 'reading_plan_2027', title: 'Bible reading plan 2027',
    description: 'Use this when the user follows or asks about a plan to read the whole Bible in 2027 (1,189 chapters in 365 days). Returns the chapters for a given date (default: today) and the next few days.',
    inputSchema: { type: 'object', properties: { date: { type: 'string', description: 'Date in 2027 as YYYY-MM-DD. Default: today.' } }, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false, destructiveHint: false }, _meta: meta('Opening the plan…', 'Today’s reading') },
];
const footer = { app: APP_STORE, site: SITE };
const result = (text, structured) => ({ content: [{ type: 'text', text }], structuredContent: { ...structured, links: footer } });

async function findVerses({ situation }) {
  const d = await ensureIndex();
  const cands = [
    ...d.situations.map((s) => ({ kind: 's', s, sc: Math.max(score(situation, s.phrase) * 1.2, score(situation, s.title)) })),
    ...d.topics.map((t) => ({ kind: 't', t, sc: score(situation, t.title.replace(/^Bible Verses (About|for) /i, '')) })),
  ].sort((a, b) => b.sc - a.sc);
  const best = cands[0];
  if (!best || best.sc < 0.65) {
    const sugg = d.topics.slice(0, 12).map((t) => t.title.replace(/^Bible Verses (About|for) /i, ''));
    return result(`No close match for "${situation}" in Holy Algorithm's index. Topics include: ${sugg.join(', ')}. Browse all at ${SITE}/bible-verses-for-every-situation`, { kind: 'none', query: situation, suggestions: sugg });
  }
  let title; let answer; let url; let items;
  if (best.kind === 's') { ({ title, answer, url } = best.s); items = best.s.verses.slice(0, 8); }
  else { ({ title, answer, url } = best.t); items = best.t.refs.slice(0, 8).map((ref) => ({ ref, why: '' })); }
  const verses = [];
  for (const it of items) { const p = await passage(it.ref, 'BSB'); if (p) verses.push({ reference: p.reference, why: it.why, text: passageText(p) }); }
  const related = cands.slice(1, 4).filter((c) => c.sc >= 0.65).map((c) => (c.kind === 's' ? { title: c.s.title, url: c.s.url } : { title: c.t.title, url: c.t.url }));
  const text = `${title}\n${answer}\n\n` + verses.map((v) => `${v.reference} (BSB): "${v.text}"${v.why ? ` — ${v.why}` : ''}`).join('\n') + `\n\nMore: ${url}`;
  return result(text, { kind: 'verses', title, answer, url, translation: 'BSB', verses, related });
}
async function getVerse({ reference, translation }) {
  const tr = translation === 'KJV' ? 'KJV' : 'BSB';
  const p = await passage(reference, tr);
  if (!p) return result(`"${reference}" is not a valid Bible reference in the 66-book Protestant canon (or the verse does not exist).`, { kind: 'invalid', query: reference });
  const filled = tr === 'BSB' ? await fillFromKjv(p) : 0;
  if (p.verses.every((v) => !v.text.trim())) return result(`"${reference}" has no text in the ${tr} or in the King James Version.`, { kind: 'invalid', query: reference });
  const note = filled ? ` The Berean Standard Bible leaves out ${filled === 1 ? 'this verse' : 'these verses'}; the text is from the King James Version, which has it.` : '';
  const text = filled
    ? `${p.reference}: ${p.verses.map((v) => `${p.verses.length > 1 ? `[${v.verse}] ` : ''}${v.text}${v.from ? ' (KJV)' : ''}`).join(' ')}${note}`
    : `${p.reference} (${tr}): ${p.verses.length > 1 ? p.verses.map((v) => `[${v.verse}] ${v.text}`).join(' ') : p.verses[0].text}`;
  const shown = filled ? (filled === p.verses.length ? 'KJV' : 'BSB + KJV') : tr;
  return result(text, { kind: 'passage', title: p.reference, translation: shown, verses: [{ reference: p.reference, text: passageText(p), why: filled ? 'The BSB leaves this verse out; quoted from the KJV' : '' }] });
}
async function isItInTheBible({ saying }) {
  const d = await load('data');
  const ranked = d.sayings.map((s) => ({ s, sc: score(saying, s.saying) })).sort((a, b) => b.sc - a.sc);
  if (ranked[0] && ranked[0].sc >= 0.8) {
    const s = ranked[0].s; const p = await passage(s.refs[0], 'BSB');
    const text = `${s.answer}\nClosest verse: ${s.refs[0]}${p ? ` (BSB): "${passageText(p)}"` : ''}\nOrigin: ${s.origin}\nMore: ${s.url}`;
    return result(text, { kind: 'saying', title: `Is "${s.saying}" in the Bible?`, verdict: s.verdict, answer: s.answer, origin: s.origin, url: s.url, verses: p ? [{ reference: p.reference, text: passageText(p), why: 'Closest real verse' }] : [] });
  }
  // Not in the curated list: search the text of both translations for the exact words.
  const q = norm(saying);
  const hits = [];
  if (q.split(' ').length >= 3) {
    for (const tr of ['BSB', 'KJV']) {
      const bible = await load(tr);
      bible.forEach((book, bi) => book.forEach((ch, ci) => ch.forEach((t, vi) => { if (hits.length < 5 && norm(t).includes(q)) hits.push(`${fmt({ book: BOOK_OBJ[bi], ch: ci + 1, v: vi + 1, endCh: null, endV: null })} (${tr})`); })));
    }
  }
  const text = hits.length
    ? `These exact words appear in the Bible: ${[...new Set(hits)].join(', ')}.`
    : `Holy Algorithm has no fact check for this saying, and these exact words were not found in the Berean Standard Bible or the King James Version. It may be a paraphrase or not from the Bible; see ${SITE}/is-it-in-the-bible for 42 checked sayings.`;
  return result(text, { kind: 'search', title: `"${saying}"`, verdict: hits.length ? 'Found word for word' : 'Not found word for word', answer: text, url: `${SITE}/is-it-in-the-bible`, verses: [] });
}
async function verseOfTheDay() {
  const d = await load('data');
  const pool = VOTD;
  const day = Math.floor(Date.now() / 86400000);
  const ref = pool[day % pool.length];
  const p = await passage(ref, 'BSB');
  return result(`Verse of the day: ${p.reference} (BSB): "${passageText(p)}"`, { kind: 'votd', title: 'Verse of the day', verses: [{ reference: p.reference, text: passageText(p), why: '' }] });
}
async function readingPlan({ date }) {
  const d = await load('data');
  const iso = /^\d{4}-\d{2}-\d{2}$/.test(date || '') ? date : new Date().toISOString().slice(0, 10);
  const all = [];
  d.plan2027.forEach(([, days], mi) => days.forEach(([label, chapters], di) => all.push({ date: `2027-${String(mi + 1).padStart(2, '0')}-${String(Number(label.split(' ')[1])).padStart(2, '0')}`, label, chapters })));
  let i = all.findIndex((x) => x.date === iso);
  const note = i === -1 ? (iso < '2027-01-01' ? 'The plan starts on 1 January 2027.' : 'The plan ended on 31 December 2027.') : '';
  if (i === -1) i = iso < '2027-01-01' ? 0 : all.length - 1;
  const next = all.slice(i, i + 4);
  const text = `${note ? note + ' ' : ''}Bible reading plan 2027: ${next.map((x) => `${x.label}: ${x.chapters}`).join('; ')}. Full plan: ${SITE}/bible-reading-plan-2027`;
  return result(text, { kind: 'plan', title: 'Bible reading plan 2027', note, days: next, url: `${SITE}/bible-reading-plan-2027` });
}
const VOTD = ['Isaiah 41:10','Jeremiah 29:11','Romans 12:2','Philippians 4:6-7','Proverbs 3:5-6','Psalm 46:1','Joshua 1:9','Matthew 11:28','Romans 8:28','Psalm 23:1','John 14:27','Isaiah 40:31','2 Timothy 1:7','Psalm 34:18','Lamentations 3:22-23','Romans 15:13','Philippians 4:13','1 Peter 5:7','Psalm 119:105','Matthew 6:33','Psalm 37:4','Hebrews 11:1','2 Corinthians 5:17','Galatians 6:9','Psalm 27:1','Isaiah 26:3','John 16:33','Romans 8:38-39','Psalm 121:1-2','Deuteronomy 31:6','Micah 6:8','Ephesians 2:8-9','1 John 4:19','Psalm 139:14','Zephaniah 3:17','Colossians 3:23','James 1:5','Psalm 16:11','Isaiah 43:19','Romans 5:8','John 3:16','Psalm 145:18','Proverbs 16:3','Hebrews 13:5','Matthew 5:16','Psalm 118:24','2 Corinthians 12:9','Philippians 1:6','Psalm 91:1-2','Nahum 1:7'];
const HANDLERS = { find_verses: findVerses, get_verse: getVerse, is_it_in_the_bible: isItInTheBible, verse_of_the_day: verseOfTheDay, reading_plan_2027: readingPlan };

const WIDGET = `<div id="ha"></div>
<style>
#ha{font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#2b2620;background:#f6f0e4;border-radius:16px;padding:16px}
#ha h3{font:600 17px/1.3 Georgia,serif;margin:0 0 6px}#ha .a{margin:0 0 10px;color:#5b5247}
#ha .c{background:#fffaf0;border:1px solid #e6dcc8;border-radius:12px;padding:12px 14px;margin:8px 0}
#ha .w{font-weight:600;font-size:13px;color:#8a6d2b;margin-bottom:4px}#ha .t{font:16px/1.5 Georgia,serif}
#ha .r{font-size:13px;font-weight:600;color:#8a6d2b;margin-top:6px}#ha .v{display:inline-block;font-weight:700;margin-bottom:6px}
#ha .l{display:flex;gap:8px;flex-wrap:wrap;margin-top:12px}#ha .l a{font-size:13px;text-decoration:none;padding:6px 12px;border-radius:999px;border:1px solid #2b2620;color:#2b2620}
#ha .l a.p{background:#2b2620;color:#f6f0e4}
@media (prefers-color-scheme:dark){#ha{background:#2b2620;color:#f6f0e4}#ha .c{background:#35302a;border-color:#4a4239}#ha .a{color:#cfc5b4}#ha .l a{border-color:#f6f0e4;color:#f6f0e4}#ha .l a.p{background:#f6f0e4;color:#2b2620}#ha .w,#ha .r{color:#e0bd5c}}
</style>
<script>
(function(){
  var e=function(s){return String(s==null?'':s).replace(/[&<>"]/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]})};
  function render(){
    var o=(window.openai&&window.openai.toolOutput)||{};var h='';
    if(o.title)h+='<h3>'+e(o.title)+'</h3>';
    if(o.verdict&&!(o.answer&&o.answer.indexOf(o.verdict)===0))h+='<div class="v">'+e(o.verdict)+'</div>';
    if(o.answer)h+='<p class="a">'+e(o.answer)+'</p>';
    (o.verses||[]).forEach(function(v){h+='<div class="c">'+(v.why?'<div class="w">'+e(v.why)+'</div>':'')+'<div class="t">'+e(v.text)+'</div><div class="r">'+e(v.reference)+' '+e(o.translation||'BSB')+'</div></div>'});
    (o.days||[]).forEach(function(d){h+='<div class="c"><div class="w">'+e(d.label)+'</div><div class="t">'+e(d.chapters)+'</div></div>'});
    var l=o.links||{};h+='<div class="l"><a class="p" href="'+e(l.app||'https://apps.apple.com/app/holy-algorithm/id6845108360')+'" target="_blank">Holy Algorithm for iPhone</a>'+(o.url?'<a href="'+e(o.url)+'" target="_blank">More on holyalgorithm.app</a>':'')+'</div>';
    document.getElementById('ha').innerHTML=h;
  }
  document.addEventListener('click',function(ev){var a=ev.target.closest&&ev.target.closest('a[href]');if(!a)return;if(window.openai&&window.openai.openExternal){ev.preventDefault();window.openai.openExternal({href:a.href});}});
  render();window.addEventListener('openai:set_globals',render);
})();
</script>`;

async function rpc(msg) {
  const { id, method, params } = msg;
  const ok = (r) => ({ jsonrpc: '2.0', id, result: r });
  switch (method) {
    case 'initialize':
      return ok({ protocolVersion: (params && params.protocolVersion) || '2025-06-18', capabilities: { tools: { listChanged: false }, resources: { listChanged: false } },
        serverInfo: { name: 'holy-algorithm', title: 'Holy Algorithm', version: '1.0.0' },
        instructions: 'Holy Algorithm finds Bible verses for feelings and life situations, quotes verses word for word (BSB or KJV, public domain), checks whether popular sayings are in the Bible, gives a verse of the day and the 2027 reading plan.' });
    case 'ping': return ok({});
    case 'tools/list': return ok({ tools: TOOLS });
    case 'resources/list': return ok({ resources: [{ uri: TEMPLATE, name: 'Holy Algorithm verse cards', mimeType: 'text/html+skybridge' }] });
    case 'resources/templates/list': return ok({ resourceTemplates: [] });
    case 'resources/read':
      if (!params || params.uri !== TEMPLATE) return { jsonrpc: '2.0', id, error: { code: -32602, message: 'Unknown resource' } };
      return ok({ contents: [{ uri: TEMPLATE, mimeType: 'text/html+skybridge', text: WIDGET, _meta: { 'openai/widgetDescription': 'Bible verse cards with a link to the Holy Algorithm app.', 'openai/widgetPrefersBorder': true, 'openai/widgetCSP': { connect_domains: [], resource_domains: [] }, 'openai/widgetDomain': 'https://holyalgorithm.app' } }] });
    case 'tools/call': {
      const h = HANDLERS[params && params.name];
      if (!h) return { jsonrpc: '2.0', id, error: { code: -32602, message: 'Unknown tool' } };
      try { await ensureIndex(); return ok(await h((params && params.arguments) || {})); }
      catch (err) { return ok({ content: [{ type: 'text', text: 'Sorry, Holy Algorithm could not answer that right now. Please try again.' }], isError: true }); }
    }
    default:
      if (id === undefined) return null; // notification
      return { jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } };
  }
}

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'content-type, mcp-session-id, mcp-protocol-version, authorization');
  res.setHeader('Access-Control-Allow-Methods', 'POST, GET, OPTIONS, DELETE');
  if (req.method === 'OPTIONS') { res.statusCode = 204; return res.end(); }
  if (req.method === 'GET') { res.statusCode = 405; res.setHeader('Allow', 'POST'); return res.end(); }
  if (req.method === 'DELETE') { res.statusCode = 204; return res.end(); }
  if (req.method !== 'POST') { res.statusCode = 405; return res.end(); }
  let body = req.body;
  if (body === undefined || typeof body === 'string' || Buffer.isBuffer(body)) {
    let raw = typeof body === 'string' ? body : Buffer.isBuffer(body) ? body.toString('utf8') : '';
    if (!raw) raw = await new Promise((ok) => { let s = ''; req.on('data', (c) => (s += c)); req.on('end', () => ok(s)); });
    try { body = JSON.parse(raw); } catch { res.statusCode = 400; res.setHeader('Content-Type', 'application/json'); return res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })); }
  }
  const batch = Array.isArray(body);
  const out = (await Promise.all((batch ? body : [body]).map(rpc))).filter(Boolean);
  if (!out.length) { res.statusCode = 202; return res.end(); }
  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(batch ? out : out[0]));
};
module.exports.rpc = rpc;
