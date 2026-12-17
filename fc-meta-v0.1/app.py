import os, csv, io, time, threading, secrets, re, plistlib
from urllib.parse import urlparse, parse_qs
from hashlib import sha256
from bs4 import BeautifulSoup
from datetime import datetime, timezone, timedelta
from contextlib import asynccontextmanager
from collections import Counter
from functools import lru_cache
from logging import getLogger
from pathlib import Path
import requests
from fastapi import FastAPI, HTTPException, Header, Request
from fastapi.responses import HTMLResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from sqlalchemy import create_engine, MetaData, Table, Column, String, Integer, BigInteger, Text, select, delete, update, insert, func, or_, and_, exists
from sqlalchemy.dialects.postgresql import insert as postgres_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert

BASE='https://open.api.nexon.com'
IMAGE_BASE='https://fco.dn.nexoncdn.co.kr'
ROOT=Path(__file__).parent
log=getLogger(__name__)
ACCOUNT_ID_TTL=86400
LOOKBACK_SECONDS=7*86400
AUTO_INTERVAL=5*60
SUCCESS_INTERVAL=12*3600
DB=os.getenv('DATABASE_URL','sqlite:///fcmeta.db')
if DB.startswith('postgres://'): DB=DB.replace('postgres://','postgresql+psycopg://',1)
if DB.startswith('postgresql://'): DB=DB.replace('postgresql://','postgresql+psycopg://',1)
engine=create_engine(DB, pool_pre_ping=True, **({'connect_args':{'check_same_thread':False}} if DB.startswith('sqlite') else {}))
m=MetaData()
seeds=Table('seeds',m,Column('nickname',String(100),primary_key=True),Column('rank',Integer),Column('team',String(200)),Column('value_bp',BigInteger),Column('formation',String(50)),Column('snapshot_at',BigInteger,nullable=False),Column('checked_at',BigInteger,nullable=False,default=0),Column('error',Text))
ranking_observations = Table(
    'ranking_observations', m,
    Column('snapshot_at', BigInteger, primary_key=True),
    Column('rank', Integer, primary_key=True),
    Column('nickname', String(100), primary_key=True),
    Column('team', String(200)),
    Column('value_bp', BigInteger),
    Column('formation', String(50)),
)
account_ids=Table('account_ids',m,Column('nickname',String(100),primary_key=True),Column('ouid',String(200),nullable=False),Column('fetched_at',BigInteger,nullable=False))
lineups=Table('lineups',m,Column('nickname',String(100),primary_key=True),Column('match_id',String(120),nullable=False),Column('match_at',BigInteger,nullable=False),Column('fetched_at',BigInteger,nullable=False),Column('result',String(10)))
players=Table('players',m,Column('nickname',String(100),primary_key=True),Column('slot',Integer,primary_key=True),Column('spid',Integer,nullable=False),Column('grade',Integer,nullable=False),Column('pos',Integer,nullable=False))
meta=Table('metadata',m,Column('kind',String(30),primary_key=True),Column('id',Integer,primary_key=True),Column('name',String(250)),Column('image',Text),Column('fetched_at',BigInteger,nullable=False))
quota=Table('quota',m,Column('day',String(10),primary_key=True),Column('calls',Integer,nullable=False))
state=Table('state',m,Column('key',String(50),primary_key=True),Column('value',Text))
lock=threading.Lock(); stop=threading.Event()
progress={'total':0,'processed':0,'success':0,'failed':0}

def now(): return int(time.time())
def iso(t): return datetime.fromtimestamp(t,timezone.utc).isoformat() if t else None
def day(): return datetime.now(timezone(timedelta(hours=9))).date().isoformat()
def config_int(key,default,lo,hi): return max(lo,min(hi,int(os.getenv(key,str(default)))))
def upsert(c,t,where,values):
    if not c.execute(update(t).where(where).values(**values)).rowcount: c.execute(insert(t).values(**values))
def put_state(key,value):
    with engine.begin() as c: upsert(c,state,state.c.key==key,{'key':key,'value':str(value)})

def observation_insert():
    insert_for_db = sqlite_insert if engine.dialect.name == 'sqlite' else postgres_insert
    return insert_for_db(ranking_observations)

def backfill_observations():
    columns = ranking_observations.columns.keys()
    existing = select(*(seeds.c[key] for key in columns)).where(seeds.c.rank.is_not(None))
    with engine.begin() as c:
        c.execute(observation_insert().from_select(columns, existing).on_conflict_do_nothing())

def snapshot_cohort(connection, cutoff, stamp=None):
    observations = ranking_observations.c
    if stamp is None:
        stamp = connection.scalar(select(func.max(observations.snapshot_at)).where(observations.snapshot_at >= cutoff))
    return stamp, select(
        observations.nickname, observations.rank, observations.team, observations.value_bp,
        observations.formation, observations.snapshot_at,
        func.count().over(partition_by=observations.rank).label('rank_count'),
        func.count().over(partition_by=observations.nickname).label('nickname_count'),
    ).where(observations.snapshot_at == stamp).subquery()

def valid_snapshot_rows(cohort):
    return (cohort.c.rank_count == 1, cohort.c.nickname_count == 1)

def valid_lineup(current):
    return (lineups.c.match_at >= current-LOOKBACK_SECONDS, lineups.c.fetched_at >= current-29*86400)

