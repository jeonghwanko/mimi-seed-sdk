import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';

/**
 * AI 생성기의 **결정적인 부분**만 본다 — 모델 응답 품질이 아니라, 우리가 통제하는
 * 프롬프트 조립·파싱·폴백이다. 여기서 조용히 틀리면 사용자는 "AI 가 이상하게 썼네"로
 * 오해하고 원인을 못 찾는다.
 */

const mocks = vi.hoisted(() => ({ create: vi.fn() }));

vi.mock('@anthropic-ai/sdk', () => {
  class Anthropic {
    messages = { create: mocks.create };
  }
  return { Anthropic, default: Anthropic };
});

import { generateReviewReply, formatReviewReply } from '../ai/review.js';
import { generateReleaseNotesFromCommits, formatGeneratedNotes } from '../ai/notes.js';
import { requireApiKey, parseJsonResponse } from '../ai/client.js';

const reply = (text: string) => ({ content: [{ type: 'text', text }] });

beforeEach(() => {
  vi.clearAllMocks();
  process.env.ANTHROPIC_API_KEY = 'sk-ant-test';
});
afterEach(() => {
  delete process.env.ANTHROPIC_API_KEY;
});

describe('requireApiKey', () => {
  it('키가 없으면 설정 방법을 알려주고 멈춘다', async () => {
    delete process.env.ANTHROPIC_API_KEY;
    await expect(requireApiKey()).rejects.toThrow(/ANTHROPIC_API_KEY/);
  });
});

describe('parseJsonResponse', () => {
  it('설명 문장에 둘러싸인 JSON 도 꺼낸다 (모델이 자주 이렇게 답한다)', () => {
    expect(parseJsonResponse('네, 여기 있습니다:\n{ "reply": "고마워요" }\n필요하면 말씀하세요.')).toEqual({
      reply: '고마워요',
    });
  });

  it('JSON 이 아예 없으면 조용히 빈 값을 만들지 않고 멈춘다', () => {
    expect(() => parseJsonResponse('죄송합니다, 답변할 수 없습니다.')).toThrow(/파싱 실패/);
  });
});

