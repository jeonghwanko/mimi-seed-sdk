import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readPlay, writeApple, writePlay } from '../sync/stores.js';
import { readCloud, writeCloud } from '../sync/cloud.js';
import { empty, hash } from '../sync/model.js';

const api = vi.hoisted(() => ({
  listing:vi.fn(), patch:vi.fn(), commit:vi.fn(), remove:vi.fn(), upload:vi.fn(), select:vi.fn(),
  info:vi.fn(), version:vi.fn(), cloudPatch:vi.fn(), cloudRead:vi.fn(), create:vi.fn(),
  listImages:vi.fn(), deleteAll:vi.fn(), playUpload:vi.fn(),
}));
vi.mock('../helpers.js', () => ({requireAuth:async () => ({}), requirePlayStoreAuth:async () => ({})}));
vi.mock('../lib/googleapis-lite.js', () => ({ google:{
  androidpublisher: () => ({edits:{
    insert:async () => ({data:{id:'edit'}}), commit:api.commit, delete:api.remove,
    listings:{get:api.listing,patch:api.patch},
    images:{list:api.listImages,deleteall:api.deleteAll},
  }}),
  firebase: () => ({projects:{iosApps:{get:api.cloudRead,patch:api.cloudPatch}}}),
  analyticsadmin: () => ({properties:{dataStreams:{get:api.cloudRead,patch:api.cloudPatch}}}),
  admob: () => ({accounts:{adUnits:{create:api.create}}}),
}}));
vi.mock('../playstore/images.js', () => ({uploadImageInEdit:api.playUpload}));
vi.mock('../appstore/release-target.js', () => ({selectEditableAppStoreVersion:api.select}));
vi.mock('../appstore/apps.js', () => ({updateAppInfoLocalization:api.info}));
vi.mock('../appstore/versions.js', () => ({updateVersionLocalization:api.version}));
vi.mock('../appstore/screenshots.js', () => ({uploadScreenshot:api.upload}));

const play = {service:'playstore' as const,id:'play',locale:'en-US',packageName:'com.example.app',images:[]};
const ios = {service:'appstore' as const,id:'ios',locale:'en-US',appId:'123',version:'1.0',images:[]};

beforeEach(() => {
  vi.clearAllMocks();
  api.listing.mockResolvedValue({data:{language:'en-US',title:'Old',video:'preserve'}});
});

