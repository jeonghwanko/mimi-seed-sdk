import { readFileSync } from 'node:fs';
import { preferredLanguage, setLanguage, t as translate } from '../public/i18n.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createSite } from '../server.mjs';
import { checkShorts, revision, client, connect, draft, visibility, scopes, uploadBody } from '../public/youtube.js';

test('Shorts validation checks the actual video dimensions and duration', () => {
  const square={videoWidth:1080,videoHeight:1080,duration:180};
  checkShorts(square);
  checkShorts({...square,videoHeight:1920});
  for (const invalid of [{duration:NaN},{duration:180.1},{videoWidth:1920},{videoHeight:0}])
    assert.throws(()=>checkShorts({...square,...invalid}));
});

test('loopback serves only static assets, rejects writes, cross-origin requests and local files', async t => {
  const server=createSite().listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>server.close());
  const url='http://127.0.0.1:'+server.address().port;
  for (const path of ['/','/app.js','/i18n.js','/youtube.js','/style.css','/mimi.svg']) {
    const response=await fetch(url+path);
    assert.equal(response.status,200);
    assert.match(response.headers.get('content-security-policy'), /frame-ancestors 'none'/);
    assert.equal(response.headers.get('access-control-allow-origin'),null);
    assert.ok((await response.text()).length);
  }
  for (const path of ['/api/publish','/callback','/package.json','/server.mjs','/?upload=true','/.mimi-seed/tokens.json'])
    assert.equal((await fetch(url+path)).status,404);
  assert.equal((await fetch(url,{method:'POST'})).status,405);
  assert.equal((await fetch(url,{headers:{Origin:'https://example.invalid'}})).status,403);
});

test('untrusted drafts never select accounts, actions, privacy or files',()=>{
  const data=draft({title:'Example',confirm:true,channelId:'other',privacyStatus:'public',filePath:'example',token:'example'});
  assert.deepEqual(data,{title:'Example',description:'',tags:[],suggestedPublishAt:undefined});
  for(const input of [null,{}, {title:' '},{title:'ok',tags:[1]},{title:'ok',schemaVersion:3}])
    assert.throws(()=>draft(input));
  assert.throws(()=>connect('bad id',[]));
});

test('scheduling is private until a future time, never immediate on invalid input',()=>{
  const at='2030-01-01T12:00:00+09:00';
  assert.deepEqual(visibility('scheduled',at,0),{privacyStatus:'private',publishAt:'2030-01-01T03:00:00.000Z'});
  assert.deepEqual(visibility('private',at),{privacyStatus:'private'});
  for(const date of ['','invalid',at]) assert.throws(()=>visibility('scheduled',date,Date.parse(at)));
  assert.throws(()=>visibility('unknown'));
});

const movie=new File(['movie-bytes'],'example.mp4',{type:'video/mp4'});
function mock(permissions=Object.values(scopes)) {
  const calls=[];
  const state={channel:'example',owner:'example',parent:'video',comment:'original',title:'before',fail:false};
  const api=client('example-token',3600,permissions,async (url,opts)=>{
    const u=new URL(url);
    calls.push({u,...opts});
    assert.equal(opts.headers.Authorization,'Bearer example-token');
    assert.equal(opts.redirect,'error');
    if (opts.method!=='GET') {
      if (state.fail) throw Error('network');
      return Response.json({id:'video'});
    }
    if (u.pathname.endsWith('/channels')) return Response.json({items:[{id:state.channel,contentDetails:{relatedPlaylists:{uploads:'uploads'}}}]});
    if (u.pathname.endsWith('/videos')) return Response.json({items:[{id:'video',snippet:{title:state.title,channelId:state.owner,categoryId:'20',defaultLanguage:'ko'},status:{privacyStatus:'private',embeddable:false}}]});
    if (u.pathname.endsWith('/comments')) return Response.json({items:[{snippet:{textDisplay:state.comment,videoId:state.parent}}]});
    return Response.json({items:[]});
  });
  return {api,calls,state};
}

