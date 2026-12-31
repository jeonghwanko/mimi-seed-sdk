import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runSync } from '../sync/run.js';
import { config, empty, localSchema, type Adapter, type Local, type Snapshot, type Target } from '../sync/model.js';
import { append, download } from '../sync/images.js';

const play = {id:'play',service:'playstore',packageName:'com.example.app',locale:'en-US',images:['icon']};
const ga = {id:'data',service:'ga4',propertyId:'123',streamId:'456'};
const ads = {id:'ads',service:'admob',accountId:'pub-123',appId:'ca-app-pub-123~456'};
let root: string;
const remote = new Map<string,Snapshot>();
const read = vi.fn(async (t: Target) => remote.get(t.id)!);
const write = vi.fn<Adapter['write']>(async (t, _before, after) => { remote.set(t.id, after); });
const run = (...args: string[]) => runSync(args, root, {read,write});
function init(...targets: unknown[]) {
  fs.writeFileSync(path.join(root,'mimi-sync.json'), JSON.stringify({targets}));
}
function edit(id: string, fn: (state: Local) => void) {
  const file = path.join(root,'mimi-sync',id,'state.json');
  const state = localSchema.parse(JSON.parse(fs.readFileSync(file,'utf8')));
  fn(state);
  fs.writeFileSync(file,JSON.stringify(state));
}
async function approve() {
  const result = await run('diff');
  if (!('approval' in result) || !result.approval) throw Error('No plan');
  return ['apply','--approve',result.approval,'--yes'];
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(),'sync-test-'));
  remote.clear();
  remote.set('data',{...empty(),fields:{displayName:'Old'}});
  remote.set('play',{...empty(),fields:{title:'Example'},images:{icon:[]}});
  remote.set('ads',empty());
  init(ga);
});
afterEach(() => {
  fs.rmSync(root,{recursive:true,force:true});
  vi.clearAllMocks();
});