class NexonResponseError(RuntimeError):
    def __init__(self, status_code, path, code):
        self.status_code=status_code
        super().__init__(f'넥슨 API HTTP {status_code} ({path}){code}')

def reserve_api_call():
    cap=config_int('DAILY_API_LIMIT',900,1,50000)
    insert_for_db=sqlite_insert if engine.dialect.name=='sqlite' else postgres_insert
    query=insert_for_db(quota).values(day=day(),calls=1)
    query=query.on_conflict_do_update(
        index_elements=[quota.c.day],
        set_={'calls':quota.c.calls+1},
        where=quota.c.calls<cap,
    ).returning(quota.c.calls)
    with engine.begin() as c:
        if c.execute(query).scalar_one_or_none() is None:
            raise RuntimeError('일일 API 호출 한도 도달')

def api(path,params=None):
    key=os.getenv('NEXON_API_KEY','').strip()
    if not key: raise RuntimeError('NEXON_API_KEY 미설정')
    reserve_api_call()
    time.sleep(.27)
    try: r=requests.get(BASE+path,params=params,headers={'x-nxopen-api-key':key},timeout=(5,20))
    except requests.RequestException as e: raise RuntimeError('넥슨 API 연결 실패: '+type(e).__name__) from None
    if not r.ok:
        code=''
        try:
            raw=r.json().get('error',{}).get('name','')
            if re.fullmatch(r'[A-Za-z0-9_]{1,60}',str(raw)): code=' / '+str(raw)
        except (ValueError,AttributeError,TypeError): pass
        raise NexonResponseError(r.status_code,path,code)
    try: return r.json()
    except ValueError: raise RuntimeError('API JSON 응답 해석 실패') from None

def season_values(rows):
    if not isinstance(rows,list): raise ValueError('클래스 메타데이터 목록 형식 오류')
    values=[]
    for x in rows:
        ident=x.get('class',x.get('classId',x.get('seasonId',x.get('id'))))
        name=x.get('className') or x.get('name') or x.get('seasonName')
        if ident is None or not isinstance(name,str) or not name.strip(): raise ValueError('클래스 ID/이름 필드 확인 필요')
        img=x.get('classImg') or x.get('seasonImg') or x.get('classImage') or x.get('image') or x.get('imageUrl')
        values.append(dict(kind='season',id=int(ident),name=name,image=img if isinstance(img,str) else None,fetched_at=now()))
    if not values or len({v['id'] for v in values})!=len(values): raise ValueError('빈 목록 또는 중복 클래스 ID')
    return values

def sync_meta():
    for kind,file,idkey,namekey in [('player','spid','id','name'),('position','spposition','spposition','desc'),('season','class',None,None)]:
        with engine.connect() as c: last=c.execute(select(func.max(meta.c.fetched_at)).where(meta.c.kind==kind)).scalar()
        if last and last>now()-86400: continue
        if kind=='season':
            try:
                values=season_values(api('/static/fconline/meta/class.json'))
                source='class.json'
            except (RuntimeError,ValueError,TypeError,KeyError,AttributeError) as e:
                if any(k in str(e) for k in ('HTTP 401','HTTP 403','HTTP 429','일일 API 호출 한도','미설정')): raise
                try:
                    values=season_values(api('/static/fconline/meta/seasonid.json'))
                    source='seasonid.json (이전 규격)'
                except (RuntimeError,ValueError,TypeError,KeyError,AttributeError) as fallback:
                    if any(k in str(fallback) for k in ('HTTP 401','HTTP 403','HTTP 429','일일 API 호출 한도','미설정')): raise
                    put_state('season_warning','클래스 정보 갱신 실패: 기존 정보 유지, 없으면 미확인 표시')
                    continue
            put_state('season_warning',''); put_state('season_source',source)
        else:
            rows=api('/static/fconline/meta/'+file+'.json')
            values=[dict(kind=kind,id=int(x[idkey]),name=x[namekey],image=None,fetched_at=now()) for x in rows]
        if not values: raise RuntimeError('빈 메타데이터 응답')
        with engine.begin() as c:
            c.execute(delete(meta).where(meta.c.kind==kind)); c.execute(insert(meta),values)

def parse_date(s):
    d=datetime.fromisoformat(str(s).replace('Z','+00:00'))
    if d.tzinfo is None: d=d.replace(tzinfo=timezone.utc)
    return int(d.timestamp())

def extract(detail,ouid):
    if int(detail.get('matchType',-1))!=50: raise ValueError('공식경기 1vs1 아님')
    entry=next((x for x in detail.get('matchInfo',[]) if x.get('ouid')==ouid),None)
    if entry is None: raise ValueError('구단주 경기 정보 누락')
    md=entry.get('matchDetail',{})
    if md.get('matchEndType')!=0: raise ValueError('정상 종료 아님')
    starters=[]
    for p in entry.get('player',[]):
        pos=int(p['spPosition']); spid=int(p['spId']); grade=int(p['spGrade'])
        if 0<=pos<28 and spid>0 and grade>0: starters.append((spid,grade,pos))
    if len(starters)!=11 or len({x[2] for x in starters})!=11: raise ValueError('선발 11명/포지션 확인 불가')
    return starters,md.get('matchResult'),parse_date(detail['matchDate'])

