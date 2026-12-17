
const $=id=>document.getElementById(id);
let selected = 'ST';
let selectedSeason = '';
let availableSeasons = [];
let seq = 0;
let searchTimer;

function el(tag,cls,text){const x=document.createElement(tag);if(cls)x.className=cls;if(text!==undefined)x.textContent=text;return x}
async function req(url,opts){const r=await fetch(url,{cache:'no-store',...opts});let d;try{d=await r.json()}catch{throw Error('서버 응답 오류 '+r.status)}if(!r.ok)throw Error(typeof d.detail==='string'?d.detail:'요청 실패 '+r.status);return d}
const positionLabels = ['ST','CF','CAM','CM','CDM','LM','RM','CB','LB','RB','GK','ALL'];
for (const pos of positionLabels) {
  const button = el('button','pos',pos==='ALL'?'전체':pos);
  button.type = 'button';
  button.dataset.position = pos;
  button.onclick = () => {
    selectPosition(pos);
    loadRank();
  };
  $('positions').append(button);
}

function selectPosition(pos) {
  selected = pos;
  for (const button of $('positions').children) {
    const active = button.dataset.position === pos;
    button.classList.toggle('active',active);
    button.setAttribute('aria-pressed',String(active));
  }
}
selectPosition(selected);

for (const id of ['team','budget','rank','formation','snapshot','gradeChoice']) {
  $(id).onchange = loadRank;
}
$('grade').onchange = () => {
  $('gradeChoice').value = '';
  $('gradeChoice').disabled = $('grade').value !== 'true';
  loadRank();
};
async function loadStatus(){try{const d=await req('/api/status');$('registered').textContent=d.registered.toLocaleString();$('valid').textContent=d.valid_lineups.toLocaleString();$('quota').textContent=d.api_calls+'/'+d.api_limit;$('auto').textContent=d.automatic?'ON':'OFF';$('live').textContent=d.running?'수집 진행 중':d.configured?'API 키 설정됨':'API 키 미설정';$('status').textContent='마지막 성공: '+(d.last_collected?new Date(d.last_collected).toLocaleString('ko-KR'):'없음')+' · 마지막 시도: '+(d.last_attempt?new Date(d.last_attempt).toLocaleString('ko-KR'):'없음')+' · '+(d.last_message||'수집 대기 중')+(d.progress?' · '+d.progress.processed+'/'+d.progress.total+'명 처리 (성공 '+d.progress.success+' / 실패 '+d.progress.failed+')':'');$('collect').disabled=d.running;$('forceCollect').disabled=d.running;let prev=$('team').value;$('team').replaceChildren(new Option('전체',''),...d.teams.map(x=>new Option(x,x)));$('team').value=d.teams.includes(prev)?prev:'';let f=$('formation').value;const forms=d.formations||[];$('formation').replaceChildren(new Option('전체',''),...forms.map(x=>new Option(x,x)));$('formation').value=forms.includes(f)?f:'';$('freshness').textContent='최근 24시간 공식 순위 등록 '+(d.fresh_ranked??'—')+'명 · 유효 경기 확보 '+(d.fresh_ranked_lineups??'—')+'명 · 마지막 랭킹 원본 '+(d.latest_snapshot?new Date(d.latest_snapshot).toLocaleString('ko-KR',{timeZone:'Asia/Seoul'}):'없음')+(d.season_warning?' · '+d.season_warning:'');$('coverageStamp').textContent=d.coverage_snapshot?'공식 순위 기준 '+formatStamp(d.coverage_snapshot)+' KST':'최근 7일 내 순위표 없음';renderCoverage(d.coverage);return d}catch(e){$('status').textContent=e.message}}
function safeImage(url){try{const u=new URL(url);return u.protocol==='https:'&&(u.hostname==='open.api.nexon.com'||u.hostname==='ssl.nexon.com'||u.hostname.endsWith('.nexoncdn.co.kr')||u.hostname.endsWith('.nexon.com'))?u.href:''}catch{return ''}}
function renderCoverage(rows){const root=$('coverage');root.replaceChildren();if(!Array.isArray(rows)){root.textContent='서버 버전 확인 필요';return}for(const r of rows){const row=el('div','coverage-line');row.append(el('strong','',r.target.toLocaleString()+'위'));const detail=el('div');detail.append(el('div','coverage-label',`등록 ${r.registered.toLocaleString()} / 경기 확보 ${r.valid.toLocaleString()} / 목표 ${r.target.toLocaleString()}`));const bar=el('div','bar'),fill=el('i');fill.style.width=Math.min(100,r.valid/r.target*100)+'%';bar.append(fill);detail.append(bar);row.append(detail);root.append(row)}}
function formatStamp(value){return new Date(value).toLocaleString('ko-KR',{timeZone:'Asia/Seoul'})}
function shortSeason(s){return String(s||'미확인').split(' (')[0]}
// Suppress repeat requests for unavailable season portraits for five minutes.
const fallbackUntil = new Map();
function playerPortrait(row, index) {
  const primary = safeImage(row.player_image);
  const placeholder = () => el('div', 'face face-placeholder');
  if (!primary || !Number.isSafeInteger(row.spid) || !primary.endsWith('/playersAction/p'+row.spid+'.png') || fallbackUntil.get(primary) > Date.now()) return placeholder();
  const image = el('img', 'face');
  image.alt = '';
  image.width = image.height = 56;
  image.referrerPolicy = 'no-referrer';
  image.loading = index < 5 ? 'eager' : 'lazy';
  image.fetchPriority = index < 2 ? 'high' : 'auto';
  image.decoding = 'async';
  image.onerror = () => {
    if (fallbackUntil.size >= 512) fallbackUntil.delete(fallbackUntil.keys().next().value);
    fallbackUntil.set(primary, Date.now() + 300000);
    image.replaceWith(placeholder());
  };
  image.src = primary;
  return image;
}
function seasonBadge(name, url) {
  const label = shortSeason(name);
  const icon = safeImage(url);
  const badge = el('span','ranking-season-badge',label);
  badge.title = name;
  if (icon) {
    const image = el('img');
    image.src = icon;
    image.alt = label;
    image.loading = 'lazy';
    image.referrerPolicy = 'no-referrer';
    image.onerror = () => image.replaceWith(document.createTextNode(label));
    badge.replaceChildren(image);
  }
  return badge;
}

