
const $=id=>document.getElementById(id);let selected='ST',seq=0,lastRows=[];
function el(tag,cls,text){const x=document.createElement(tag);if(cls)x.className=cls;if(text!==undefined)x.textContent=text;return x}
async function req(url,opts){const r=await fetch(url,{cache:'no-store',...opts});let d;try{d=await r.json()}catch{throw Error('서버 응답 오류 '+r.status)}if(!r.ok)throw Error(typeof d.detail==='string'?d.detail:'요청 실패 '+r.status);return d}
for(const p of ['ST','CF','CAM','CM','CDM','LM','RM','CB','LB','RB','GK','ALL']){const b=el('button','pos'+(p===selected?' active':''),p==='ALL'?'전체':p);b.onclick=()=>{selected=p;document.querySelectorAll('.pos').forEach(x=>x.classList.toggle('active',x===b));loadRank()};$('positions').append(b)}
for(const i of ['team','budget','rank','grade','formation','snapshot'])$(i).onchange=()=>{loadRank();loadMeta()};
async function loadStatus(){try{const d=await req('/api/status');$('registered').textContent=d.registered.toLocaleString();$('valid').textContent=d.valid_lineups.toLocaleString();$('quota').textContent=d.api_calls+'/'+d.api_limit;$('auto').textContent=d.automatic?'ON':'OFF';$('live').textContent=d.running?'수집 진행 중':d.configured?'API 키 설정됨':'API 키 미설정';$('status').textContent='마지막 성공: '+(d.last_collected?new Date(d.last_collected).toLocaleString('ko-KR'):'없음')+' · 마지막 시도: '+(d.last_attempt?new Date(d.last_attempt).toLocaleString('ko-KR'):'없음')+' · '+(d.last_message||'수집 대기 중')+(d.progress?' · '+d.progress.processed+'/'+d.progress.total+'명 처리 (성공 '+d.progress.success+' / 실패 '+d.progress.failed+')':'');$('collect').disabled=d.running;$('forceCollect').disabled=d.running;let prev=$('team').value;$('team').replaceChildren(new Option('전체',''),...d.teams.map(x=>new Option(x,x)));$('team').value=d.teams.includes(prev)?prev:'';let f=$('formation').value;const forms=d.formations||[];$('formation').replaceChildren(new Option('전체',''),...forms.map(x=>new Option(x,x)));$('formation').value=forms.includes(f)?f:'';$('freshness').textContent='최근 24시간 공식 순위 등록 '+(d.fresh_ranked??'—')+'명 · 유효 경기 확보 '+(d.fresh_ranked_lineups??'—')+'명 · 마지막 랭킹 원본 '+(d.latest_snapshot?new Date(d.latest_snapshot).toLocaleString('ko-KR',{timeZone:'Asia/Seoul'}):'없음')+(d.season_warning?' · '+d.season_warning:'');$('coverageStamp').textContent=d.coverage_snapshot?'공식 순위 기준 '+formatStamp(d.coverage_snapshot)+' KST':'최근 7일 내 순위표 없음';renderCoverage(d.coverage);return d}catch(e){$('status').textContent=e.message}}
function safeImage(url){try{const u=new URL(url);return u.protocol==='https:'&&(u.hostname==='open.api.nexon.com'||u.hostname==='ssl.nexon.com'||u.hostname.endsWith('.nexoncdn.co.kr')||u.hostname.endsWith('.nexon.com'))?u.href:''}catch{return ''}}
function renderCoverage(rows){const root=$('coverage');root.replaceChildren();if(!Array.isArray(rows)){root.textContent='서버 버전 확인 필요';return}for(const r of rows){const row=el('div','coverage-line');row.append(el('strong','',r.target.toLocaleString()+'위'));const detail=el('div');detail.append(el('div','coverage-label',`등록 ${r.registered.toLocaleString()} / 경기 확보 ${r.valid.toLocaleString()} / 목표 ${r.target.toLocaleString()}`));const bar=el('div','bar'),fill=el('i');fill.style.width=Math.min(100,r.valid/r.target*100)+'%';bar.append(fill);detail.append(bar);row.append(detail);root.append(row)}}
function formatStamp(value){return new Date(value).toLocaleString('ko-KR',{timeZone:'Asia/Seoul'})}
function shortSeason(s){return String(s||'미확인').split(' (')[0]}
// Remember missing action portraits briefly so other views can use the fallback immediately.
const fallbackUntil = new Map();
function playerPortrait(row, index) {
  const primary = safeImage(row.player_image);
  const fallback = safeImage(row.player_image_fallback);
  const placeholder = () => el('div', 'face face-placeholder');
  const source = primary && !(fallbackUntil.get(primary) > Date.now()) ? primary : fallback;
  if (!source) return placeholder();
  const image = el('img', 'face');
  image.alt = '';
  image.width = image.height = 56;
  image.referrerPolicy = 'no-referrer';
  image.loading = index < 5 ? 'eager' : 'lazy';
  image.fetchPriority = index < 2 ? 'high' : 'auto';
  image.decoding = 'async';
  image.onerror = () => {
    if (image.src === primary && fallback && fallback !== primary) {
      if (fallbackUntil.size >= 512) fallbackUntil.delete(fallbackUntil.keys().next().value);
      fallbackUntil.set(primary, Date.now() + 300000);
      image.src = fallback;
    } else {
      image.replaceWith(placeholder());
    }
  };
  image.src = source;
  return image;
}
function renderRows(){const root=$('results');root.replaceChildren();root.className='';const term=$('search').value.trim().toLocaleLowerCase();const matches=lastRows.map((r,i)=>({r,i})).filter(({r})=>(r.name+' '+r.season).toLocaleLowerCase().includes(term) && (!$('seasonChoice').value || r.season===$('seasonChoice').value) && (!$('gradeChoice').value || r.grade===Number($('gradeChoice').value)));if(!matches.length){root.className='empty';root.textContent=lastRows.length?'검색 결과가 없습니다.':'조건에 맞는 실제 수집 데이터가 없습니다.';return}matches.forEach(({r,i},visibleIndex)=>{const row=el('div','player');row.append(el('div','rank',r.rank??i+1));const identity=el('div','identity');identity.append(playerPortrait(r, visibleIndex));const a=el('div');const name=el('div','name',r.name);if(r.grade)name.append(el('span','grade-tag','+'+r.grade));a.append(name);const info=el('small');const icon=safeImage(r.season_image);if(icon){const im=el('img','season-img');im.src=icon;im.alt=shortSeason(r.season);im.loading='lazy';im.referrerPolicy='no-referrer';im.onerror=()=>im.replaceWith(document.createTextNode(shortSeason(r.season)+' · '));info.append(im)}info.append(document.createTextNode((icon?'':shortSeason(r.season)+' · ')+r.count+'회'));a.append(info);if(!r.grade&&Array.isArray(r.modal_grades)&&r.modal_grades.length){const modes=r.modal_grades;const sub=el('small','subgrade','최빈 강화 '+modes.map(g=>'+'+g).join(' / '));if(r.grade_distribution)sub.title=r.grade_distribution.map(x=>'+'+x.grade+': '+x.count+'회').join(', ');a.append(sub)}identity.append(a);row.append(identity);const bar=el('div','bar'),fill=el('i');fill.style.width=r.pick_rate+'%';bar.append(fill);row.append(bar,el('div','pct',r.pick_rate.toFixed(1)+'%'));root.append(row)})}
$('search').oninput=renderRows;
async function loadRank(){const id=++seq;try{let [min,max]=$('budget').value.split(',');let rank=$('rank').value;const d=await req('/api/rankings?'+new URLSearchParams({team:$('team').value,min_bp:min,max_bp:max,position:selected,by_grade:$('grade').value,max_rank:rank==='10000-ranked'?'10000':rank,ranked_only:rank==='10000-ranked',formation:$('formation').value,snapshot_days:$('snapshot').value}));if(id!==seq)return;$('sample').textContent=`필터 대상 ${d.squads}스쿼드 · 포지션 표본 ${d.position_squads??d.squads}스쿼드 · 출전 슬롯 ${d.slots}개`+(d.warning?' · '+d.warning:'')+(d.snapshot_at?' · 공식 순위 '+formatStamp(d.snapshot_at):d.snapshot_from?' · 구단주 정보 '+formatStamp(d.snapshot_from)+(d.snapshot_to!==d.snapshot_from?' ~ '+formatStamp(d.snapshot_to):''):'');lastRows=d.rows;
for(const [control,field] of [['seasonChoice','season'],['gradeChoice','grade']]){
 const selector=$(control), previous=selector.value;
 const choices=[...new Set(lastRows.map(row=>row[field]).filter(Boolean))];
 selector.replaceChildren(new Option('전체',''),...choices.map(value=>new Option(String(value),value)));
 selector.value=choices.some(value=>String(value)===previous)?previous:'';
 selector.disabled=field==='grade' && $('grade').value!=='true';
 selector.onchange=renderRows;
}
renderRows()}catch(e){if(id===seq){lastRows=[];$('results').className='empty error';$('results').textContent=e.message}}}
let metaSeq=0;
async function loadMeta(){const id=++metaSeq;try{const [min,max]=$('budget').value.split(',');const rank=$('rank').value;const d=await req('/api/meta-summary?'+new URLSearchParams({min_bp:min,max_bp:max,max_rank:rank==='10000-ranked'?'10000':rank,snapshot_days:$('snapshot').value}));if(id!==metaSeq)return;$('metaSample').textContent=`표본 ${d.sample}명 · 기준 ${d.snapshot_at?new Date(d.snapshot_at).toLocaleString('ko-KR',{timeZone:'Asia/Seoul'}):'없음'}`+(d.ambiguous_ranks?` · 중복 순위 ${d.ambiguous_ranks}개 제외`:'')+(d.sample<30?' · 소표본 참고용':'');for(const [key,rows] of [['metaTeams',d.teams],['metaForms',d.formations]]){const root=$(key);root.replaceChildren();if(!rows.length){root.textContent='조건에 맞는 데이터 없음';continue}for(const r of rows.slice(0,10)){const item=el('div','meta-line');const bar=el('div','bar'),fill=el('i');fill.style.width=r.rate+'%';bar.append(fill);item.append(el('span','',r.name),bar,el('span','pct',`${r.count}명 · ${r.rate.toFixed(1)}%`));root.append(item)}}}catch(e){if(id===metaSeq){$('metaSample').textContent='메타 분석: '+e.message;$('metaTeams').replaceChildren();$('metaForms').replaceChildren()}}}
async function refresh(){await loadStatus();await showPage()}$('refresh').onclick=refresh;
$('file').onchange=async()=>{const f=$('file').files[0];if(f)$('csv').value=await f.text()};
async function admin(url,body){const msg=$('adminmsg');msg.textContent='요청 중';try{const d=await req(url,{method:body?'POST':'GET',headers:{'Authorization':'Bearer '+$('token').value,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});msg.textContent=JSON.stringify(d,null,2);await refresh()}catch(e){msg.textContent=e.message}}
$('archiveImport').onclick=async()=>{const files=[...$('archives').files];if(!files.length){$('adminmsg').textContent='파일을 선택하세요';return}const b=$('archiveImport');b.disabled=true;let log=[];try{for(const f of files){try{const d=await req('/api/admin/import-archive',{method:'POST',headers:{'Authorization':'Bearer '+$('token').value,'Content-Type':'application/octet-stream'},body:f});log.push(f.name+': '+d.imported+'/'+d.parsed+'명 등록')}catch(e){log.push(f.name+': '+e.message)}$('adminmsg').textContent=log.join('\n')}await refresh()}finally{b.disabled=false}};
$('import').onclick=()=>admin('/api/admin/import',{csv_text:$('csv').value});$('collect').onclick=()=>admin('/api/admin/collect',{limit:Number($('limit').value)});$('forceCollect').onclick=()=>admin('/api/admin/collect',{limit:Number($('limit').value),force:true});$('errors').onclick=()=>admin('/api/admin/errors');