test('upload carries the original bytes and attributes, one request even on network failure',async()=>{
  const {api,calls,state}=mock();
  await api.channel();
  const meta={snippet:{title:'제목'},status:visibility('private')};
  await api.upload(movie,meta,false);
  const post=calls.at(-1);
  assert.equal(post.u.searchParams.get('notifySubscribers'),'false');
  assert.match(post.body.type,/multipart\/related; boundary=/);
  const text=await post.body.text();
  assert.ok(text.includes(JSON.stringify(meta)) && text.includes('movie-bytes'));
  assert.throws(()=>uploadBody(new Blob([]),meta));
  state.fail=true;
  await assert.rejects(api.upload(movie,meta,true),/network/);
  assert.equal(calls.filter(c=>c.method==='POST').length,2);
});

test('channel switch, foreign videos and unrelated comment parents block all mutations',async()=>{
  const {api,calls,state}=mock();
  await api.channel();state.channel='other';
  await assert.rejects(api.upload(movie,{},false));
  state.channel='example';state.owner='other';
  await assert.rejects(api.edit('video',{status:{privacyStatus:'public'}}));
  await assert.rejects(api.thumbnail('video',new Blob(['abc'],{type:'image/png'})));
  state.owner='example';state.parent='other';
  await assert.rejects(api.reply('video','parent','Example','original'));
  assert.ok(calls.every(c=>c.method==='GET'));
});

test('metadata, privacy, thumbnail and replies use separate operations and preserve unrelated settings',async()=>{
  const {api,calls}=mock();await api.channel();
  const reviewed=revision(await api.video('video'));
  await api.edit('video',{snippet:{title:'Example',description:'',tags:[]}},reviewed);
  assert.equal(JSON.parse(calls.at(-1).body).snippet.categoryId,'20');
  assert.equal(JSON.parse(calls.at(-1).body).snippet.defaultLanguage,'ko');
  await api.edit('video',{status:{privacyStatus:'unlisted'}},reviewed);
  assert.equal(JSON.parse(calls.at(-1).body).status.embeddable,false);
  await api.thumbnail('video',new Blob(['image'],{type:'image/png'}));
  assert.match(calls.at(-1).u.pathname,/thumbnails\/set$/);
  await api.reply('video','parent','Hello','original');
  assert.deepEqual(JSON.parse(calls.at(-1).body).snippet,{parentId:'parent',textOriginal:'Hello'});
  await api.report('2026-01-01','2026-01-02','video');
  assert.equal(calls.at(-1).u.searchParams.get('ids'),'channel==example');
  await api.list('next');
  assert.equal(calls.at(-1).u.searchParams.get('pageToken'),'next');
  await api.search('example','date','KR',true,'','next');
  assert.equal(calls.at(-1).u.searchParams.get('videoLicense'),'creativeCommon');
});

test('read-only access, disconnected sessions and expiration fail closed',async()=>{
  const {api,calls}=mock([scopes.read]);await api.channel();
  await assert.rejects(api.report('2026-01-01','2026-01-02'));
  await assert.rejects(api.upload(movie,{},false));
  api.disconnect();
  await assert.rejects(api.channel());
  await assert.rejects(client('example',-1,[],()=>assert.fail()).channel());
  assert.ok(calls.every(c=>c.method==='GET'));
});

test('changed video or comment requires a new review and no outgoing write',async()=>{
  const {api,calls,state}=mock();
  await api.channel();
  const reviewed=revision(await api.video('video'));
  state.title='replaced';
  await assert.rejects(api.edit('video',{status:{privacyStatus:'public'}},reviewed),/다시 검토/);
  state.comment='changed';
  await assert.rejects(api.reply('video','parent','reply','original'),/변경/);
  assert.ok(calls.every(c=>c.method==='GET'));
});

test('metadata limits apply to UTF-8 bytes and invalid delimiters',()=>{
  assert.throws(()=>draft({title:'Video',description:'가'.repeat(1700)}));
  assert.throws(()=>draft({title:'<Video>'}));
});