function seasonButton(season) {
  const button = el('button','season-filter');
  button.type = 'button';
  const id = season ? String(season.id) : '';
  button.dataset.season = id;
  button.setAttribute('aria-pressed',String(id === selectedSeason));
  button.setAttribute('aria-label',season?.name || '시즌 전체');
  button.append(season ? seasonBadge(season.name,season.image) : document.createTextNode('전체'));
  button.onclick = () => {
    selectedSeason = id;
    loadRank();
  };
  return button;
}

function renderSeasons() {
  const root = $('quickSeasons');
  const previous = document.activeElement;
  const container = [root,$('allSeasons')].find(item=>item.contains(previous));
  const quick = availableSeasons.slice(0,6);
  const active = availableSeasons.find(season=>String(season.id)===selectedSeason);
  if (active && !quick.includes(active)) quick.push(active);
  root.replaceChildren(seasonButton(),...quick.map(seasonButton));
  if (!$('seasonPanel').hidden) {
    const term = $('seasonSearch').value.trim().toLocaleLowerCase();
    const matches = availableSeasons.filter(season=>season.name.toLocaleLowerCase().includes(term));
    $('allSeasons').replaceChildren(...matches.map(seasonButton));
    if (!matches.length) $('allSeasons').textContent = '해당 시즌이 없습니다.';
  }
  if (container) {
    const replacement = [...container.children].find(button=>button.dataset.season===previous.dataset.season);
    replacement?.focus();
  }
}