def purge():
    cutoff=now()-29*86400
    with engine.begin() as c:
        old=select(lineups.c.nickname).where(lineups.c.fetched_at<cutoff)
        c.execute(delete(players).where(players.c.nickname.in_(old))); c.execute(delete(lineups).where(lineups.c.fetched_at<cutoff))
        expired=select(seeds.c.nickname).where(seeds.c.snapshot_at<cutoff)
        c.execute(delete(account_ids).where(or_(account_ids.c.fetched_at<cutoff,account_ids.c.nickname.in_(expired))))
        c.execute(delete(players).where(players.c.nickname.in_(expired))); c.execute(delete(lineups).where(lineups.c.nickname.in_(expired))); c.execute(delete(seeds).where(seeds.c.snapshot_at<cutoff))
        c.execute(delete(ranking_observations).where(ranking_observations.c.snapshot_at < cutoff))
        c.execute(delete(meta).where(meta.c.fetched_at<cutoff)); c.execute(delete(quota).where(quota.c.day<(datetime.now(timezone.utc)-timedelta(days=29)).date().isoformat()))

def resolve_account(name):
    ouid=api('/fconline/v1/id',{'nickname':name})['ouid']
    if not isinstance(ouid,str) or not ouid or len(ouid)>200:
        raise ValueError('구단주 식별자 형식 오류')
    with engine.begin() as c:
        upsert(c,account_ids,account_ids.c.nickname==name,dict(nickname=name,ouid=ouid,fetched_at=now()))
    return ouid

def match_ids(ouid,limit):
    return api('/fconline/v1/user/match',{'ouid':ouid,'matchtype':50,'offset':0,'limit':limit})

def collect_one(row, get_detail, *, force=False):
    name=row['nickname']; cutoff=now()-LOOKBACK_SECONDS
    limit=config_int('MATCH_LOOKBACK',20,5,20)
    with engine.connect() as c:
        cached=c.execute(select(account_ids).where(account_ids.c.nickname==name,account_ids.c.fetched_at>=now()-ACCOUNT_ID_TTL)).mappings().first()
        previous=c.execute(select(lineups).where(lineups.c.nickname==name,lineups.c.match_at>=cutoff)).mappings().first()
    if force: cached=None
    ouid=cached['ouid'] if cached else resolve_account(name)
    try:
        ids=match_ids(ouid,limit)
    except NexonResponseError as e:
        if not cached or e.status_code not in (400,404): raise
        with engine.begin() as c:
            c.execute(delete(account_ids).where(account_ids.c.nickname==name))
        ouid=resolve_account(name)
        cached=None
        ids=match_ids(ouid,limit)
    if not isinstance(ids,list): raise RuntimeError('매치 목록 형식 불일치')
    if not ids: raise RuntimeError('공식경기 목록 없음')
    recent=invalid=old=0; seen=set()
    for mid in ids[:limit]:
        if mid in seen: continue
        seen.add(mid)
        if cached and previous and cached['fetched_at']<=previous['fetched_at'] and mid==previous['match_id']:
            return
        detail=get_detail(mid)
        try: mt=parse_date(detail['matchDate'])
        except (ValueError,KeyError,TypeError,OverflowError): invalid+=1; continue
        if mt<cutoff: old+=1; continue
        recent+=1
        try: roster,result,mt=extract(detail,ouid)
        except (ValueError,KeyError,TypeError,OverflowError): invalid+=1; continue
        with engine.begin() as c:
            c.execute(delete(players).where(players.c.nickname==name))
            c.execute(insert(players),[dict(nickname=name,slot=i,spid=p[0],grade=p[1],pos=p[2]) for i,p in enumerate(roster)])
            upsert(c,lineups,lineups.c.nickname==name,dict(nickname=name,match_id=str(mid),match_at=mt,fetched_at=now(),result=result))
        return
    if old and not recent and not invalid: raise RuntimeError('조회 경기 모두 7일 초과')
    raise RuntimeError(f'조회 {len(seen)}경기 내 유효 선발 미확보 (최근 {recent}, 제외 {invalid}, 기간초과 {old})')

def error_kind(err):
    if not err: return 'ok'
    if 'HTTP 400' in err or 'HTTP 404' in err: return 'request'
    if any(x in err for x in ('정상 경기 없음','공식경기 목록 없음','7일 초과','유효 선발 미확보','선발 11명 확인 실패')): return 'no_valid_match'
    if any(x in err for x in ('HTTP 401','HTTP 403','HTTP 429','일일 API 호출 한도','미설정')): return 'api_limit_auth'
    return 'other'

