// Browser-only client. OAuth tokens stay inside this module's closures.
const root = 'https://www.googleapis.com/youtube/v3/';
const media = 'https://www.googleapis.com/upload/youtube/v3/';
const reports = 'https://youtubeanalytics.googleapis.com/v2/reports';
const prefix = 'https://www.googleapis.com/auth/';
export const scopes = {
  read: prefix + 'youtube.readonly',
  manage: prefix + 'youtube.force-ssl',
  analytics: prefix + 'yt-analytics.readonly',
};
export const metrics = ['views', 'estimatedMinutesWatched', 'averageViewDuration', 'subscribersGained'];

export function draft(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data) || (data.schemaVersion ?? 1) !== 1)
    throw Error('metadata.json 형식을 확인하세요. 지원하는 버전은 1입니다.');
  const {title, description = '', tags = [], suggestedPublishAt} = data;
  if (typeof title !== 'string' || !title.trim() || title.length > 100 || typeof description !== 'string' ||
      new TextEncoder().encode(description).length > 5000 || /[<>]/.test(title + description) || !Array.isArray(tags) || tags.some(t => typeof t !== 'string' || t.includes(',')) ||
      tags.join(',').length > 500 || (suggestedPublishAt && !Number.isFinite(Date.parse(suggestedPublishAt))))
    throw Error('제목, 설명, 태그 또는 예약 시각을 확인하세요.');
  return { title, description, tags, suggestedPublishAt };
}

// Do not use the resource ETag here. Unrelated view-count changes also update it.
export function revision(video) {
  const {title, description, tags, categoryId, defaultLanguage, defaultAudioLanguage} = video.snippet;
  const {privacyStatus, publishAt} = video.status;
  return JSON.stringify([video.id, title, description, tags, categoryId, defaultLanguage, defaultAudioLanguage,
    privacyStatus, publishAt]);
}

export function visibility(value, date, now = Date.now()) {
  if (value === 'scheduled') {
    const time = Date.parse(date);
    if (!Number.isFinite(time) || time <= now + 60000) throw Error('예약 시각은 현재보다 1분 이상 뒤여야 합니다.');
    return { privacyStatus: 'private', publishAt: new Date(time).toISOString() };
  }
  if (!['public', 'private', 'unlisted'].includes(value)) throw Error('공개 설정을 선택하세요.');
  return { privacyStatus: value };
}

export function checkShorts({videoWidth, videoHeight, duration}) {
  if (!(videoWidth > 0 && videoHeight > 0 && Number.isFinite(duration) && duration > 0))
    throw Error('영상 정보를 읽지 못했습니다. 미리보기가 준비된 후 다시 시도하세요.');
  if (videoWidth > videoHeight || duration > 180)
    throw Error('쇼츠 영상은 세로 또는 정사각형이어야 하며 180초 이하여야 합니다.');
}

export function uploadBody(file, metadata) {
  if (!file?.size || !/^video\/(mp4|webm|quicktime)$/.test(file.type)) throw Error('MP4, MOV 또는 WebM 영상을 선택하세요.');
  const boundary = 'mimi-' + crypto.randomUUID();
  const line = '--' + boundary;
  return new Blob([line, '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n',
    JSON.stringify(metadata), '\r\n', line, '\r\nContent-Type: ', file.type, '\r\n\r\n', file, '\r\n', line, '--\r\n'],
    { type: 'multipart/related; boundary=' + boundary });
}

export function connect(clientId, permissions) {
  if (!/^[a-z0-9-]+\.apps\.googleusercontent\.com$/i.test(clientId))
    throw Error('웹 애플리케이션용 OAuth 클라이언트 ID를 입력하세요.');
  return new Promise((resolve, reject) => {
    const fail = () => reject(Error('로그인을 취소했거나 팝업을 열 수 없습니다. 다시 연결하세요.'));
    const oauth = globalThis.google?.accounts?.oauth2;
    if (!oauth) throw Error('Google 로그인 모듈을 불러오지 못했습니다. 인터넷 연결을 확인하세요.');
    oauth.initTokenClient({ client_id: clientId, scope: permissions.join(' '), include_granted_scopes: false,
      prompt: 'select_account', error_callback: fail,
      callback: response => {
        if (response.error || !response.access_token) return fail();
        if (!oauth.hasGrantedAllScopes(response, ...permissions)) return reject(Error('선택한 권한을 모두 승인해야 합니다.'));
        resolve(client(response.access_token, response.expires_in, permissions));
      },
    }).requestAccessToken();
  });
}