$('toggleSeasons').onclick = () => {
  const panel = $('seasonPanel');
  panel.hidden = !panel.hidden;
  $('toggleSeasons').setAttribute('aria-expanded',String(!panel.hidden));
  $('toggleSeasons').textContent = panel.hidden ? '시즌 더보기' : '시즌 접기';
  if (!panel.hidden) {
    renderSeasons();
    $('seasonSearch').focus();
  }
};
$('seasonSearch').oninput = renderSeasons;
renderSeasons();

function renderRows(rows) {
  const root = $('results');
  root.replaceChildren();
  root.className = rows.length ? '' : 'empty';
  if (!rows.length) {
    root.textContent = '선택한 조건의 선수 기록이 없습니다.';
    return;
  }
  for (const [index,row] of rows.entries()) {
    const item = el('div','ranking-player ranking-columns');
    const identity = el('div','ranking-identity');
    const uses = row.count.toLocaleString()+'회';
    identity.append(playerPortrait(row,index),el('strong','ranking-player-name',row.name));
    const grade = row.grade ? [row.grade] : row.modal_grades || [];
    const gradeCell = el('div','ranking-grade');
    gradeCell.textContent = grade.length ? grade.map(value=>'+'+value).join(' / ') : '—';
    if (grade.length && !row.grade) {
      gradeCell.title = '최빈 강화 · '+(row.grade_distribution || []).map(x=>'+'+x.grade+' '+x.count+'회').join(', ');
    }
    const rate = el('div','ranking-rate',row.pick_rate.toFixed(1)+'%');
    rate.append(el('small','rank-mobile-uses',uses));
    item.append(
      el('span','ranking-place',row.rank),identity,seasonBadge(row.season,row.season_image),
      gradeCell,el('span','rank-uses',uses),rate
    );
    root.append(item);
  }
}

$('search').oninput = event => {
  clearTimeout(searchTimer);
  if (event.isComposing) return;
  searchTimer = setTimeout(loadRank,250);
};
$('search').addEventListener('compositionend',()=>{
  clearTimeout(searchTimer);
  searchTimer = setTimeout(loadRank,250);
});

