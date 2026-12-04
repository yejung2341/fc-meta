const pages = [...document.querySelectorAll('article[id^=page-]')];
let generation = 0;
let homePlayersRenderedAt = 0;
let leadingPlayer = null;
function updatePlayerInsight() {
  const root = $('homeSummary');
  root.querySelector('.player-insight')?.remove();
  if (!leadingPlayer || !root.querySelector('.insight')) return;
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
function usageRows(target, rows, team, budget = '0,0') {
  const root = $(target);
  root.replaceChildren();
  let previous, rank;
  rows.forEach((item, index) => {
    if (previous !== item.count) rank = index + 1;
    previous = item.count;
    const line = el(team ? 'a' : 'div', team ? 'entry team-entry' : 'entry');
    if (team) {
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
function formationCard(forms) {
  const form=forms[0];
  const root = $('homeForms');
  root.replaceChildren();
  if (!form) { root.textContent = '포메이션 자료가 없습니다.'; return; }
  const wrap = el('div','formation');
  const lines = form.name.trim().split(/\s*-\s*/).map(Number);
  if (lines.every(n => n > 0) && lines.reduce((a,b) => a+b,0) === 10) {
    const pitch = el('div','field');
    pitch.setAttribute('aria-label','포메이션 대형도');
    for (const count of [...lines.reverse(),1]) {
      const line = el('div');
      for(let i=0;i<count;i++) line.append(el('i'));
      pitch.append(line);
    }
    wrap.append(pitch);
  }
  const label = el('div');
  label.append(el('b','',form.name),el('p','',form.rate.toFixed(1)+'% · '+form.count+'명'));
  wrap.append(label);
  root.append(wrap);
  for(const [i,r] of forms.slice(1,3).entries()) root.append(el('div','runner',(i+2)+'위　'+r.name+'　·　'+r.rate.toFixed(1)+'%'));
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
      const d = await req('/api/meta-summary?'+new URLSearchParams({min_bp:min,max_bp:max,snapshot_days:7}));
      if (id !== generation) return;
      const basis = d.snapshot_at ? formatStamp(d.snapshot_at)+' KST · 단일 순위표 '+d.sample.toLocaleString()+'명' : '최근 7일 내 공식 순위표 없음';
      if (key === 'teams' || key === 'formations') {
        const teams = key === 'teams';
        const target = teams ? 'teamsList' : 'formsList';
        usageRows(target,teams ? d.teams : d.formations,teams,budget);
        $(target).prepend(el('p','note',basis));
        return;
      }
      usageRows('homeTeams',d.teams.slice(0,5),true);
      $('homeTeams').prepend(el('p','note',basis+' · 막대 길이는 1위 대비'));
      formationCard(d.formations);
      $('homeForms').append(el('p','note',basis));
      const summary = $('homeSummary');
      summary.replaceChildren(el('small','',d.snapshot_at ? formatStamp(d.snapshot_at)+' KST' : '기준 시각 없음'));
      const first = d.teams[0], form = d.formations[0];
      for (const [label,row] of [['선호 팀컬러',first],['선호 포메이션',form]]) {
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