describe('generateReviewReply', () => {
  /** 마지막 호출의 system + user 프롬프트. */
  function prompts() {
    const arg = mocks.create.mock.calls.at(-1)![0] as {
      system: string;
      messages: Array<{ content: string }>;
    };
    return { system: arg.system, user: arg.messages[0].content };
  }

  it('버그 키워드가 있으면 버그 리포트 지침을 넣는다', async () => {
    mocks.create.mockResolvedValue(reply('{"reply":"수정 중입니다"}'));

    await generateReviewReply({ reviewText: '업데이트 후 자꾸 crash 나요' });

    expect(prompts().user).toContain('버그 리포트입니다');
    // 이 도구는 수정이 배포됐는지 모른다 — 근거 없이 수정 · 일정을 약속하게 하지 않는다.
    expect(prompts().user).toContain('수정했다거나 언제 고쳐진다고는 쓰지 마세요');
    expect(prompts().user).not.toContain('수정 예정');
  });

  it('칭찬 리뷰는 긍정 지침으로 간다', async () => {
    mocks.create.mockResolvedValue(reply('{"reply":"감사합니다"}'));

    await generateReviewReply({ reviewText: '정말 최고예요' });

    expect(prompts().user).toContain('긍정적인 리뷰입니다');
  });

  it('분류에 걸리지 않으면 중립으로 떨어진다', async () => {
    mocks.create.mockResolvedValue(reply('{"reply":"피드백 감사합니다"}'));

    await generateReviewReply({ reviewText: '그냥 그래요' });

    expect(prompts().user).toContain('중립적인 리뷰입니다');
  });

  it('tone / language / developerName 이 system 프롬프트에 반영된다', async () => {
    mocks.create.mockResolvedValue(reply('{"reply":"Thanks"}'));

    await generateReviewReply({
      reviewText: 'ok',
      tone: 'brief',
      language: 'en',
      developerName: 'Example Team',
    });

    const { system } = prompts();
    expect(system).toContain('영어로');
    expect(system).toContain('2~3문장으로 간결하게');
    expect(system).toContain('Example Team');
  });

  it('모르는 tone 은 friendly 로 폴백한다 (프롬프트에 undefined 를 흘리지 않는다)', async () => {
    mocks.create.mockResolvedValue(reply('{"reply":"hi"}'));

    await generateReviewReply({ reviewText: 'ok', tone: 'nonexistent' });

    expect(prompts().system).toContain('친근하고 따뜻하게');
    expect(prompts().system).not.toContain('undefined');
  });

  it('별점을 주면 별 표기를 함께 보낸다', async () => {
    mocks.create.mockResolvedValue(reply('{"reply":"감사합니다"}'));

    await generateReviewReply({ reviewText: 'ok', rating: 4 });

    expect(prompts().user).toContain('★★★★☆ (4/5)');
  });

  it('결과에 사람이 검토하라는 경고를 항상 붙인다', async () => {
    mocks.create.mockResolvedValue(reply('{"reply":"초안입니다"}'));

    const r = await generateReviewReply({ reviewText: 'ok' });

    expect(r.suggested).toBe('초안입니다');
    expect(r.note).toMatch(/검토/);
    // 게시 전 확인을 요구하는 문구가 사라지면 에이전트가 그대로 올릴 수 있다.
    const output = formatReviewReply(r);
    expect(output).toContain('원래 스토어');
    expect(output).toContain('명시 승인');
    expect(output).not.toMatch(/(?:playstore|appstore)_reply_review/);
  });

  // 수정에 대해 말해도 되는 범위는 도구가 스토어에서 확인한 근거로만 정해진다.
  describe('수정 근거', () => {
    const evidence = (claim: 'none' | 'rolling_out' | 'shipped' | 'reviewer_has_fix') =>
      ({ claim, store: 'playstore' as const, fixedIn: '373', observed: 'store said so' });

    it.each([
      ['shipped', '수정이 든 버전(최신 버전)이 스토어에 배포됐습니다', '해결됐다고 단정하지는 마세요'],
      ['rolling_out', '순차 배포 중입니다', '해결됐다고 단정하지 마세요'],
      ['reviewer_has_fix', '이미 수정이 든 버전(최신 버전) 이상', '업데이트하면 해결된다고 쓰지 말고'],
      ['none', '수정이 배포됐다는 근거가 없습니다', '언제 고쳐진다고 쓰지 마세요'],
    ] as const)('%s 이면 그 범위만 허용하는 지침을 감정 지침 뒤에 붙인다', async (claim, allowed, limit) => {
      mocks.create.mockResolvedValue(reply('{"reply":"ok"}'));
      await generateReviewReply({ reviewText: '업데이트 후 crash 나요', evidence: evidence(claim) });
      const user = prompts().user;
      expect(user).toContain(allowed);
      expect(user).toContain(limit);
      expect(user.indexOf('버그 리포트입니다')).toBeLessThan(user.indexOf(allowed));
      // Play versionCode 는 사용자가 모르는 내부 번호라 프롬프트에 넣지 않는다.
      expect(user).not.toContain('373');
      // 근거가 있으면 버그 리포트 지침의 "수정 · 일정을 쓰지 말라"와 근거 지침이 부딪치지 않는다.
      if (claim !== 'none') expect(user).not.toContain('수정했다거나 언제 고쳐진다고는 쓰지 마세요');
    });

    it('근거가 없으면 부정 리뷰에도 수정 · 일정을 쓰지 말라는 지침이 붙는다', async () => {
      mocks.create.mockResolvedValue(reply('{"reply":"ok"}'));
      await generateReviewReply({ reviewText: '별로예요 실망', tone: 'professional' });
      expect(prompts().user).toContain('수정이 배포됐다는 근거가 없습니다');
    });

    it('App Store 근거는 사용자에게 보이는 버전명을 그대로 쓴다', async () => {
      mocks.create.mockResolvedValue(reply('{"reply":"ok"}'));
      await generateReviewReply({ reviewText: 'crash', evidence: { claim: 'shipped', store: 'appstore', fixedIn: '1.4.9', observed: 'x' } });
      expect(prompts().user).toContain('수정이 든 버전(1.4.9)');
    });

    it('근거가 있으면 결과에 확인 내용과 사용자 진술을 구분해 보여준다', async () => {
      mocks.create.mockResolvedValue(reply('{"reply":"ok"}'));
      const out = formatReviewReply(await generateReviewReply({ reviewText: 'crash', evidence: evidence('shipped') }));
      expect(out).toContain('─── 수정 근거 ───');
      expect(out).toContain('스토어 확인: store said so');
      expect(out).toContain('사용자 진술(확인 안 됨): 수정이 373에 들어 있음');
    });

    it('근거가 없으면 근거 블록을 만들지 않는다', async () => {
      mocks.create.mockResolvedValue(reply('{"reply":"ok"}'));
      const out = formatReviewReply(await generateReviewReply({ reviewText: 'crash' }));
      expect(out).not.toContain('수정 근거');
    });
  });
});

