const pages = [...document.querySelectorAll('article[id^=page-]')];
let generation = 0;
let homePlayersRenderedAt = 0;
let leadingPlayer = null;
function updatePlayerInsight() {
  const root = $('homeSummary');
  root.querySelector('.player-insight')?.remove();
  if (!leadingPlayer) return;
  const item = el('div','insight player-insight');
  item.append(el('small','','전체 유효 스쿼드 · 선발 채택률 1위'),
    el('strong','',leadingPlayer.name+' · '+leadingPlayer.rate.toFixed(1)+'%'));
  root.append(item);
}
function route() {
  const key = location.hash.slice(1);
  return pages.some(page => page.id === 'page-' + key) ? key : 'home';
}
function message(id, text) { $(id).textContent = text; }
function playerLink(team, budget, player) {
  $('team').value = team;
  $('budget').value = budget;
  $('search').value = player;
  $('formation').value = '';
  $('rank').value = '10000';
  $('grade').value = 'false';
  selected = 'ALL';
  document.querySelectorAll('.pos').forEach(button => button.classList.toggle('active', button.textContent === '전체'));
}
function usageRows(target, rows, team, budget = '0,0', links = true) {
  const root = $(target);
  root.replaceChildren();
  let previous, rank;
  rows.forEach((item, index) => {
    if (previous !== item.count) rank = index + 1;
    previous = item.count;
    const line = el(team && links ? 'a' : 'div', team ? 'entry team-entry' : 'entry');
    if (team && links) {
      line.href = '#players';
      line.onclick = () => playerLink(item.name, budget, '');
    }
    const title = el('div', '', item.name);
    const bar = el('div','bar'), fill = el('i');
    fill.style.width = (target === 'homeTeams' && rows[0].count ? 100 * item.count / rows[0].count : item.rate) + '%';
    bar.append(fill);
    title.append(bar);
    const rate = el('strong','', item.rate.toFixed(1) + '%');
    rate.append(el('small','',item.count.toLocaleString() + '명'));
    line.append(el('b','num',rank));
    if (team) {
      const badge = el('span','badge');
      const code = teamBadges[item.name];
      if (typeof code === 'string') {
        const image = el('img'); image.alt=''; image.width=image.height=36;
        image.loading = index<5 ? 'eager' : 'lazy';
        image.onerror=()=>image.remove();
        image.src='https://fco.dn.nexoncdn.co.kr/live/externalAssets/common/'+
          (code[0]==='n'?'countries/largeflags/f_':'crests/light/medium/l')+code.slice(1)+'.png';
        badge.append(image);
      }
      line.append(badge);
    }
    line.append(title,rate);
    root.append(line);
  });
  if (!rows.length) root.textContent = '해당 조건의 랭킹 자료가 없습니다.';
}
// Representative roles, ordered from attack to goal. The ranking source
// supplies the shape, not a manager's custom coordinates.
const tacticalRoles = {
  '4-2-2-2': ['LS RS','LAM RAM','LDM RDM','LB LCB RCB RB','GK'],
  '4-2-2-1-1': ['ST','CF','LM RM','LDM RDM','LB LCB RCB RB','GK'],
  '4-2-3-1': ['ST','LAM CAM RAM','LDM RDM','LB LCB RCB RB','GK'],
  '4-1-4-1': ['ST','LM LCM RCM RM','CDM','LB LCB RCB RB','GK'],
  '4-3-3': ['LW ST RW','LCM CM RCM','LB LCB RCB RB','GK'],
  '4-4-2': ['LS RS','LM LCM RCM RM','LB LCB RCB RB','GK']
};
function drawTactics(shape) {
  const roles = tacticalRoles[shape];
  const pitch = el('div','tactics-pitch');
  const lines = roles || shape.split('-').reverse().map(Number).concat(1);
  if (!roles && (!lines.every(n=>Number.isInteger(n) && n>=1 && n<=6) ||
      lines.reduce((sum,n)=>sum+n,0)!==11)) return null;
  pitch.setAttribute('role','img');
  pitch.setAttribute('aria-label', shape+' '+(roles ? '대표 배치: '+roles.join(', ') : '라인별 인원 대형도'));
  for (const side of ['top','bottom']) {
    const box = el('span','penalty penalty-'+side);
    box.append(el('span','goal-area'));
    pitch.append(box);
  }
  pitch.append(el('span','center-ring'));
  lines.forEach((line,i)=>{
    const row = el('div','tactics-line');
    row.style.top=(9+82*i/(lines.length-1))+'%';
    const labels = roles ? line.split(' ') : Array(line).fill(i===lines.length-1?'GK':'');
    for(const label of labels) row.append(el('span',label?'role-tag':'shape-dot',label));
    pitch.append(row);
  });
  return pitch;
}
function formationCard(forms) {
  const root = $('homeForms');
  root.replaceChildren();
  if (!forms.length) { root.textContent='포메이션 자료가 없습니다.'; return; }
  const form=forms[0], wrap=el('div','tactics-layout');
  const board=drawTactics(form.name);
  if(board) {
    const figure=el('figure','tactics-figure');
    figure.append(board,el('figcaption','',tacticalRoles[form.name]?'대표 포지션 배치':'라인별 인원 배치'));
    wrap.append(figure);
  }
  const stats=el('div','tactics-stats');
  stats.append(el('strong','shape-name',form.name),el('small','','사용률'),
    el('b','shape-rate',form.rate.toFixed(1)+'%'),el('span','shape-count',form.count.toLocaleString()+'명 사용'));
  wrap.append(stats);root.append(wrap);
  for(const [i,r] of forms.slice(1,3).entries()) {
    const line=el('div','shape-runner');
    const rank=r.count===form.count?1:i===1 && r.count===forms[1].count?2:i+2;
    line.append(el('small','',rank+'위'),el('strong','',r.name),el('span','',r.rate.toFixed(1)+'%'));
    root.append(line);
  }
}
async function showPage() {
  const id = ++generation, key = route();
  pages.forEach(page => page.hidden = page.id !== 'page-' + key);
  document.querySelectorAll('nav a').forEach(link => {
    const active = link.hash === '#'+key || (link.closest('.bottom') && link.hash === '#more' && ['admin','data','formations'].includes(key));
    if (active) link.setAttribute('aria-current','page'); else link.removeAttribute('aria-current');
  });
  if (key === 'players') return loadRank();
  if (key === 'meta') return loadMeta();
  if (!['home','teams','formations'].includes(key)) return;
  const budget = key === 'teams' ? $('teamBudget').value : '0,0';
  const [min,max] = budget.split(',');
  const groups = async () => {
    const targets = key === 'home' ? ['homeTeams','homeForms','homeSummary'] : [key === 'teams' ? 'teamsList' : 'formsList'];
    try {
      const d = await req('/api/meta-summary?'+new URLSearchParams({min_bp:min,max_bp:max,snapshot_days:7,include_older:true}));
      const officialBasis = d.snapshot_at
        ? (d.historical?'지난 공식 순위표 · ':'공식 순위표 · ')+formatStamp(d.snapshot_at)+' KST · '+d.sample.toLocaleString()+'명'
        : '등록된 공식 순위표 없음';
      let forms = d.formations;
      let formationBasis = officialBasis;
      let matchBased = false;
      if (key !== 'teams' && (!d.snapshot_at || d.historical)) {
        const current = await req('/api/match-formations').catch(()=>null);
        if (current?.formations.length) {
          forms = current.formations;
          matchBased = true;
          formationBasis = '최근 7일 경기 · 선발 포지션 추정 · '+current.sample.toLocaleString()+'명 중 미분류 '+current.unclassified.toLocaleString()+'명 · 마지막 경기 '+formatStamp(current.latest_match)+' KST';
        }
      }
      if (id !== generation) return;
      if (key === 'teams' || key === 'formations') {
        const teams = key === 'teams';
        const target = teams ? 'teamsList' : 'formsList';
        usageRows(target,teams ? d.teams : forms,teams,budget,!d.historical);
        $(target).prepend(el('p','note',teams?officialBasis:formationBasis));
        return;
      }
      usageRows('homeTeams',d.teams.slice(0,5),true,'0,0',!d.historical);
      $('homeTeams').prepend(el('p','note',officialBasis+' · 막대 길이는 1위 대비'));
      formationCard(forms);
      $('homeForms').append(el('p','note',formationBasis));
      const summary = $('homeSummary');
      summary.replaceChildren();
      const first = d.teams[0], form = forms[0];
      const teamLabel = d.historical?'지난 순위표 팀컬러 1위':'선호 팀컬러';
      const formLabel = matchBased?'최근 경기 포메이션 추정':d.historical?'지난 순위표 포메이션 1위':'선호 포메이션';
      for (const [label,row] of [[teamLabel,first],[formLabel,form]]) {
        if (!row) continue;
        const item=el('div','insight');
        item.append(el('small','',label),el('strong','',row.name+' · '+row.rate.toFixed(1)+'%'));
        summary.append(item);
      }
      updatePlayerInsight();
    } catch (error) { if(id===generation) targets.forEach(target => message(target,error.message)); }
  };
  const players = async () => {
    if (Date.now() - homePlayersRenderedAt < 60000) return;
    try {
      const d = await req('/api/popular-players');
      if (id !== generation) return;
      const root = $('homePlayers');
      root.replaceChildren(el('small','', '모든 시즌 통합 · 최근 7일 유효 구단주 '+d.squads.toLocaleString()+'명 기준'));
      for (const [index,r] of d.rows.slice(0,5).entries()) {
        const link = el('a','entry');
        link.href='#players';
        link.onclick=()=>playerLink('','0,0',r.name);
        const identity=el('div','identity');
        identity.append(playerPortrait(r, index));
        const title=el('strong','',r.name);
        title.append(el('small','','대표 시즌 '+shortSeason(r.season)+' · '+r.count.toLocaleString()+'명 선발'));
        identity.append(title);
        link.append(el('b','num',r.rank),identity,el('strong','',r.rate.toFixed(1)+'%'));
        root.append(link);
      }
      if(d.latest_match) root.append(el('p','note','채택률 · 최근 경기 '+formatStamp(d.latest_match)+' KST · '+d.slots.toLocaleString()+'슬롯'));
      leadingPlayer = d.rows[0];
      updatePlayerInsight();
      homePlayersRenderedAt = Date.now();
      if(!d.rows.length) root.append(el('p','note','유효한 선수 표본이 없습니다.'));
    } catch(error){if(id===generation) message('homePlayers',error.message)}
  };
  await Promise.all([groups(), key === 'home' ? players() : null]);
}
window.addEventListener('hashchange',()=>{window.scrollTo(0,0);showPage()});
$('teamBudget').onchange=showPage;
showPage();
loadStatus();
setInterval(()=>{if(!document.hidden && ['data','admin'].includes(route())) loadStatus()},15000);

setInterval(()=>{
  if(!document.hidden && ['home','teams','formations'].includes(route())) showPage();
},300000);
