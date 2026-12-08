import { initLanguage, label, language, localizedError, t } from './i18n.js';
import { checkShorts, revision, connect, draft, scopes, visibility } from './youtube.js';

const $ = id => document.getElementById(id);
initLanguage($('language'), () => {
  if (!channel) $('channel').textContent = t('채널 미연결');
  $('login').textContent = channel ? t('채널 변경') : t('채널 연결');
  $('pickThumb').textContent = image ? t('이미지 변경') : t('이미지 선택');
  access.select.onchange();
  // Preserve the last operation result, especially warnings against duplicate uploads.
  if (renderNotice) renderNotice();
});
const form = $('compose');
const fields = form.elements;
const privacyNames = () => ({ private:t('비공개'), unlisted:t('일부 공개'), public:t('공개'), scheduled:t('예약 게시') });
let session, channel, permissions, file, image, pending, busy = false;
let videoUrl, imageUrl;
const sent = new Set();
const fmt = { format: value => Number(value).toLocaleString(language) };
const day = time => new Date(time).toISOString().slice(0, 10);
const localTime = date => new Date(date.getTime() - date.getTimezoneOffset()*60000).toISOString().slice(0,16);
const dateLabel = status => status.publishAt ? t('예약 공개 · ') + new Date(status.publishAt).toLocaleString(language) : privacyNames()[status.privacyStatus];
function el(tag, text, cls) {
  const node = document.createElement(tag);
  if (typeof text === 'function') label(node, text);
  else if (text !== undefined) node.textContent = text;
  if (cls) node.className = cls;
  return node;
}
function button(text, fn, cls) {
  const b = el('button',text,cls);
  b.type = 'button'; b.onclick = () => run(fn);
  return b;
}
function link(text,id) {
  const a = el('a',text);
  a.href = 'https://www.youtube.com/watch?v=' + encodeURIComponent(id);
  a.target = '_blank'; a.rel = 'noreferrer'; return a;
}
function field(parent,title,type,value='') {
  const label = el('label',title);
  const input = el(type === 'textarea' ? 'textarea' : 'input');
  if (type !== 'textarea') input.type = type;
  if (type !== 'file') input.value = value;
  label.append(input); parent.append(label);
  return input;
}
function privacy(parent, current={privacyStatus:'private'}) {
  const label = el('label',() => t('공개 범위'));
  const select = el('select');
  for (const value of Object.keys(privacyNames())) {
    const option = el('option', () => privacyNames()[value]);
    option.value = value;
    select.add(option);
  }
  select.value = current.publishAt ? 'scheduled' : current.privacyStatus;
  label.append(select); parent.append(label);
  const when = field(parent,() => t('공개 시각 · ') + Intl.DateTimeFormat().resolvedOptions().timeZone,'datetime-local',
    current.publishAt ? localTime(new Date(current.publishAt)) : '');
  select.onchange = () => {
    when.parentElement.hidden = select.value !== 'scheduled';
    when.required = !when.parentElement.hidden;
    if (parent.id === 'privacy') {
      $('visibilityHint').textContent = {
        private: t('비공개로 시작합니다. 승인 전까지 영상이 전송되지 않습니다.'),
        unlisted: t('링크를 아는 누구나 영상을 보고 공유할 수 있습니다.'),
        public: t('게시 후 누구나 볼 수 있습니다. 구독자 알림을 꺼도 공개됩니다.'),
        scheduled: t('예약 시각까지 비공개이며 이후 누구나 볼 수 있습니다.'),
      }[select.value];
    }
  };
  select.onchange();
  return { select, when, read:() => visibility(select.value,when.value) };
}
const access = privacy($('privacy'));
let renderNotice;
function notice(text='',error=false) {
  renderNotice = typeof text === 'function' ? () => { $('notice').textContent = text(); } : undefined;
  $('notice').hidden = !text;
  if (renderNotice) renderNotice();
  else $('notice').textContent = text;
  $('notice').className = error ? 'error' : '';
}
async function run(fn) {
  if (busy) return;
  notice();
  try {
    busy = true;
    document.querySelector('main').inert = true;
    $('language').disabled = $('login').disabled = $('logout').disabled = true;
    const result = fn();
    if (result instanceof Promise) {
      if (!$('consent').open) notice(() => t('처리 중입니다. 창을 닫지 마세요.'));
      await result;
      if ($('notice').textContent === t('처리 중입니다. 창을 닫지 마세요.')) notice();
    }
  } catch (err) { notice(err.render ?? err.message,true); }
  finally {
    busy = false;
    document.querySelector('main').inert = false;
    $('language').disabled = $('login').disabled = $('logout').disabled = false;
  }
}
const librarySubtitle = $('library').querySelector('p');
const defaultSubtitle = () => t('영상별 공개 상태, 제목, 썸네일과 댓글을 관리하세요.');
function resetSession() {
  librarySubtitle.replaceChildren();
  label(librarySubtitle, defaultSubtitle);
  session?.disconnect(); session = channel = permissions = pending = undefined;
  for (const id of ['editor','report','results','videos']) $(id).replaceChildren();
  $('channel').textContent=t('채널 미연결'); $('channel').className='';
  $('logout').hidden=true; $('login').textContent=t('채널 연결');
  $('summary').textContent = $('owner').textContent = '';
  emptyLibrary();
}
function openLogin() {
  $('authError').textContent='';
  $('copyResult').textContent='';
  $('manageHint').hidden = !$('manage').checked;
  $('auth').showModal();
}
$('origin').textContent = location.origin;
$('manage').onchange = () => { $('manageHint').hidden = !$('manage').checked; };
$('copyOrigin').onclick = async () => {
  try {
    await navigator.clipboard.writeText(location.origin);
    $('copyResult').textContent = t('복사했습니다. 승인된 JavaScript 원본에 붙여넣으세요.');
  } catch {
    const range = document.createRange();
    range.selectNodeContents($('origin'));
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    $('copyResult').textContent = t('자동 복사가 차단됐습니다. 선택한 주소를 직접 복사하세요.');
  }
};
$('login').onclick = openLogin;
$('logout').onclick = () => { resetSession(); notice(() => t('이 탭에서 연결을 해제했습니다.')); };
$('policy').onclick = () => $('info').showModal();
for (const b of document.querySelectorAll('[data-close]')) b.onclick = () => b.closest('dialog').close();
let attempt = 0;
function lockAuth(locked) {
  for (const id of ['client', 'manage', 'stats', 'connect']) $(id).disabled = locked;
}
$('auth').onclose = () => { attempt++; lockAuth(false); };
$('connect').onclick = async () => {
  const id = ++attempt;
  const requested = [$('manage').checked ? scopes.manage : scopes.read];
  if ($('stats').checked) requested.push(scopes.analytics);
  lockAuth(true);
  $('authError').textContent = '';
  let next;
  try {
    next = await connect($('client').value.trim(),requested);
    if (id !== attempt || !$('auth').open) return next.disconnect();
    const owner = await next.channel();
    if (id !== attempt || !$('auth').open) return next.disconnect();
    resetSession();
    session = next; channel = owner; permissions = requested;
    $('channel').textContent = channel.snippet.title; $('channel').className='on';
    $('login').textContent = t('채널 변경'); $('logout').hidden = false;
    $('auth').close();
    notice(() => owner.snippet.title + t(' 채널에 연결했습니다.'));
    if (!$('library').hidden) run(() => library());
  } catch (err) {
    next?.disconnect();
    if (id === attempt) {
      $('authError').textContent = err.message;
      $('authError').scrollIntoView({block:'nearest'});
    }
  } finally { if (id === attempt) lockAuth(false); }
};
function requireSession(scope) {
  if (!session || (scope && !permissions.includes(scope))) {
    if (scope === scopes.manage) $('manage').checked = true;
    if (scope === scopes.analytics) $('stats').checked = true;
    openLogin();
    throw localizedError(() => t('필요한 권한으로 채널을 연결한 뒤 다시 시도하세요.'));
  }
}
function review(title, text, execute) {
  requireSession(scopes.manage);
  pending = {session, execute};
  $('action').textContent=title;
  $('owner').textContent=channel.snippet.title + ' · ' + channel.id;
  $('summary').textContent=text;
  $('consent').showModal();
}
$('consent').onclose = () => { pending = undefined; $('summary').textContent=''; };
$('approve').onclick = event => {
  if (!event.isTrusted || !pending || pending.session !== session || busy) return;
  const {execute} = pending; pending = undefined;
  $('consent').close();
  run(async () => {
    try { await execute(); }
    catch (err) { throw localizedError(() => (err.render?.() ?? err.message) + t(' · 자동 재시도하지 않았습니다. 다시 실행하기 전에 YouTube Studio에서 결과를 확인하세요.')); }
  });
};
function emptyLibrary() {
  const box = el('div',undefined,'empty');
  box.append(el('strong',() => t('채널을 연결하면 내 영상과 댓글을 볼 수 있습니다.')),button(() => t('채널 연결'),openLogin,'dark'));
  $('videos').replaceChildren(box);
}
emptyLibrary();
function tab(id) {
  for (const b of document.querySelectorAll('[data-tab]')) {
    $(b.dataset.tab).hidden = b.dataset.tab !== id;
    if (b.dataset.tab === id) b.setAttribute('aria-current','page'); else b.removeAttribute('aria-current');
  }
  if (id === 'library' && session && !$('editor').childElementCount) return library();
}
for (const b of document.querySelectorAll('[data-tab]')) b.onclick = () => run(() => tab(b.dataset.tab));
function count() { $('count').textContent=fields.title.value.length + ' / 100'; }
fields.title.oninput = count;
function setImage(f) {
  if (f && (!['image/jpeg','image/png'].includes(f.type) || !f.size || f.size > 2097152)) throw localizedError(() => t('2MB 이하 JPG 또는 PNG를 선택하세요.'));
  if (imageUrl) URL.revokeObjectURL(imageUrl);
  image=f; $('picture').hidden=!f; $('picture').removeAttribute('src');
  if (f) $('picture').src=imageUrl=URL.createObjectURL(f);
  $('pickThumb').textContent=f ? t('이미지 변경') : t('이미지 선택');
}
function setFile(f) {
  if (!f?.size || !/^video\/(mp4|webm|quicktime)$/.test(f.type)) throw localizedError(() => t('MP4, MOV 또는 WebM 파일을 선택하세요.'));
  if (videoUrl) {
    URL.revokeObjectURL(videoUrl);
    form.reset();
    access.select.onchange();
    setImage(undefined);
  }
  file=f; $('player').src=videoUrl=URL.createObjectURL(f);
  $('drop').hidden=true; $('player').hidden=$('fileinfo').hidden=false;
  $('filename').textContent=f.name + ' · ' + (f.size/1048576).toFixed(1) + ' MB';
  if (!fields.title.value) fields.title.value=f.name.replace(/\.[^.]+$/,'').slice(0,100);
  count();
}
async function load(files) {
  const list = Array.from(files);
  const single = re => {
    const matches = list.filter(f=>re.test(f.name));
    if (matches.length>1) throw localizedError(() => t('각 종류별로 파일을 하나씩 선택하세요.'));
    return matches[0];
  };
  const movie=single(/\.(mp4|mov|webm)$/i), thumb=single(/\.(jpg|jpeg|png)$/i), json=single(/\.json$/i);
  if (!movie && !thumb && !json) throw localizedError(() => t('영상, 썸네일 또는 metadata.json을 선택하세요.'));
  let data;
  if (json) {
    if (json.size>100000) throw localizedError(() => t('초안 파일이 너무 큽니다.'));
    try { data=JSON.parse(await json.text()); } catch { throw localizedError(() => t('올바른 JSON 초안이 아닙니다.')); }
    data=draft(data);
  }
  if (thumb && (!['image/jpeg','image/png'].includes(thumb.type) || !thumb.size || thumb.size > 2097152))
    throw localizedError(() => t('2MB 이하 JPG 또는 PNG를 선택하세요.'));
  if (movie) setFile(movie);
  if (thumb || (movie && data)) setImage(thumb);
  if (data) {
    fields.title.value=data.title; fields.description.value=data.description;
    fields.tags.value=data.tags.join(', '); count();
    access.select.value='private'; access.select.onchange();
    access.when.value=data.suggestedPublishAt ? localTime(new Date(data.suggestedPublishAt)) : '';
    fields.kids.value=fields.synthetic.value=''; fields.notify.checked=false;
    const suggested = Boolean(access.when.value);
    notice(() => t('초안을 불러왔습니다. 공개 범위는 비공개입니다.') + (suggested ? t(' 추천 시각을 쓰려면 예약 게시를 선택하세요.') : ''));
  }
}
$('pick').onclick=$('replace').onclick=()=>$('file').click();
$('pickThumb').onclick=()=>$('thumbnail').click();
$('import').onclick=()=>$('package').click();
for (const id of ['file','thumbnail','package']) $(id).onchange = () => {
  const files=Array.from($(id).files); $(id).value='';
  if (files.length) run(()=>load(files));
};
$('drop').ondragover=e=>{ e.preventDefault(); $('drop').classList.add('over'); };
$('drop').ondragleave=()=>$('drop').classList.remove('over');
$('drop').ondrop=e=>{ e.preventDefault(); $('drop').ondragleave(); run(()=>load(e.dataTransfer.files)); };
function snippet(inputs) {
  const {title,description,tags}=draft({title:inputs.title.value.trim(), description:inputs.description.value,
    tags:inputs.tags.value.split(',').map(t=>t.trim()).filter(Boolean)});
  return {title,description,tags};
}
$('save').onclick=()=>run(()=>{
  const data={schemaVersion:1,...snippet(fields),video:file?.name,thumbnail:image?.name,
    suggestedPublishAt:access.read().publishAt};
  const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));
  const a=el('a'); a.href=url; a.download='metadata.json'; a.click(); setTimeout(()=>URL.revokeObjectURL(url),30000);
  notice(() => t('metadata.json에 제목, 설명, 태그와 파일명, 추천 예약 시각을 저장했습니다.'));
});
form.onsubmit=e=>{
  e.preventDefault();
  run(()=>{
    if (!file) throw localizedError(() => t('먼저 영상을 선택하세요.'));
    if (fields.shortsOnly.checked) checkShorts($('player'));
    const movie=file, thumb=image;
    const metadata={snippet:{...snippet(fields),categoryId:fields.categoryId.value,
      defaultLanguage:fields.defaultLanguage.value.trim()||undefined,
      defaultAudioLanguage:fields.defaultAudioLanguage.value.trim()||undefined},
      status:{...access.read(),selfDeclaredMadeForKids:fields.kids.value==='yes',containsSyntheticMedia:fields.synthetic.value==='yes'}};
    const notify=fields.notify.checked;
    requireSession(scopes.manage);
    const key=[channel.id,movie.name,movie.size,movie.lastModified].join('/');
    if (sent.has(key)) throw localizedError(() => t('이 탭에서 이미 전송한 파일입니다. 내 동영상에서 업로드 결과를 먼저 확인하세요.'));
    review(t('영상 업로드 승인'),[movie.name,metadata.snippet.title,metadata.snippet.description,
      t('태그 · ')+metadata.snippet.tags.join(', '),t('공개 범위 · ')+dateLabel(metadata.status),
      t('아동용 · ')+fields.kids.selectedOptions[0].text,t('합성 콘텐츠 · ')+fields.synthetic.selectedOptions[0].text,
      t('구독자 알림 · ')+(notify?t('예'):t('아니요')),t('카테고리 · ')+metadata.snippet.categoryId,
      t('제목 / 음성 언어 · ')+(metadata.snippet.defaultLanguage||t('기본'))+' / '+(metadata.snippet.defaultAudioLanguage||t('기본')),
      thumb ? t('썸네일은 별도로 승인합니다.') : ''].join('\n'),async()=>{
        const result=await session.upload(movie,metadata,notify);
        sent.add(key);
        if (!result.id) throw localizedError(() => t('영상 ID를 확인할 수 없습니다.'));
        $('library').hidden=false; $('upload').hidden=true;
        $('editor').replaceChildren(el('p',() => t('업로드 완료 · ')+result.id));
        tab('library');
        $('videos').replaceChildren();
        notice(() => t('업로드 완료 · ')+result.id+t(' · 처리 상태를 확인하세요.'));
        await editVideo(result.id,thumb);
      });
  });
};