def run_batch(n, force=False, *, reserved=False):
    if not reserved and not lock.acquire(blocking=False): return {'busy':True}
    ok=bad=0; fatal=None
    progress.update(total=0,processed=0,success=0,failed=0)
    try:
        put_state('last_start',now()); purge()
        query=select(seeds)
        current=now()
        if not force:
            slow=or_(*[seeds.c.error.contains(x) for x in ('HTTP 400','HTTP 404','공식경기 목록 없음','7일 초과','유효 선발 미확보','정상 경기 없음','선발 11명 확인 실패')])
            query=query.where(or_(
                and_(seeds.c.error.is_(None),seeds.c.checked_at<=current-SUCCESS_INTERVAL),
                and_(slow,seeds.c.checked_at<=current-6*3600),
                and_(~slow,seeds.c.checked_at<=current-3600),
            ))
        has_lineup = exists(select(lineups.c.nickname).where(lineups.c.nickname == seeds.c.nickname, *valid_lineup(current)))
        with engine.connect() as c:
            rows = c.execute(query.order_by(
                has_lineup, seeds.c.rank.is_(None), seeds.c.checked_at, seeds.c.rank, seeds.c.nickname,
            ).limit(n)).mappings().all()
        if not rows: fatal='수집 대기 중: 정상 재확인 12시간, 실패 재시도 1~6시간'
        else: sync_meta()
        progress['total']=len(rows)

        @lru_cache(maxsize=128)
        def get_detail(mid):
            return api('/fconline/v1/match-detail',{'matchid':mid})

        for row in rows:
            if stop.is_set():
                fatal='서버 종료로 수집 중단'
                break
            err=None
            try: collect_one(row,get_detail,force=force); ok+=1
            except Exception as e:
                err=str(e)[:180]; bad+=1
            with engine.begin() as c: c.execute(update(seeds).where(seeds.c.nickname==row['nickname']).values(checked_at=now(),error=err))
            progress.update(processed=ok+bad,success=ok,failed=bad)
            if err and any(x in err for x in ['HTTP 403','HTTP 401','HTTP 429','일일 API 호출 한도','미설정']): fatal=err; break
    except Exception as e: fatal=str(e)[:180]
    finally:
        try:
            if ok: put_state('last_success',now())
            put_state('last_finish',now())
            put_state('last_message',fatal or f'성공 {ok}명 / 실패 {bad}명')
        except Exception:
            log.error('수집 완료 상태를 데이터베이스에 기록하지 못했습니다.')
        finally:
            lock.release()
    return {'success':ok,'failed':bad,'error':fatal}

def loop():
    while not stop.is_set():
        delay=3600
        if os.getenv('AUTO_COLLECT','0')=='1':
            outcome=run_batch(config_int('COLLECT_BATCH',10,1,100))
            if error_kind(outcome.get('error'))!='api_limit_auth':
                delay=AUTO_INTERVAL
        else: purge()
        stop.wait(delay)

@asynccontextmanager
async def lifespan(app):
    m.create_all(engine); backfill_observations(); purge(); stop.clear()
    t=threading.Thread(target=loop,daemon=True); t.start()
    yield
    stop.set()

app=FastAPI(title='FC META',lifespan=lifespan,docs_url=None,redoc_url=None,openapi_url=None)
app.mount('/static',StaticFiles(directory=ROOT/'static'),name='static')
@lru_cache(maxsize=1)
def dashboard_html():
    html = (ROOT / 'static' / 'index.html').read_text(encoding='utf-8')

    def versioned_asset(match):
        path = match.group()
        content = (ROOT / path.lstrip('/')).read_bytes()
        return f'{path}?v={sha256(content).hexdigest()[:16]}'

    return re.sub(r'/static/[a-zA-Z0-9_.-]+\.(?:css|js)(?=")', versioned_asset, html)


@app.get('/')
def home():
    return HTMLResponse(dashboard_html(), headers={'Cache-Control': 'no-cache'})
@app.get('/health')
def health(): return {'ok':True}

def auth(authorization):
    token=os.getenv('ADMIN_TOKEN','')
    if not token: raise HTTPException(503,'ADMIN_TOKEN 미설정')
    if not secrets.compare_digest((authorization or '').encode(),('Bearer '+token).encode()): raise HTTPException(401,'관리자 토큰 불일치')

class SeedInput(BaseModel):
    csv_text:str=Field(min_length=1,max_length=2000000)
class Batch(BaseModel):
    limit:int=Field(default=5,ge=1,le=100)
    force:bool=False

def parse_csv(text):
    text=text.lstrip('\ufeff').strip()
    if text and ',' not in text and text.splitlines()[0].strip()!='nickname': text='nickname\n'+text
    reader=csv.DictReader(io.StringIO(text))
    if 'nickname' not in (reader.fieldnames or []): raise ValueError('CSV 첫 행에 nickname 열 필요')
    rows=[]
    for i,r in enumerate(reader,2):
        name=(r.get('nickname') or '').strip()
        if not name or len(name)>100: raise ValueError(f'{i}행 닉네임 오류')
        rank=int(r['rank']) if r.get('rank','').strip() else None
        value=int(r['value_bp']) if r.get('value_bp','').strip() else None
        if rank is not None and not 1<=rank<=10000: raise ValueError(f'{i}행 순위 오류')
        if value is not None and not 0<=value<2**63: raise ValueError(f'{i}행 BP 오류')
        snap=parse_date(r['snapshot_at']) if r.get('snapshot_at','').strip() else now()
        if not now()-29*86400<=snap<=now()+300: raise ValueError(f'{i}행 기준 시각 오류')
        rows.append(dict(nickname=name,rank=rank,team=(r.get('team') or '').strip()[:200] or None,value_bp=value,formation=(r.get('formation') or '').strip()[:50] or None,snapshot_at=snap,checked_at=0,error=None))
    if not rows or len(rows)>10000: raise ValueError('1~10,000행 입력 필요')
    return rows
