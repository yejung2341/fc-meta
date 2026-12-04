const pages = [...document.querySelectorAll('article[id^=page-]')];
let generation = 0;
let homePlayersRenderedAt = 0;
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
    const line = el(team ? 'a' : 'div', 'entry');
    if (team) {
      line.href = '#players';
      line.onclick = () => playerLink(item.name, budget, '');
    }
    const title = el('div', '', item.name);
    const bar = el('div','bar'), fill = el('i');
    fill.style.width = item.rate + '%';
    bar.append(fill);
    title.append(bar);
    const rate = el('strong','', item.rate.toFixed(1) + '%');
    rate.append(el('small','',item.count.toLocaleString() + '명'));
    line.append(el('b','num',rank),title,rate);
    root.append(line);
  });
  if (!rows.length) root.textContent = '해당 조건의 랭킹 자료가 없습니다.';
}
function formationCard(form) {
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
      $('homeTeams').prepend(el('p','note',basis));
      formationCard(d.formations[0]);
      $('homeForms').append(el('p','note',basis));
      const summary = $('homeSummary');
      summary.replaceChildren(el('small','',d.snapshot_at ? formatStamp(d.snapshot_at)+' KST' : '기준 시각 없음'));
      const first = d.teams[0], form = d.formations[0];
      summary.append(el('p','summary',first && form ? '공식 순위 표본 '+d.sample.toLocaleString()+'명에서 가장 많이 확인된 팀컬러는 '+first.name+'('+first.rate+'%), 포메이션은 '+form.name+'('+form.rate+'%)입니다.' : '집계할 공식 순위 표본이 없습니다.'));
    } catch (error) { if(id===generation) targets.forEach(target => message(target,error.message)); }
  };
  const players = async () => {
    if (Date.now() - homePlayersRenderedAt < 60000) return;
    try {
      const d = await req('/api/rankings?position=ALL');
      if (id !== generation) return;
      const root = $('homePlayers');
      root.replaceChildren(el('small','', '시즌 카드별 · 전체 포지션 '+d.slots.toLocaleString()+'슬롯 기준'));
      for (const [index,r] of d.rows.slice(0,5).entries()) {
        const link = el('a','entry');
        link.href='#players';
        link.onclick=()=>playerLink('','0,0',r.name);
        const identity=el('div','identity');
        identity.append(playerPortrait(r, index));
        const title=el('strong','',r.name), season=el('small','',shortSeason(r.season));
        const icon=safeImage(r.season_image);
        if(icon){const image=el('img','season-img');image.src=icon;image.alt='';image.onerror=()=>image.remove();season.prepend(image)}
        title.append(season);identity.append(title);
        link.append(el('b','num',r.rank),identity,el('strong','',r.pick_rate.toFixed(1)+'%'));
        root.append(link);
      }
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