function poster(src) {
  const img=el('img'); img.alt=''; img.referrerPolicy='no-referrer';
  if (src) img.src=src;
  return img;
}
function tiles(container, data, owned, next) {
  if (!data.items?.length) container.append(el('p',() => t('표시할 영상이 없습니다.')));
  for (const item of data.items ?? []) {
    const id=owned ? item.contentDetails.videoId : item.id.videoId;
    const tile=owned ? button('',()=>editVideo(id),'tile') : link('',id);
    tile.className='tile';
    tile.append(poster(item.snippet.thumbnails?.medium?.url),el('strong',item.snippet.title),
      el('p',owned ? item.snippet.publishedAt.slice(0,10) : item.snippet.channelTitle+' ↗'));
    container.append(tile);
  }
  if (data.nextPageToken) {
    const more=button(() => t('더 보기'),async()=>{await next(data.nextPageToken);more.remove();});
    container.append(more);
  }
}
async function library(page='') {
  requireSession();
  const data=await session.list(page);
  if (!page) {
    $('editor').replaceChildren(); $('videos').replaceChildren();
    const stats=channel.statistics;
    librarySubtitle.replaceChildren();
    label(librarySubtitle, () => channel.snippet.title+t(' · 영상 ')+fmt.format(stats.videoCount)+t('개 · 조회수 ')+fmt.format(stats.viewCount)+t('회'));
  }
  tiles($('videos'),data,true,library);
}
$('reload').onclick=()=>run(()=>library());
async function editVideo(id, thumb) {
  const v=await session.video(id);
  const editor=$('editor'), title=v.snippet.title;
  const cols=el('div',undefined,'columns'), left=el('div',undefined,'card'), right=el('div',undefined,'card');
  const update=async (fn,msg)=>{
    await fn(); notice(msg); await editVideo(id,thumb);
  };
  left.append(poster(v.snippet.thumbnails?.high?.url),link(title,id),
    el('p',() => dateLabel(v.status)+' · '+(v.processingDetails?.processingStatus ?? v.status.uploadStatus)+t(' · 조회수 ')+fmt.format(v.statistics?.viewCount ?? 0)),
    button(() => t('상태 다시 확인'),()=>editVideo(id,thumb)));
  const privacyField=privacy(left,v.status);
  left.append(button(() => t('공개 설정 검토'),()=>{
    const status=privacyField.read();
    review(t('공개 설정 변경'),id+' · '+title+'\n'+dateLabel(v.status)+' → '+dateLabel(status),()=>update(()=>session.edit(id,{status},revision(v)),() => t('공개 설정을 변경했습니다.')));
  }));
  const picker=field(left,() => t('맞춤 썸네일 · JPG, PNG'),'file');
  picker.accept='image/jpeg,image/png';
  const preview=el('img',undefined,'preview');
  let url;
  function showThumb(f) {
    if (url) URL.revokeObjectURL(url);
    thumb=f; preview.hidden=!f;
    if (f) preview.src=url=URL.createObjectURL(f);
  }
  picker.onchange=()=>showThumb(picker.files[0]);
  showThumb(thumb);
  left.append(preview,button(() => t('썸네일 검토'),()=>{
    if (!thumb) throw localizedError(() => t('썸네일을 선택하세요.'));
    const selected=thumb;
    review(t('썸네일 변경'),id+' · '+title+'\n'+selected.name,async()=>{
      await session.thumbnail(id,selected);
      showThumb(undefined);picker.value='';notice(() => t('썸네일을 올렸습니다. 반영까지 시간이 걸릴 수 있습니다.'));
    });
  }));
  right.append(el('h2',() => t('영상 정보 수정')));
  const inputs={title:field(right,() => t('제목'),'text',title),description:field(right,() => t('설명'),'textarea',v.snippet.description),
    tags:field(right,() => t('태그'),'text',(v.snippet.tags ?? []).join(', '))};
  inputs.description.rows=7;
  const actions=el('div',undefined,'actions');
  actions.append(button(() => t('변경 내용 검토'),()=>{
    const changes=snippet(inputs);
    review(t('영상 정보 변경'),[id,title+' → '+changes.title,changes.description,t('태그 · ')+changes.tags.join(', ')].join('\n'),
      ()=>update(()=>session.edit(id,{snippet:changes},revision(v)),() => t('영상 정보를 수정했습니다.')));
  },'dark'));
  right.append(actions);
  cols.append(left,right);
  const comments=el('div',undefined,'card');comments.id='comments';
  comments.append(el('h2',() => t('댓글')),button(() => t('댓글 불러오기'),()=>threads(comments,id)));
  $('videos').replaceChildren();
  editor.replaceChildren(cols,comments);
}
async function threads(parent,id,threadId='',page='') {
  const result=await session.comments(id,threadId,page);
  if (!page) parent.replaceChildren(el('h3',() => threadId?t('답글'):t('댓글')));
  if (!result.items?.length) parent.append(el('p',() => t('표시할 댓글이 없습니다.')));
  for (const item of result.items ?? []) {
    const comment=threadId ? item : item.snippet.topLevelComment;
    const box=el('div',undefined,'thread');
    box.append(el('strong',comment.snippet.authorDisplayName),el('p',comment.snippet.textDisplay));
    if (!threadId) {
      const replies=el('div');
      const input=field(box,() => t('내 답글'),'textarea');
      box.append(button(() => t('답글 검토'),()=>{
        const text=input.value.trim();
        if (!text) throw localizedError(() => t('답글을 입력하세요.'));
        review(t('공개 답글 게시'),id+' · '+comment.id+'\n'+comment.snippet.authorDisplayName+' · '+comment.snippet.textDisplay+t('\n\n내 답글\n')+text,async()=>{
          await session.reply(id,comment.id,text,comment.snippet.textDisplay);input.value='';notice(() => t('답글을 게시했습니다.'));
          await threads(replies,id,comment.id);
        });
      }),button(() => t('답글 보기'),()=>threads(replies,id,comment.id)),replies);
    }
    parent.append(box);
  }
  if (result.nextPageToken) {
    const more=button(() => t('더 보기'),async()=>{await threads(parent,id,threadId,result.nextPageToken);more.remove();});
    parent.append(more);
  }
}
$('search').onsubmit=e=>{
  e.preventDefault();
  run(async()=>{
    requireSession();
    const f=$('search').elements;
    const args=[f.q.value.trim(),f.order.value,f.region.value.toUpperCase(),f.cc.checked,f.after.value];
    async function search(page) {
      const data=await session.search(...args,page);
      if (!page) $('results').replaceChildren();
      tiles($('results'),data,false,search);
    }
    await search();
  });
};
const period=$('period').elements;
const oneDay=86400000;
period.start.value=day(Date.now()-28*oneDay); period.end.value=day(Date.now()-oneDay);
$('period').onsubmit=e=>{
  e.preventDefault();
  run(async()=>{
    requireSession(scopes.analytics);
    const start=period.start.value, end=period.end.value, dim=period.dimension.value;
    const duration=Date.parse(end)-Date.parse(start)+oneDay;
    const before=day(Date.parse(start)-duration), until=day(Date.parse(start)-oneDay);
    const [now,prev,details]=await Promise.all([session.report(start,end),session.report(before,until),session.report(start,end,dim)]);
    const labels=['조회수','시청 시간(분)','평균 시청(초)','구독자 증가'];
    const stats=el('div',undefined,'stats');
    labels.forEach((label,i)=>{
      const card=el('div',() => t(label),'card');
      const a=now.rows?.[0]?.[i], b=prev.rows?.[0]?.[i];
      card.append(el('strong',() => a==null?'—':fmt.format(a)),el('p',() => b==null||a==null?t('비교 자료 없음'):t('이전 대비 ')+(a>b?'+':'')+fmt.format(a-b)));
      stats.append(card);
    });
    const scroll=el('div',undefined,'scroll'), table=el('table'), head=el('tr');
    for (const label of [dim==='day'?'날짜':'영상 ID',...labels]) head.append(el('th',() => t(label)));
    table.append(head);scroll.append(table);
    $('report').replaceChildren(stats,el('p',() => t('비교 기간 · ')+before+' ~ '+until),scroll);
    function rows(data,index) {
      for (const [key,...values] of data.rows ?? []) {
        const tr=el('tr'), cell=el('td');
        cell.append(dim==='video'?link(key,key):key);tr.append(cell);
        for (const val of values) tr.append(el('td',() => fmt.format(val)));
        table.append(tr);
      }
      if (data.rows?.length===50) {
        const more=button(() => t('더 보기'),async()=>{rows(await session.report(start,end,dim,index+50),index+50);more.remove();});
        scroll.append(more);
      }
    }
    rows(details,1);
  });
};