export function client(token, lifetime, permissions, send = fetch) {
  const expiry = Date.now() + Number(lifetime) * 1000;
  const controller = new AbortController();
  let owner;
  async function request(url, query, method = 'GET', payload) {
    if (!token || Date.now() >= expiry) throw Error('로그인이 만료됐습니다. 다시 연결하세요.');
    if (method !== 'GET' && !permissions.includes(scopes.manage)) throw Error('업로드·관리 권한으로 연결하세요.');
    if (url === reports && !permissions.includes(scopes.analytics)) throw Error('성과 분석 권한을 선택한 뒤 연결하세요.');
    const headers = {Authorization: 'Bearer ' + token};
    let body = payload;
    if (body && !(body instanceof Blob)) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(body);
    }
    const res = await send(url + '?' + new URLSearchParams(query), {
      method, body, headers, redirect: 'error', credentials: 'omit', cache: 'no-store',
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(body instanceof Blob ? 3600000 : 30000)]),
    });
    if (res.status === 401) throw Error('로그인이 만료됐습니다. 다시 연결하세요.');
    const data = await res.json();
    if (!res.ok) throw Error(data.error?.message || 'YouTube 요청 실패 (' + res.status + ')');
    return data;
  }
  async function channel() {
    const result = await request(root + 'channels', { part: 'snippet,contentDetails,statistics', mine: true });
    if (result.items?.length !== 1 || !result.items[0].id) throw Error('채널 한 개를 선택해 다시 연결하세요.');
    const current = result.items[0];
    if (owner && owner.id !== current.id) throw Error('연결된 채널이 바뀌어 중단했습니다.');
    owner = current;
    return current;
  }
  async function video(id) {
    if (!id) throw Error('영상 ID가 없습니다.');
    const { items } = await request(root + 'videos', { id, part: 'snippet,status,statistics,processingDetails' });
    if (!owner || items?.length !== 1 || items[0].snippet.channelId !== owner.id) throw Error('내 채널의 영상을 확인할 수 없습니다.');
    return items[0];
  }
  return {
    channel, video,
    disconnect() { controller.abort(); token = ''; owner = undefined; },
    async list(pageToken = '') {
      return request(root + 'playlistItems', { part: 'snippet,contentDetails', playlistId: owner.contentDetails.relatedPlaylists.uploads, maxResults: 24, pageToken });
    },
    async search(q, order, regionCode, creativeCommons, publishedAfter, pageToken = '') {
      return request(root + 'search', { part: 'snippet', type: 'video', q, order, maxResults: 12, pageToken,
        ...(regionCode && {regionCode}), ...(creativeCommons && {videoLicense:'creativeCommon'}),
        ...(publishedAfter && {publishedAfter:new Date(publishedAfter).toISOString()}) });
    },
    async upload(file, metadata, notifySubscribers) {
      const body = uploadBody(file, metadata);
      await channel();
      if (metadata.status.publishAt) visibility('scheduled', metadata.status.publishAt);
      return request(media + 'videos', { part: 'snippet,status', uploadType: 'multipart', notifySubscribers }, 'POST', body);
    },
    async edit(id, changes, reviewed) {
      await channel();
      const current = await video(id);
      if (revision(current) !== reviewed) throw Error('검토한 영상 정보가 바뀌었습니다. 새로고침한 뒤 다시 검토하세요.');
      if (changes.snippet) {
        const {categoryId, defaultLanguage, defaultAudioLanguage} = current.snippet;
        return request(root + 'videos', {part:'snippet'}, 'PUT',
          {id, snippet:{categoryId, defaultLanguage, defaultAudioLanguage, ...changes.snippet}});
      }
      const {license, embeddable, publicStatsViewable, selfDeclaredMadeForKids, containsSyntheticMedia} = current.status;
      if (changes.status.publishAt) {
        if (current.status.privacyStatus !== 'private') throw Error('공개 이력이 없는 비공개 영상만 예약할 수 있습니다.');
        visibility('scheduled', changes.status.publishAt);
      }
      return request(root + 'videos', {part:'status'}, 'PUT',
        {id, status:{license, embeddable, publicStatsViewable, selfDeclaredMadeForKids, containsSyntheticMedia, ...changes.status}});
    },
    async thumbnail(id, file) {
      if (!file?.size || file.size > 2 * 1024 * 1024 || !['image/png','image/jpeg'].includes(file.type))
        throw Error('2MB 이하의 JPG·PNG를 선택하세요.');
      await channel(); await video(id);
      return request(media + 'thumbnails/set', {videoId:id, uploadType:'media'}, 'POST', file);
    },
    async comments(videoId, parentId, pageToken = '') {
      await video(videoId);
      return request(root + (parentId ? 'comments' : 'commentThreads'), {part:'snippet', textFormat:'plainText',
        ...(parentId ? {parentId} : {videoId}), pageToken, maxResults:30});
    },
    async reply(videoId, parentId, textOriginal, reviewedText) {
      await channel(); await video(videoId);
      const {items} = await request(root+'comments', {part:'snippet', id:parentId, textFormat:'plainText'});
      if (!items?.[0] || typeof reviewedText !== 'string' || items[0].snippet.textDisplay !== reviewedText ||
          items[0].snippet.videoId !== videoId || items[0].snippet.parentId)
        throw Error('대상 댓글이 변경되었거나 삭제되었습니다.');
      return request(root + 'comments', {part:'snippet'}, 'POST', {snippet:{parentId,textOriginal}});
    },
    async report(startDate, endDate, dimension = '', startIndex = 1) {
      if (!startDate || !endDate || startDate > endDate) throw Error('조회 기간을 확인하세요.');
      return request(reports, {ids:'channel==' + owner.id, startDate, endDate, metrics:metrics.join(','),
        ...(dimension && {dimensions:dimension, sort:dimension === 'video' ? '-views' : 'day'}), maxResults:50, startIndex});
    },
  };
}