describe('동기화 API 경계', () => {
  it('Play 조회는 커밋하지 않고 제목만 바꾸면 영상을 보존한다',async () => {
    const before = await readPlay(play);
    expect(api.commit).not.toHaveBeenCalled();
    expect(api.remove).toHaveBeenCalledOnce();
    await writePlay(play,before,{...before,fields:{...before.fields,title:'New'}},'');
    expect(api.patch.mock.calls[0][0].requestBody).toEqual({title:'New'});
    expect(api.commit).toHaveBeenCalledOnce();
  });

  it('Play 스크린샷 추가 시 기존 그룹을 삭제하거나 재업로드하지 않는다',async () => {
    const t = {...play,images:['phoneScreenshots' as const]};
    const before = await readPlay(play);
    before.images.phoneScreenshots = ['a.png'];
    before.bytes.set('a.png',Buffer.from('a'));
    const after = {...before,images:{phoneScreenshots:['a.png','b.png']},bytes:new Map(before.bytes)};
    after.bytes.set('b.png',Buffer.from('b'));
    api.listImages.mockResolvedValueOnce({data:{images:[{sha256:hash('a')}]}});
    api.playUpload.mockResolvedValueOnce({sha256:hash('b')});
    await writePlay(t,before,after,'');
    expect(api.deleteAll).not.toHaveBeenCalled();
    expect(api.playUpload).toHaveBeenCalledOnce();
    expect(api.playUpload.mock.calls[0].at(-1)).toBe('b.png');
    expect(api.commit).toHaveBeenCalledOnce();
  });

  it('편집 세션 내부에서도 원격 변경을 감지한다',async () => {
    const before = await readPlay(play);
    api.listing.mockResolvedValue({data:{language:'en-US',title:'Other'}});
    await expect(writePlay(play,before,before,'')).rejects.toThrow('play_changed');
    expect(api.commit).not.toHaveBeenCalled();
    expect(api.patch).not.toHaveBeenCalled();
  });

  it('Apple은 지정한 버전만 허용하며 앱 정보와 버전별 문구를 분리한다',async () => {
    const before = {...empty(),observed:{versionId:'version',appInfoLocalizationId:'info',localizationId:'loc'},
      fields:{name:'Old',keywords:'A'}};
    const after = {...before,fields:{name:'New',keywords:'B'}};
    api.select.mockResolvedValueOnce({status:'selected',version:{id:'other'}});
    await expect(writeApple(ios,before,after,'')).rejects.toThrow('ios_not_editable');
    expect(api.info).not.toHaveBeenCalled();
    api.select.mockResolvedValue({status:'selected',version:{id:'version'}});
    await writeApple(ios,before,after,'');
    expect(api.info).toHaveBeenCalledWith('info',{name:'New'});
    expect(api.version).toHaveBeenCalledWith('loc',{keywords:'B'});
    api.upload.mockResolvedValueOnce({id:'created'});
    const receipt = await writeApple({...ios,images:['APP_IPHONE_67']},
      {...before,images:{APP_IPHONE_67:['old.png']}},
      {...before,images:{APP_IPHONE_67:['old.png','new.png']}},'');
    expect(receipt).toEqual({'APP_IPHONE_67.2':'created'});
    expect(api.upload).toHaveBeenCalledOnce();
  });

  it('Firebase는 키를 내보내지 않고 etag를 보존하며 이름만 수정한다',async () => {
    const t = {service:'firebase' as const,id:'fb',projectId:'my-app-prod',appId:'1:123:ios:abc'};
    api.cloudRead.mockResolvedValue({data:{...t,displayName:'Old',etag:'etag',apiKeyId:'omit',state:'ACTIVE'}});
    const before = await readCloud(t);
    expect(JSON.stringify(before)).not.toContain('omit');
    await writeCloud(t,before,{...before,fields:{displayName:'New'}});
    expect(api.cloudPatch).toHaveBeenCalledWith(expect.objectContaining({updateMask:'displayName',
      requestBody:{displayName:'New',etag:'etag'}}));
  });

  it('GA4 공유 속성에서 스트림 하나만 대상으로 삼는다',async () => {
    const t = {service:'ga4' as const,id:'ga',propertyId:'123',streamId:'456'};
    const name = 'properties/123/dataStreams/456';
    api.cloudRead.mockResolvedValue({data:{name,type:'IOS_APP_DATA_STREAM',displayName:'Old'}});
    const before = await readCloud(t);
    await writeCloud(t,before,{...before,fields:{displayName:'New'}});
    expect(api.cloudPatch).toHaveBeenCalledWith(expect.objectContaining({name,updateMask:'displayName',
      requestBody:{displayName:'New'}}));
  });

  it('AdMob 보상형 생성 시 보상 정보를 전달하고 자동 재시도하지 않는다',async () => {
    const t = {service:'admob' as const,id:'ads',accountId:'pub-123',appId:'ca-app-pub-123~456'};
    const rewardSettings = {unitType:'Energy',unitAmount:'5'};
    api.create.mockResolvedValueOnce({data:{appId:t.appId,adUnitId:'ca-app-pub-123/789'}});
    const receipt = await writeCloud(t,empty(),{...empty(),createUnits:[{displayName:'Reward',adFormat:'REWARDED',rewardSettings}]});
    expect(receipt).toEqual({'created.0':'ca-app-pub-123/789'});
    expect(api.create).toHaveBeenCalledWith(expect.objectContaining({parent:'accounts/pub-123',
      requestBody:expect.objectContaining({appId:t.appId,rewardSettings})}), {retry:false});
  });
});