def store_seeds(rows):
    if not lock.acquire(blocking=False): raise HTTPException(409,'수집 중에는 목록 변경 불가')
    count=0
    try:
        with engine.begin() as c:
            observations = {
                (r['snapshot_at'], r['rank'], r['nickname']): {key: r[key] for key in ranking_observations.columns.keys()}
                for r in rows if r['rank'] is not None
            }
            if observations:
                statement = observation_insert()
                c.execute(statement.on_conflict_do_update(
                    index_elements=list(ranking_observations.primary_key.columns),
                    set_={key: statement.excluded[key] for key in ('team', 'value_bp', 'formation')},
                ), list(observations.values()))
            latest_rows = {}
            for r in sorted(rows, key=lambda r: (r['rank'] is not None, r['snapshot_at'])):
                latest_rows[r['nickname']] = r
            for r in latest_rows.values():
                old=c.execute(select(seeds).where(seeds.c.nickname==r['nickname'])).mappings().first()
                if old and (old['snapshot_at']>r['snapshot_at'] or (r['rank'] is None and old['rank'] is not None)): continue
                if old: r=dict(r,checked_at=old['checked_at'],error=old['error'])
                upsert(c,seeds,seeds.c.nickname==r['nickname'],r); count+=1
    finally: lock.release()
    return count

@app.post('/api/admin/import')
def import_seed(body:SeedInput,authorization:str|None=Header(None)):
    auth(authorization)
    try: rows=parse_csv(body.csv_text)
    except (ValueError,TypeError,KeyError) as e: raise HTTPException(400,str(e))
    return {'imported':store_seeds(rows),'parsed':len(rows)}

def parse_archive(data):
    try:
        main=plistlib.loads(data)['WebMainResource']; url=urlparse(main['WebResourceURL']); html=main['WebResourceData']
    except Exception:
        # Chrome saved pages include a source URL in the saved-from comment.
        source=re.search(rb'<!--\s*saved from url=\(\d+\)(https?://[^\s]+)\s*-->',data[:8192],re.I)
        if not source: raise ValueError('Safari webarchive 또는 Chrome 저장 HTML 원본 필요') from None
        url=urlparse(source.group(1).decode('ascii')); html=data
    if url.scheme!='https' or url.hostname!='fconline.nexon.com' or url.path.rstrip('/')!='/datacenter/rank' or parse_qs(url.query).get('rt')!=['1vs1']:
        raise ValueError('FC온라인 공식 1vs1 랭킹 페이지 파일만 등록 가능')
    soup=BeautifulSoup(html,'html.parser')
    match=re.search(r'(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})\s*기준 데이터',soup.get_text(' ',strip=True))
    if not match: raise ValueError('랭킹 기준 시각 확인 불가')
    snapshot=datetime.fromisoformat(match.group(1)).replace(tzinfo=timezone(timedelta(hours=9)))
    if not now()-29*86400<=int(snapshot.timestamp())<=now()+300: raise ValueError('랭킹 스냅샷 기간 오류')
    rows=[]
    for coach in soup.select('.tr .td.rank_coach'):
        tr=coach.parent
        name=coach.select_one('.coach_wrap .name'); rank=tr.select_one('.td.rank_no'); price=coach.select_one('.price'); team=tr.select_one('.td.team_color .inner'); formation=tr.select_one('.td.formation')
        if not name or not rank or not price or not formation: raise ValueError('랭킹 행 구조 변경: 자동 등록 중지')
        teamname=' '.join(str(t).strip() for t in team.find_all(string=True,recursive=False) if str(t).strip()) if team else ''
        bp=(price.get('title') or price.get('alt') or '').replace(',','').strip()
        r=int(rank.get_text(strip=True).replace(',','')); nick=name.get_text(strip=True)
        if not bp.isdigit() or not 1<=r<=10000 or not nick or len(nick)>100 or int(bp)>=2**63: raise ValueError('랭킹 값 검증 실패')
        rows.append(dict(nickname=nick,rank=r,team=teamname[:200] or None,value_bp=int(bp),formation=formation.get_text(strip=True)[:50],snapshot_at=int(snapshot.timestamp()),checked_at=0,error=None))
    if not rows or len(rows)>10000 or len({r['nickname'] for r in rows})!=len(rows): raise ValueError('랭킹 데이터 없음 또는 중복')
    return rows

@app.post('/api/admin/import-archive')
async def import_archive(request:Request,authorization:str|None=Header(None)):
    auth(authorization)
    data=bytearray()
    async for chunk in request.stream():
        if len(data)+len(chunk)>35*1024*1024: raise HTTPException(413,'파일 35MB 한도 초과')
        data.extend(chunk)
    try: rows=parse_archive(bytes(data))
    except (ValueError,TypeError,KeyError,OverflowError) as e: raise HTTPException(400,str(e))
    return {'imported':store_seeds(rows),'parsed':len(rows),'snapshot_at':iso(rows[0]['snapshot_at'])}
@app.post('/api/admin/collect')
def collect(body:Batch,authorization:str|None=Header(None)):
    auth(authorization)
    if not lock.acquire(blocking=False): raise HTTPException(409,'이미 수집 중')
    try:
        threading.Thread(target=run_batch,args=(body.limit,body.force),kwargs={'reserved':True},daemon=True).start()
    except Exception:
        lock.release()
        raise
    return {'accepted':True,'message':'서버 수집 작업 요청됨. 상태 화면에서 확인하세요.'}
@app.get('/api/admin/errors')
def errors(authorization:str|None=Header(None)):
    auth(authorization)
    with engine.connect() as c: return [dict(r,category=error_kind(r['error'])) for r in c.execute(select(seeds.c.nickname,seeds.c.error).where(seeds.c.error.is_not(None)).order_by(seeds.c.rank).limit(100)).mappings()]