test('no channel explains how to select the owner and a brand channel without attempting a write',async()=>{
  const {api,calls}=mock();
  const missing=client('example',3600,[scopes.manage],async (_url,opts)=>{
    assert.equal(opts.method,'GET');
    return Response.json({items:[]});
  });
  await assert.rejects(missing.channel(),/채널 소유 계정.*테스트 사용자.*브랜드 채널/);
  assert.equal((await api.channel()).id,'example');
  assert.equal(calls.length,1);
});

test('disabled API messages identify the project service and retain other API errors',async()=>{
  const disabled=(reason)=>Response.json({error:{message:'provider error',details:[{reason}]}},{status:403});
  const api=client('example',3600,[scopes.read,scopes.analytics],async url=>
    url.includes('/channels?') ? Response.json({items:[{id:'example'}]}) : disabled('SERVICE_DISABLED'));
  await api.channel();
  await assert.rejects(api.report('2026-01-01','2026-01-02'),/YouTube Analytics API/);
  await assert.rejects(api.search('example','date'),/YouTube Data API v3/);
  const other=client('example',3600,[scopes.read],async()=>disabled('QUOTA_EXCEEDED'));
  await assert.rejects(other.channel(),/provider error/);
});

test('OAuth denial, blocked popup and cancellation offer distinct recovery steps',async t=>{
  const original=globalThis.google;
  t.after(()=>{if(original===undefined) delete globalThis.google; else globalThis.google=original;});
  const id='example.apps.googleusercontent.com';
  for(const [error,expected] of [['access_denied',/테스트 사용자/],['popup_failed_to_open',/팝업이 차단/],
      ['popup_closed',/취소/],['constructor',/취소/],['origin_mismatch',/JavaScript 원본/],['invalid_client',/클라이언트 ID/]]){
    globalThis.google={accounts:{oauth2:{initTokenClient:options=>({requestAccessToken(){
      if(error.startsWith('popup_')) options.error_callback({type:error});
      else options.callback({error});
    }})}}};
    await assert.rejects(connect(id,[scopes.read]),expected);
  }
});

test('saved language overrides browser locale and unsupported languages default to English', () => {
  assert.equal(preferredLanguage('ko-KR'), 'ko');
  assert.equal(preferredLanguage('en-US', 'ko'), 'ko');
  assert.equal(preferredLanguage('ko', 'en'), 'en');
  assert.equal(preferredLanguage('ko', 'invalid'), 'ko');
  assert.equal(preferredLanguage('fr'), 'en');
});

test('English covers template labels, app messages and API validation without changing draft values', ctx => {
  ctx.after(() => setLanguage('ko'));
  setLanguage('en');
  const source = file => readFileSync(new URL('../public/' + file, import.meta.url), 'utf8');
  const html = source('index.html');
  const texts = [...html.matchAll(/>([^<>]+)</g), ...html.matchAll(/(?:aria-label|placeholder|alt)="([^"]+)"/g)]
    .map(match => match[1].trim()).filter(text => text !== '한국어');
  for (const file of ['app.js', 'youtube.js']) {
    for (const [,message] of source(file).matchAll(/'([^'\n]*)'/g)) texts.push(message.replaceAll('\\n','\n'));
  }
  for (const text of texts.filter(s => /[가-힣]/.test(s))) assert.doesNotMatch(translate(text), /[가-힣]/, text);
  assert.equal(translate('비공개'), 'Private');
  assert.throws(() => connect('invalid', []), /web application OAuth client ID/);
  assert.throws(() => visibility('scheduled', 'invalid'), /one minute/);
  assert.equal(draft({ title:'채널 연결' }).title, '채널 연결');
  setLanguage('ko');
  assert.throws(() => connect('invalid', []), /클라이언트 ID/);
  assert.equal(translate('비공개'), '비공개');
});

test('an existing validation error can be redisplayed in either language without repeating the operation', ctx => {
  ctx.after(() => setLanguage('ko'));
  let failure;
  try { draft({title:''}); } catch (error) { failure = error; }
  assert.match(failure.message, /제목/);
  setLanguage('en');
  assert.match(failure.render(), /Check the title/);
  setLanguage('ko');
  assert.equal(failure.render(), failure.message);
});