describe('게임별 동기화', () => {
  it.each(['config_changed','local_changed'])('마지막 조회 중 변경도 쓰기 전에 감지한다 %s', async reason => {
    await run('pull');
    edit('data',s => { s.fields.displayName = 'New'; });
    const args = await approve();
    read.mockImplementationOnce(async () => remote.get('data')!).mockImplementationOnce(async () => {
      if (reason === 'config_changed') init({...ga,streamId:'789'});
      else edit('data',s => { s.fields.displayName = 'Revised'; });
      return remote.get('data')!;
    });
    await expect(run(...args)).rejects.toThrow(reason);
    expect(write).not.toHaveBeenCalled();
  });

  it('동시에 시작한 두 번째 요청은 원격 조회 전에 차단하고 종료 후 잠금을 푼다', async () => {
    let release!: () => void;
    const wait = new Promise<void>(resolve => { release = resolve; });
    read.mockImplementationOnce(async () => { await wait; return remote.get('data')!; });
    const first = run('pull');
    try {
      await expect(run('pull')).rejects.toThrow('sync_in_progress');
      expect(read).toHaveBeenCalledOnce();
    } finally { release(); await first; }
    expect((await run('diff')).status).toBe('clean');
  });

  it('Apple 스크린샷 개수가 같아도 업로드한 ID와 다르면 성공으로 처리하지 않는다', async () => {
    const type = 'APP_IPHONE_67';
    init({id:'ios',service:'appstore',appId:'123',version:'1.0',locale:'ko',images:[type]});
    remote.set('ios',{...empty(),images:{[type]:[]},observed:{state:'PREPARE_FOR_SUBMISSION'}});
    await run('pull');
    const name = type + '-01.png';
    const bytes = Buffer.alloc(64);
    Buffer.from('89504e470d0a1a0a','hex').copy(bytes);
    bytes.writeUInt32BE(1290,16);
    bytes.writeUInt32BE(2796,20);
    fs.writeFileSync(path.join(root,'mimi-sync/ios',name),bytes);
    edit('ios',s => { s.images[type].push(name); });
    write.mockImplementationOnce(async (_,before,after) => {
      remote.set('ios',{...after,observed:{...before.observed,[type+'.1']:'other'}});
      return {[type+'.1']:'uploaded'};
    });
    await expect(run(...await approve())).rejects.toThrow('verify_apple_images');
  });

  it('최신본을 가져와 변경을 검토하고 승인한 대상만 반영한 뒤 다시 읽는다', async () => {
    init(play,ga);
    expect(await run('pull','--only','data')).toEqual({status:'pulled',targets:['data']});
    expect(read).toHaveBeenCalledTimes(1);
    init(ga);
    expect((await run('diff')).status).toBe('clean');
    edit('data', s => { s.fields.displayName = 'New'; });
    expect(await run('apply')).toEqual(await run('diff'));
    expect(write).not.toHaveBeenCalled();
    const args = await approve();
    expect((await run(...args)).status).toBe('applied');
    expect((await run('diff')).status).toBe('clean');
    await expect(run(...args)).rejects.toThrow('review_changed');
    expect(write).toHaveBeenCalledTimes(1);
  });

  it('승인 후 원격 또는 로컬 변경과 다른 대상의 승인을 거부한다', async () => {
    await run('pull');
    edit('data',s => { s.fields.displayName = 'New'; });
    const args = await approve();
    edit('data',s => { s.fields.displayName = 'Newer'; });
    await expect(run(...args)).rejects.toThrow('review_changed');
    remote.get('data')!.fields.displayName = 'Changed online';
    expect((await run('diff')).status).toBe('blocked');
    await expect(run(...args)).rejects.toThrow('review_changed');
    init({...ga,streamId:'789'});
    await expect(run('pull','--force')).rejects.toThrow('target_mismatch');
    expect(write).not.toHaveBeenCalled();
  });

  it('수정한 원본과 관리 대상 이외 파일을 보호한다', async () => {
    await run('pull');
    edit('data',s => { s.fields.displayName = 'Local'; });
    await expect(run('pull')).rejects.toThrow('local_edits');
    await run('pull','--force');
    expect((await run('diff')).status).toBe('clean');
    fs.writeFileSync(path.join(root,'mimi-sync/data/notes.txt'),'mine');
    await expect(run('pull','--force')).rejects.toThrow('unexpected_or_missing_files');
  });

  it('파일명과 이미지 바이트를 검토하며 변경한 바이트를 기존 승인으로 올리지 않는다', async () => {
    init(play);
    const bytes = Buffer.alloc(24);
    Buffer.from('89504e470d0a1a0a','hex').copy(bytes);
    bytes.writeUInt32BE(512,16);
    bytes.writeUInt32BE(512,20);
    append(remote.get('play')!, 'icon', bytes);
    await run('pull');
    const file = path.join(root,'mimi-sync/play/icon-01.png');
    fs.appendFileSync(file, '1');
    const args = await approve();
    fs.appendFileSync(file, '2');
    await expect(run(...args)).rejects.toThrow('review_changed');
    expect(write).not.toHaveBeenCalled();
    edit('play',s => { s.images.icon = ['../outside.png']; });
    await expect(run('diff')).rejects.toThrow();
  });

  it('전체 대상 조회 실패 시 다른 게임 자료를 쓰지 않는다', async () => {
    init(ga,play);
    await run('pull');
    edit('data',s => { s.fields.displayName = 'New'; });
    const args = await approve();
    read.mockImplementationOnce(async () => remote.get('data')!).mockRejectedValueOnce(Error('not authorized'));
    await expect(run(...args)).rejects.toMatchObject({target:'play',completed:[],mayHaveWritten:false});
    expect(write).not.toHaveBeenCalled();
  });

  it('반영 후 검증 실패 시 원본을 보존하고 불확실한 상태를 알린다', async () => {
    await run('pull');
    edit('data',s => { s.fields.displayName = 'New'; });
    write.mockResolvedValueOnce(undefined);
    await expect(run(...await approve())).rejects.toMatchObject({target:'data',mayHaveWritten:true});
    await expect(run('pull')).rejects.toThrow('local_edits');
  });

  it('기존 광고 단위 재생성을 막고 새 보상 단위를 검증한 뒤 요청 목록을 비운다', async () => {
    init(ads);
    const unit = {displayName:'Energy',adFormat:'REWARDED',rewardSettings:{unitAmount:'5',unitType:'energy'}} as const;
    await run('pull');
    edit('ads',s => { s.createUnits.push(unit); });
    write.mockImplementationOnce(async () => {
      remote.get('ads')!.observed = {'unit.1.displayName':'Energy','unit.1.adFormat':'REWARDED',
        'unit.1.unitType':'energy','unit.1.unitAmount':'5','unit.1.id':'ca-app-pub-123/1'};
      return {'created.0':'ca-app-pub-123/1'};
    });
    await run(...await approve());
    expect((await run('diff')).status).toBe('clean');
    edit('ads',s => { s.createUnits.push(unit); });
    expect((await run('diff')).status).toBe('blocked');
  });

  it('같은 이름의 다른 광고 단위로 요청을 완료하지 않는다', async () => {
    init(ads);
    await run('pull');
    edit('ads',s => { s.createUnits.push({displayName:'Banner',adFormat:'BANNER'}); });
    write.mockImplementationOnce(async () => {
      remote.get('ads')!.observed = {'unit.1.displayName':'Banner','unit.1.adFormat':'BANNER','unit.1.id':'ca-app-pub-123/1'};
      return {'created.0':'ca-app-pub-123/2'};
    });
    await expect(run(...await approve())).rejects.toThrow('verify_unit');
  });

  it('관찰값과 알 수 없는 필드의 수정을 차단한다', async () => {
    await run('pull');
    edit('data',s => { s.observed.secret = 'x'; });
    expect((await run('diff')).status).toBe('blocked');
    edit('data',s => { s.observed = {}; s.fields.extra = null; });
    expect((await run('diff')).status).toBe('blocked');
    await expect(run('apply','--yes')).rejects.toThrow('usage');
    expect(write).not.toHaveBeenCalled();
  });

  it('우회 경로·중복 대상·잘못된 옵션은 조회 전 거부한다', async () => {
    for (const row of [{...ga,id:'..'}, {...play,packageName:'../x'}, {...ga,profile:'../x'}, {...ads,accountId:'pub-456'}]) {
      expect(config.safeParse({targets:[row]}).success).toBe(false);
    }
    init(ga,{...ga,id:'another'});
    await expect(run('pull')).rejects.toThrow();
    await expect(run('diff','--force')).rejects.toThrow('usage');
    await expect(run('apply','--approve','a'.repeat(64))).rejects.toThrow('usage');
    await expect(run('apply','--only','data','--only','play')).rejects.toThrow('usage');
    expect(read).not.toHaveBeenCalled();
  });
  it('관리 폴더의 심볼릭 링크를 따라가지 않는다', async () => {
    fs.symlinkSync(root,path.join(root,'mimi-sync'),'junction');
    await expect(run('pull')).rejects.toThrow('unsafe_directory');
    expect(read).not.toHaveBeenCalled();
  });
  it('이미지는 서비스의 HTTPS 호스트로 한정한다', async () => {
    await expect(download('https://fake.invalid/icon.png',false)).rejects.toThrow('image_origin');
    await expect(download('https://example.mzstatic.com.invalid/icon.png',true)).rejects.toThrow('image_origin');
  });
});