@app.get('/api/status')
def status():
    current = now()
    with engine.connect() as c:
        s=dict(c.execute(select(state.c.key,state.c.value)).all()); n=c.execute(select(func.count()).select_from(seeds)).scalar(); q=c.execute(select(quota.c.calls).where(quota.c.day==day())).scalar() or 0
        fresh=c.execute(select(func.count()).select_from(lineups).where(lineups.c.match_at>=now()-7*86400)).scalar(); last=c.execute(select(func.max(lineups.c.fetched_at))).scalar()
        teams=c.execute(select(seeds.c.team).where(seeds.c.team.is_not(None),seeds.c.snapshot_at>=now()-7*86400).distinct().order_by(seeds.c.team)).scalars().all()
        formations=c.execute(select(seeds.c.formation).where(seeds.c.formation.is_not(None),seeds.c.snapshot_at>=now()-7*86400).distinct().order_by(seeds.c.formation)).scalars().all()
        latest_snapshot=c.scalar(select(func.max(ranking_observations.c.snapshot_at)))
        fresh_ranked=c.execute(select(func.count()).select_from(seeds).where(seeds.c.rank.is_not(None),seeds.c.snapshot_at>=now()-86400)).scalar()
        fresh_ranked_lineups=c.execute(select(func.count()).select_from(lineups.join(seeds,lineups.c.nickname==seeds.c.nickname)).where(seeds.c.rank.is_not(None),seeds.c.snapshot_at>=now()-86400,lineups.c.match_at>=now()-7*86400,lineups.c.fetched_at>=now()-29*86400)).scalar()
        coverage=[]
        coverage_snapshot, cohort = snapshot_cohort(c, current-7*86400)
        for cap in (100,500,1000,3000,10000):
            recent = (cohort.c.rank <= cap, *valid_snapshot_rows(cohort))
            registered_ranks = c.scalar(select(func.count()).select_from(cohort).where(*recent))
            valid_ranks = c.scalar(select(func.count()).select_from(cohort.join(
                lineups, cohort.c.nickname == lineups.c.nickname,
            )).where(*recent, *valid_lineup(current)))
            coverage.append(dict(target=cap,registered=registered_ranks,valid=valid_ranks))
    return dict(registered=n,valid_lineups=fresh,api_calls=q,api_limit=config_int('DAILY_API_LIMIT',900,1,50000),configured=bool(os.getenv('NEXON_API_KEY')),running=lock.locked(),last_collected=iso(max(last or 0,int(s.get('last_success') or 0))),last_message=s.get('last_message'),last_attempt=iso(int(s.get('last_start') or 0)),last_finish=iso(int(s.get('last_finish') or 0)),teams=teams,automatic=os.getenv('AUTO_COLLECT','0')=='1',progress=dict(progress),version='0.6',formations=formations,latest_snapshot=iso(latest_snapshot),fresh_ranked=fresh_ranked,fresh_ranked_lineups=fresh_ranked_lineups,season_warning=s.get('season_warning'),season_source=s.get('season_source'),coverage=coverage,coverage_snapshot=iso(coverage_snapshot))

GROUPS={'ST':{'LS','ST','RS'},'CF':{'LF','CF','RF'},'CAM':{'LAM','CAM','RAM'},'CM':{'LCM','CM','RCM'},'CDM':{'LDM','CDM','RDM'},'LM':{'LM','LW'},'RM':{'RM','RW'},'CB':{'LCB','CB','RCB','SW'},'LB':{'LB','LWB'},'RB':{'RB','RWB'},'GK':{'GK'}}
def aggregate(rows,positions,selected,by_grade):
    counts=Counter(); total=0
    allowed=GROUPS.get(selected,{selected})
    for r in rows:
        if selected!='ALL' and positions.get(r['pos']) not in allowed: continue
        total+=1; counts[(r['spid'],r['grade'] if by_grade else None)]+=1
    return counts,total