async function loadRank() {
  clearTimeout(searchTimer);
  const id = ++seq;
  const [min,max] = $('budget').value.split(',');
  const rank = $('rank').value;
  const byGrade = $('grade').value === 'true';
  const upgrade = byGrade ? $('gradeChoice').value : '';
  const params = new URLSearchParams({
    team:$('team').value,min_bp:min,max_bp:max,position:selected,by_grade:byGrade,
    max_rank:rank==='10000-ranked'?'10000':rank,ranked_only:rank==='10000-ranked',
    formation:$('formation').value,snapshot_days:$('snapshot').value,search:$('search').value.trim()
  });
  if (selectedSeason) params.set('season_id',selectedSeason);
  if (upgrade) params.set('upgrade',upgrade);
  const advanced = [$('team').value,$('budget').value!=='0,0',rank!=='10000',byGrade,
    $('formation').value,$('snapshot').value!=='7',upgrade].filter(Boolean).length;
  $('advancedCount').textContent = advanced || '';
  $('advancedCount').hidden = !advanced;
  $('results').setAttribute('aria-busy','true');
  try {
    const d = await req('/api/rankings?'+params);
    if (id !== seq) return;
    const activeSeason = availableSeasons.find(season=>String(season.id)===selectedSeason);
    availableSeasons = d.seasons || [];
    if (activeSeason && !availableSeasons.some(season=>season.id===activeSeason.id)) {
      availableSeasons.push(activeSeason);
    }
    renderSeasons();
    const upgrades = (d.upgrades || []).map(String);
    if (upgrade && !upgrades.includes(upgrade)) upgrades.push(upgrade);
    $('gradeChoice').replaceChildren(new Option('전체',''),...upgrades.map(value=>new Option('+'+value,value)));
    $('gradeChoice').value = upgrade;
    $('gradeChoice').disabled = !byGrade;
    $('rankGradeHeading').textContent = byGrade ? '강화' : '최빈 강화';
    const sample = d.position_squads ?? d.squads;
    $('sample').textContent = `포지션 표본 ${sample.toLocaleString()} 스쿼드 · ${d.slots.toLocaleString()} 슬롯`+(d.warning?' · '+d.warning:'');
    $('rankingDates').textContent = d.snapshot_at ? '공식 순위 '+formatStamp(d.snapshot_at)
      : d.snapshot_from ? '구단주 정보 '+formatStamp(d.snapshot_from)+(d.snapshot_to!==d.snapshot_from?' ~ '+formatStamp(d.snapshot_to):'') : '';
    renderRows(d.rows);
  } catch (error) {
    if (id !== seq) return;
    $('results').className = 'empty error';
    $('results').textContent = error.message;
  } finally {
    if (id === seq) $('results').setAttribute('aria-busy','false');
  }
}
let metaSeq=0;
async function loadMeta(){const id=++metaSeq;try{const [min,max]=$('budget').value.split(',');const rank=$('rank').value;const d=await req('/api/meta-summary?'+new URLSearchParams({min_bp:min,max_bp:max,max_rank:rank==='10000-ranked'?'10000':rank,snapshot_days:$('snapshot').value,include_older:true}));if(id!==metaSeq)return;$('metaSample').textContent=(d.historical?'지난 공식 순위표 · ':'')+`표본 ${d.sample}명 · 기준 ${d.snapshot_at?new Date(d.snapshot_at).toLocaleString('ko-KR',{timeZone:'Asia/Seoul'}):'없음'}`+(d.ambiguous_ranks?` · 중복 순위 ${d.ambiguous_ranks}개 제외`:'')+(d.sample<30?' · 소표본 참고용':'');for(const [key,rows] of [['metaTeams',d.teams],['metaForms',d.formations]]){const root=$(key);root.replaceChildren();if(!rows.length){root.textContent='조건에 맞는 데이터 없음';continue}for(const r of rows.slice(0,10)){const item=el('div','meta-line');const bar=el('div','bar'),fill=el('i');fill.style.width=r.rate+'%';bar.append(fill);item.append(el('span','',r.name),bar,el('span','pct',`${r.count}명 · ${r.rate.toFixed(1)}%`));root.append(item)}}}catch(e){if(id===metaSeq){$('metaSample').textContent='메타 분석: '+e.message;$('metaTeams').replaceChildren();$('metaForms').replaceChildren()}}}
async function refresh(){await loadStatus();await showPage()}$('refresh').onclick=refresh;
$('file').onchange=async()=>{const f=$('file').files[0];if(f)$('csv').value=await f.text()};
async function admin(url,body){const msg=$('adminmsg');msg.textContent='요청 중';try{const d=await req(url,{method:body?'POST':'GET',headers:{'Authorization':'Bearer '+$('token').value,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});msg.textContent=JSON.stringify(d,null,2);await refresh()}catch(e){msg.textContent=e.message}}
$('archiveImport').onclick=async()=>{const files=[...$('archives').files];if(!files.length){$('adminmsg').textContent='파일을 선택하세요';return}const b=$('archiveImport');b.disabled=true;let log=[];try{for(const f of files){try{const d=await req('/api/admin/import-archive',{method:'POST',headers:{'Authorization':'Bearer '+$('token').value,'Content-Type':'application/octet-stream'},body:f});log.push(f.name+': '+d.imported+'/'+d.parsed+'명 등록')}catch(e){log.push(f.name+': '+e.message)}$('adminmsg').textContent=log.join('\n')}await refresh()}finally{b.disabled=false}};
$('import').onclick=()=>admin('/api/admin/import',{csv_text:$('csv').value});$('collect').onclick=()=>admin('/api/admin/collect',{limit:Number($('limit').value)});$('forceCollect').onclick=()=>admin('/api/admin/collect',{limit:Number($('limit').value),force:true});$('errors').onclick=()=>admin('/api/admin/errors');