describe('generateReleaseNotesFromCommits', () => {
  const commits = [{ message: 'feat: 로그인 추가', author: 'a', date: '2026-07-01T00:00:00Z' }];

  it('요청한 톤만 프롬프트에 넣는다', async () => {
    mocks.create.mockResolvedValue(reply('{"tones":[]}'));

    await generateReleaseNotesFromCommits(commits, { tones: ['concise'] });

    const prompt = (mocks.create.mock.calls.at(-1)![0] as { messages: Array<{ content: string }> })
      .messages[0].content;
    expect(prompt).toContain('"name": "concise"');
    expect(prompt).not.toContain('"name": "marketing"');
  });

  it('locales 를 안 주면 localized 블록을 아예 넣지 않는다', async () => {
    mocks.create.mockResolvedValue(reply('{"tones":[]}'));

    await generateReleaseNotesFromCommits(commits, {});

    const prompt = (mocks.create.mock.calls.at(-1)![0] as { messages: Array<{ content: string }> })
      .messages[0].content;
    expect(prompt).not.toContain('localized');
  });

  it('모델이 tones 를 빼먹어도 빈 배열로 안전하게 돌려준다', async () => {
    mocks.create.mockResolvedValue(reply('{"localized":{}}'));

    const r = await generateReleaseNotesFromCommits(commits, {});

    expect(r.tones).toEqual([]);
    expect(r.localized).toEqual({});
    expect(r.rawCommitsUsed).toBe(1);
  });

  it('커밋 50개를 넘으면 잘라 보낸다 (프롬프트 폭주 방지)', async () => {
    mocks.create.mockResolvedValue(reply('{"tones":[]}'));
    const many = Array.from({ length: 60 }, (_, i) => ({ message: `commit-${i}` }));

    const r = await generateReleaseNotesFromCommits(many, {});

    const prompt = (mocks.create.mock.calls.at(-1)![0] as { messages: Array<{ content: string }> })
      .messages[0].content;
    expect(prompt).toContain('commit-49');
    expect(prompt).not.toContain('commit-50');
    expect(r.rawCommitsUsed).toBe(50);
    expect(r.rawCommitsGiven).toBe(60);
    expect(formatGeneratedNotes(r)).toContain('받은 커밋 60개 중 앞 50개만 분석');
  });
});

describe('formatGeneratedNotes', () => {
  it('톤 라벨을 한국어로 붙이고 다국어 블록을 뒤에 둔다', () => {
    const out = formatGeneratedNotes({
      tones: [{ name: 'concise', text: '- 로그인 추가' }],
      localized: { en: '- Added login' },
      rawCommitsUsed: 3,
    });

    expect(out).toContain('커밋 3개 분석');
    expect(out).toContain('─── 간결한 버전 ───');
    expect(out).toContain('[en]');
    expect(out.indexOf('간결한 버전')).toBeLessThan(out.indexOf('다국어'));
  });

  it('다국어가 없으면 빈 섹션을 만들지 않는다', () => {
    const out = formatGeneratedNotes({ tones: [], localized: {}, rawCommitsUsed: 0 });
    expect(out).not.toContain('다국어');
    expect(out).not.toContain('⚠');
  });
});