@app.get('/api/rankings')
def rankings(team:str='',min_bp:int=0,max_bp:int=0,position:str='ST',by_grade:bool=False,max_rank:int=10000,formation:str='',snapshot_days:int=1,ranked_only:bool=False,season_id:int|None=None,search:str='',upgrade:int|None=None):
    if ((season_id is not None and not 0 <= season_id <= 2147) or len(search) > 100
        or (upgrade is not None and (not by_grade or not 1 <= upgrade <= 99))):
        raise HTTPException(400,'선수 검색 필터 오류')
    if min_bp<0 or max_bp<0 or (max_bp and min_bp>=max_bp) or not 1<=max_rank<=10000 or position not in {*GROUPS,'ALL'} or snapshot_days not in (1,7): raise HTTPException(400,'필터 오류')
    current = now()
    official = ranked_only or max_rank < 10000
    stamp = None
    with engine.connect() as c:
        source = seeds
        if official:
            stamp, source = snapshot_cohort(c, current-snapshot_days*86400)
        fields = source.c
        joined = players.join(lineups, players.c.nickname == lineups.c.nickname).join(source, fields.nickname == players.c.nickname)
        q = select(players.c.nickname, players.c.spid, players.c.grade, players.c.pos, fields.snapshot_at).select_from(joined)
        q = q.where(*valid_lineup(current))
        if official: q = q.where(*valid_snapshot_rows(source), fields.rank <= max_rank)
        else: q = q.where(fields.snapshot_at >= current-(snapshot_days if team or min_bp or max_bp or formation else 29)*86400)
        if formation: q = q.where(fields.formation == formation)
        if team: q = q.where(fields.team == team)
        if min_bp: q = q.where(fields.value_bp >= min_bp)
        if max_bp: q = q.where(fields.value_bp < max_bp)
        rows = c.execute(q).mappings().all()
        md = c.execute(select(meta).where(meta.c.fetched_at >= current-29*86400)).mappings().all()
    names={r['id']:r['name'] for r in md if r['kind']=='player'}; seasons={r['id']:r for r in md if r['kind']=='season'}; positions={r['id']:r['name'] for r in md if r['kind']=='position'}
    counts,total=aggregate(rows,positions,position,by_grade); out=[]
    grade_counts={}
    position_squads = set()
    for r in rows:
        if position!='ALL' and positions.get(r['pos']) not in GROUPS[position]: continue
        position_squads.add(r['nickname'])
        grade_counts.setdefault(r['spid'],Counter())[r['grade']]+=1
    season_counts = Counter()
    for (spid, _), count in counts.items():
        season_counts[spid//1000000] += count
    available_seasons = [
        dict(id=sid, name=seasons.get(sid, {}).get('name', str(sid)),
             image=seasons.get(sid, {}).get('image'))
        for sid, _ in sorted(season_counts.items(), key=lambda item: (-item[1], item[0]))
    ]

    # Search before limiting rows so lower-ranked players remain discoverable.
    # The share denominator is the cohort's position slots, even when rows are filtered.
    keyword = search.strip().casefold()
    ordered = sorted(counts.items(),key=lambda item:(-item[1],item[0][0],item[0][1] or 0))
    last_count = None
    rank = 0
    for i, ((spid, grade), n) in enumerate(ordered, 1):
        if n != last_count:
            rank, last_count = i, n
        sid = spid//1000000
        season_name = seasons.get(sid, {}).get('name', '미확인')
        name = names.get(spid, f'SPID {spid}')
        if (season_id is not None and sid != season_id) or (upgrade is not None and grade != upgrade):
            continue
        if keyword and keyword not in f'{name} {season_name}'.casefold():
            continue
        season=seasons.get(spid//1000000,{})
        gc=grade_counts[spid]; highest=max(gc.values()); modes=sorted(g for g,v in gc.items() if v==highest)
        out.append(dict(rank=rank,spid=spid,name=name,season_id=sid,season=season_name,season_image=season.get('image'),player_image=f'{IMAGE_BASE}/live/externalAssets/common/playersAction/p{spid}.png',player_image_fallback=f'{IMAGE_BASE}/live/externalAssets/common/players/p{spid%1000000}.png',grade=grade,modal_grades=modes,grade_distribution=[dict(grade=g,count=v) for g,v in sorted(gc.items())],count=n,pick_rate=round(n/total*100,2)))
        if len(out) == 100:
            break
    return dict(squads=len({r['nickname'] for r in rows}), slots=total, rows=out,
                seasons=available_seasons, upgrades=sorted({grade for _, grade in counts if grade is not None}),
                position_squads=len(position_squads), snapshot_at=iso(stamp),
                snapshot_from=iso(min((r['snapshot_at'] for r in rows), default=None)),
                snapshot_to=iso(max((r['snapshot_at'] for r in rows), default=None)),
                warning='포지션 표본 30스쿼드 미만: 참고용' if len(position_squads)<30 else None)


@app.get('/api/meta-summary')
def meta_summary(min_bp:int=0,max_bp:int=0,max_rank:int=10000,snapshot_days:int=1,snapshot_at:str='',include_older:bool=False):
    if min_bp<0 or max_bp<0 or (max_bp and min_bp>=max_bp) or not 1<=max_rank<=10000 or snapshot_days not in (1,7): raise HTTPException(400,'필터 오류')
    current = now()
    requested = None
    if snapshot_at:
        try: requested = parse_date(snapshot_at)
        except (ValueError, OverflowError) as e: raise HTTPException(400, '랭킹 기준 시각 오류') from e
        if not current-29*86400 <= requested <= current+300: raise HTTPException(400, '랭킹 기준 시각 범위 오류')
    with engine.connect() as c:
        cutoff = current-snapshot_days*86400
        latest, cohort = snapshot_cohort(c, cutoff, requested)
        if latest is None and include_older:
            latest, cohort = snapshot_cohort(c, current-29*86400)
        candidates = c.execute(select(cohort).where(cohort.c.rank <= max_rank)).mappings().all()
    rows = [r for r in candidates if r['rank_count'] == 1 and r['nickname_count'] == 1]
    found = {r['rank'] for r in rows}
    missing = [rank for rank in range(1, max_rank+1) if rank not in found] if latest else []
    missing_ranges = []
    for rank in missing:
        if missing_ranges and missing_ranges[-1][1] == rank-1:
            missing_ranges[-1][1] = rank
        else:
            missing_ranges.append([rank, rank])
    if min_bp or max_bp: rows=[r for r in rows if r['value_bp'] is not None and r['value_bp']>=min_bp and (not max_bp or r['value_bp']<max_bp)]
    def grouped(key):
        counts=Counter(r[key] or '미확인' for r in rows)
        return [dict(name=k,count=v,rate=round(100*v/len(rows),2)) for k,v in sorted(counts.items(),key=lambda x:(-x[1],x[0]))]
    return dict(sample=len(rows), snapshot_at=iso(latest), historical=bool(latest and latest<cutoff), teams=grouped('team'), formations=grouped('formation'),
                ambiguous_ranks=len({r['rank'] for r in candidates if r['rank_count'] > 1 or r['nickname_count'] > 1}),
                missing_rank_ranges=missing_ranges)

@app.get('/api/snapshots')
def snapshots():
    fields = ranking_observations.c
    query = select(fields.snapshot_at, func.count().label('observations'), func.max(fields.rank).label('last_rank'))
    query = query.group_by(fields.snapshot_at).order_by(fields.snapshot_at.desc()).limit(100)
    with engine.connect() as c:
        return [dict(row, snapshot_at=iso(row['snapshot_at'])) for row in c.execute(query).mappings()]

@app.get('/api/popular-players')
def popular_players():
    current = now()
    pid = players.c.spid % 1000000
    joined = players.join(lineups, players.c.nickname == lineups.c.nickname)
    with engine.connect() as connection:
        # One statement keeps the numerator, denominator and representative card
        # consistent even if a collector commits while the dashboard is loading.
        cards = select(players.c.nickname, players.c.spid, pid.label('pid'), lineups.c.match_at).select_from(joined).where(*valid_lineup(current)).cte('eligible')
        totals = select(func.count(cards.c.nickname.distinct()).label('squads'), func.count().label('slots'), func.max(cards.c.match_at).label('latest')).cte('totals')
        leaders = select(cards.c.pid, func.count(cards.c.nickname.distinct()).label('owners')).group_by(cards.c.pid).order_by(func.count(cards.c.nickname.distinct()).desc(),cards.c.pid).limit(5).cte('leaders')
        variants = select(cards.c.pid,cards.c.spid,func.row_number().over(partition_by=cards.c.pid,order_by=[func.count().desc(),cards.c.spid]).label('choice')).where(cards.c.pid.in_(select(leaders.c.pid))).group_by(cards.c.pid,cards.c.spid).cte('variants')
        source = leaders.join(variants,and_(leaders.c.pid==variants.c.pid,variants.c.choice==1)).outerjoin(meta,and_(meta.c.kind=='player',meta.c.id==variants.c.spid))
        query = select(leaders.c.pid,leaders.c.owners,variants.c.spid,meta.c.name,totals.c.squads,totals.c.slots,totals.c.latest).select_from(source.join(totals,totals.c.squads>0)).order_by(leaders.c.owners.desc(),leaders.c.pid)
        rows = connection.execute(query).mappings().all()
        seasons = dict(connection.execute(select(meta.c.id, meta.c.name).where(meta.c.kind=='season')).all())
    result = []
    previous = None
    for i,row in enumerate(rows,1):
        if row.owners != previous:
            rank, previous = i,row.owners
        result.append(dict(rank=rank,pid=row.pid,name=row.name or f'PID {row.pid}',count=row.owners,rate=round(row.owners*100/row.squads,2),
                           spid=row.spid, season=seasons.get(row.spid//1000000),
                           player_image=f'{IMAGE_BASE}/live/externalAssets/common/playersAction/p{row.spid}.png', player_image_fallback=None))
    return dict(rows=result,squads=rows[0].squads if rows else 0,slots=rows[0].slots if rows else 0,latest_match=iso(rows[0].latest) if rows else None)

# Classify only known starting-position layouts. Custom or ambiguous
# placements stay unclassified because these records contain no coordinates.
BACK_FOUR = 'GK LB LCB RCB RB '
FORMATION_LAYOUTS = {
    frozenset((BACK_FOUR + roles).split()): formation
    for formation, roles in (
        ('4-2-2-2', 'LDM RDM LAM RAM LS RS'),
        ('4-2-2-2', 'LDM RDM LM RM LS RS'),
        ('4-2-2-1-1', 'LDM RDM LM RM CF ST'),
        ('4-2-3-1', 'LDM RDM LAM CAM RAM ST'),
        ('4-2-3-1', 'LDM RDM LM CAM RM ST'),
        ('4-1-4-1', 'CDM LM LCM RCM RM ST'),
        ('4-3-3', 'LCM CM RCM LW ST RW'),
        ('4-4-2', 'LM LCM RCM RM LS RS'),
        ('4-1-2-3', 'CDM LCM RCM LW ST RW'),
        ('4-2-1-3', 'LDM RDM CAM LW ST RW'),
        ('4-1-2-1-2', 'CDM LM RM CAM LS RS'),
        ('4-4-1-1', 'LM LCM RCM RM CF ST'),
    )
}


@app.get('/api/match-formations')
def match_formations():
    current = now()
    positions = meta.alias('position_metadata')
    query = select(players.c.nickname, positions.c.name, lineups.c.match_at).select_from(
        players.join(lineups, players.c.nickname == lineups.c.nickname).outerjoin(
            positions, and_(positions.c.kind == 'position', positions.c.id == players.c.pos)
        )
    ).where(*valid_lineup(current))
    observed = {}
    latest_match = None
    with engine.connect() as connection:
        for nickname, position, match_at in connection.execute(query):
            observed.setdefault(nickname, set()).add(position)
            latest_match = max(latest_match or match_at, match_at)
    counts = Counter(FORMATION_LAYOUTS.get(frozenset(roles)) for roles in observed.values())
    unknown = counts.pop(None, 0)
    sample = len(observed)
    rows = [dict(name=name, count=count, rate=round(count*100/sample, 2))
            for name, count in sorted(counts.items(), key=lambda item: (-item[1], item[0]))]
    return dict(formations=rows, sample=sample, unclassified=unknown, latest_match=iso(latest_match))
