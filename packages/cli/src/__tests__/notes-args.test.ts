import { describe, expect, it } from 'vitest';
import { __testing } from '../notes.js';

// 잘못된 인자는 "커밋 없음" 으로 조용히 끝나지 않고 오류로 멈춘다.
describe('notes 인자', () => {
  it('기본값과 정상 인자', () => {
    expect(__testing.parseArgs([])).toMatchObject({ to: 'HEAD', limit: 30 });
    expect(__testing.parseArgs(['--from', 'v1.0.0', '--limit', '5'])).toMatchObject({ from: 'v1.0.0', limit: 5 });
  });

  it.each([['abc'], ['0'], ['-3'], ['2.5'], ['10001'], ['99999999999999999999']])('--limit %s 는 오류', (value) => {
    expect(__testing.parseArgs(['--limit', value])).toHaveProperty('error');
  });

  it('값 없는 --limit 도 오류', () => {
    expect(__testing.parseArgs(['--limit'])).toHaveProperty('error');
  });

  it("'-' 로 시작하는 --from / --to 는 오류", () => {
    expect(__testing.parseArgs(['--from', '--output=x'])).toHaveProperty('error');
    expect(__testing.parseArgs(['--to', '-x'])).toHaveProperty('error');
  });
});

// --apply 는 원격 앱 목록에서 대상을 고른다. 예전엔 첫 번째 앱에 조용히 적용해서, 앱이 둘 이상이면
// 다른 앱의 릴리즈 노트를 덮어쓸 수 있었다.
describe('notes --apply 대상 앱', () => {
  it('로컬 초안 모드는 원격 적용이나 앱 지정을 거부한다', () => {
    expect(__testing.parseArgs(['--local'])).toMatchObject({ local: true, apply: false });
    expect(__testing.parseArgs(['--local', '--apply'])).toHaveProperty('error');
    expect(__testing.parseArgs(['--local', '--app', 'example'])).toHaveProperty('error');
  });
  it('--app 을 읽는다', () => {
    expect(__testing.parseArgs(['--apply', '--app', 'app_2'])).toMatchObject({ apply: true, appId: 'app_2' });
  });

  it.each([[['--app']], [['--app', '--apply']], [['--app', '']]])('값 없는 --app 은 오류 (%j)', (argv) => {
    expect(__testing.parseArgs(argv)).toHaveProperty('error');
  });

  it('앱이 하나면 그 앱을 고른다', () => {
    expect(__testing.pickSingleApp(JSON.stringify([{ id: 'app_1', name: 'One' }]))).toEqual({ app: { id: 'app_1', name: 'One' } });
  });

  it('앱이 여럿이면 고르지 않고 목록과 함께 --app 을 요구한다', () => {
    const r = __testing.pickSingleApp(JSON.stringify([{ id: 'app_1', name: 'One' }, { id: 'app_2', packageName: 'com.example.two' }]));
    expect(r).toHaveProperty('error');
    const error = (r as { error: string }).error;
    expect(error).toContain('--app');
    expect(error).toContain('app_1  One');
    expect(error).toContain('app_2  com.example.two');
  });

  it.each([['[]'], ['not json'], ['{}']])('앱 목록이 비었거나 형식이 다르면(%s) 고르지 않는다', (text) => {
    expect(__testing.pickSingleApp(text)).toHaveProperty('error');
  });
});
