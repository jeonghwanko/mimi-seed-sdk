import { catalog } from '#core/lang.js';

export const M = catalog(
  {
    duplicateTarget: (p: string) => `${p} 가 targets 에 두 번 있습니다.`,
    notConnected: (msg: string) => `연결되지 않았습니다: ${msg} — 연결하거나, 이 플랫폼을 targets 에서 빼고 나머지만 보내세요.`,
    textTooLong: (platform: string, max: number, len: number) => `본문이 ${max}자를 넘습니다 (${len}자). ${platform}.text 로 따로 지정하세요.`,
    textRequired: '본문(text)이 비어 있습니다.',
    needsImages: (p: string, max: number) => `${p} 는 이미지가 필요합니다 (1~${max}장의 public HTTPS imageUrls). 텍스트·영상 게시는 지원하지 않습니다.`,
    tooManyImages: (max: number, n: number) => `이미지가 너무 많습니다 (${n}장, 최대 ${max}장).`,
    imageAndVideo: 'Threads 는 이미지와 영상을 한 게시물에 함께 올릴 수 없습니다. imageUrls 와 videoUrl 중 하나만 주세요.',
    retired: 'YouTube는 별도 로컬 앱에서만 사용할 수 있습니다.',
    tiktokPlan: 'TikTok 은 tiktok_business_plan_video_post 로 만든 planId 가 필요합니다 (tiktok.planId).',
    tiktokPlanInvalid: (msg: string) => `TikTok 계획을 쓸 수 없습니다: ${msg}`,
    previousUnknown: (p: string, at: string) =>
      `이전 시도(${at})의 결과를 알 수 없습니다 — 게시됐을 수 있습니다. ${p} 에서 직접 확인하세요. 올라가 있다면 markPosted: [{ "platform": "${p}", "at": "${at}" }], 없다면 resendUnknown: [{ "platform": "${p}", "at": "${at}" }] 를 더해 보내세요.`,
    resendingUnknown: (at: string) => `이전 시도(${at})의 결과를 알 수 없었지만 확인 후 다시 보냄 (resendUnknown)`,
    accountPending: (p: string, at: string) =>
      `${p} 계정에 결과를 알 수 없는 이전 게시(${at})가 있습니다 — 내용이 달라도 막습니다. ${p} 에서 직접 확인하세요. 올라가 있다면 markPosted: [{ "platform": "${p}", "at": "${at}" }], 없다면 resendUnknown: [{ "platform": "${p}", "at": "${at}" }] 를 더해 보내세요.`,
    reposting: (at: string) => `같은 내용이 이미 게시됨 (${at}) — repost 로 다시 게시`,
    alreadyPostedHint: (p: string, at: string) => `이미 게시됨 (${at}) — 건너뜀. 일부러 다시 올리려면 repost: [{ "platform": "${p}", "at": "${at}" }]`,
    alreadyPostedTikTok: (at: string) => `이미 게시됨 (${at}) — 건너뜀. TikTok 에 다시 올리려면 tiktok_business_plan_video_post 로 새 계획을 만드세요.`,
    pendingNotCleared: (reason: string) => `(계정의 진행 중 표시를 지우지 못했습니다: ${reason}. 다음 호출에서 이 계정이 막히면 표시 파일을 확인하세요.)`,
    accountUnresolved: (p: string) => `${p} 의 대상 계정을 확인할 수 없습니다 (연결 또는 옵션을 확인하세요).`,
    previousUnknownTikTok: (at: string) =>
      `이전 시도(${at})의 결과를 알 수 없습니다 — 게시됐을 수 있습니다. tiktok 에서 직접 확인하세요. 올라가 있다면 markPosted: [{ "platform": "tiktok", "at": "${at}" }] 를 더해 보내세요. 없다면 TikTok 은 같은 계획을 다시 게시하지 않으니, tiktok_business_plan_video_post 로 새 계획을 만들어 그 planId 와 resendUnknown: [{ "platform": "tiktok", "at": "${at}" }] 로 보내세요.`,
    accountPendingTikTok: (at: string) =>
      `tiktok 계정에 결과를 알 수 없는 이전 게시(${at})가 있습니다 — 내용이 달라도 막습니다. tiktok 에서 직접 확인하세요. 올라가 있다면 markPosted: [{ "platform": "tiktok", "at": "${at}" }] 를 더해 보내세요. 없다면 TikTok 은 같은 계획을 다시 게시하지 않으니, tiktok_business_plan_video_post 로 새 계획을 만들어 그 planId 와 resendUnknown: [{ "platform": "tiktok", "at": "${at}" }] 로 보내세요.`,
    failedUnrecorded: (p: string, at: string, reason: string) =>
      `거부되어 게시되지 않았지만 그 결과를 기록하지 못했습니다 (${reason}). 다음 호출에서 이 계정은 "결과 알 수 없음"으로 막힙니다. 올라간 것이 없으니 resendUnknown: [{ "platform": "${p}", "at": "${at}" }] 를 더해 다시 보내세요.`,
    markNeedsAccount: (p: string) => `markPosted 를 기록하려면 ${p} 의 대상 계정을 확인할 수 있어야 합니다 (연결 또는 옵션을 확인하세요).`,
    pendingTakenOver: '(이 호출의 잠금이 오래 멈춘 사이 다른 호출이 이 계정에 게시를 시작해 계정 표시를 바꿨습니다. 이 결과는 계정 표시에 남지 않았으니 플랫폼에서 직접 확인하세요.)',
    postedUnrecorded: (p: string, at: string, reason: string) =>
      `게시됐지만 기록하지 못했습니다 (${reason}). 다음 호출에서 이 계정은 "결과 알 수 없음"으로 막힙니다. ${p} 에서 게시물을 확인한 뒤 markPosted: [{ "platform": "${p}", "at": "${at}" }] 를 넘기면 풀립니다.`,
    preflightFailed: (p: string, msg: string) => `게시 전 확인 실패 (${p}): ${msg}`,
    notSentPreflight: (p: string) => `보내지 않음: ${p} 의 게시 전 확인이 실패해 어느 플랫폼에도 게시하지 않았습니다.`,
    markedPosted: (at: string) => `이전 게시(${at})는 확인 결과 올라가 있음 — 게시됨으로 기록`,
    planBlocked: '검증을 통과하지 못한 계획은 게시하지 않습니다.',
    notSentNoLedger: (reason: string) => `게시 기록을 쓸 수 없어 보내지 않았습니다 (${reason}). 기록 문제를 고친 뒤 다시 보내세요.`,
    tiktokCaption: '캡션은 TikTok 계획에 저장된 값을 씁니다 (text 무시).',
  },
  {
    duplicateTarget: (p: string) => `${p} is listed twice in targets.`,
    notConnected: (msg: string) => `Not connected: ${msg} — connect it, or drop this platform from targets to post to the others.`,
    textTooLong: (platform: string, max: number, len: number) => `The text is over ${max} characters (${len}). Set ${platform}.text separately.`,
    textRequired: 'The text is empty.',
    needsImages: (p: string, max: number) => `${p} needs images (1–${max} public HTTPS imageUrls). Text-only and video posts are not supported.`,
    tooManyImages: (max: number, n: number) => `Too many images (${n}, at most ${max}).`,
    imageAndVideo: 'Threads cannot post images and a video together. Pass either imageUrls or videoUrl.',
    retired: 'YouTube is available only in the standalone app.',
    tiktokPlan: 'TikTok needs a planId made by tiktok_business_plan_video_post (tiktok.planId).',
    tiktokPlanInvalid: (msg: string) => `Cannot use the TikTok plan: ${msg}`,
    previousUnknown: (p: string, at: string) =>
      `The outcome of the previous attempt (${at}) is unknown — it may have been posted. Check ${p}: if it is there, send with markPosted: [{ "platform": "${p}", "at": "${at}" }]; if not, with resendUnknown: [{ "platform": "${p}", "at": "${at}" }].`,
    resendingUnknown: (at: string) => `the previous attempt (${at}) had an unknown outcome; resending after a check (resendUnknown)`,
    accountPending: (p: string, at: string) =>
      `This ${p} account has an earlier send (${at}) whose outcome is unknown — blocked even for different content. Check ${p}: if it is there, send with markPosted: [{ "platform": "${p}", "at": "${at}" }]; if not, with resendUnknown: [{ "platform": "${p}", "at": "${at}" }].`,
    reposting: (at: string) => `the same content was already posted (${at}) — posting it again (repost)`,
    alreadyPostedHint: (p: string, at: string) => `already posted (${at}) — skipped. To post it again on purpose: repost: [{ "platform": "${p}", "at": "${at}" }]`,
    alreadyPostedTikTok: (at: string) => `already posted (${at}) — skipped. To post to TikTok again, make a new plan with tiktok_business_plan_video_post.`,
    pendingNotCleared: (reason: string) => `(The account's pending marker could not be cleared: ${reason}. If the next call is blocked for this account, check that file.)`,
    accountUnresolved: (p: string) => `Cannot tell which ${p} account to post to (check its connection or options).`,
    previousUnknownTikTok: (at: string) =>
      `The outcome of the previous attempt (${at}) is unknown — it may have been posted. Check tiktok: if it is there, send with markPosted: [{ "platform": "tiktok", "at": "${at}" }]. If not, TikTok will not publish the same plan again: make a new plan with tiktok_business_plan_video_post and send its planId with resendUnknown: [{ "platform": "tiktok", "at": "${at}" }].`,
    accountPendingTikTok: (at: string) =>
      `This tiktok account has an earlier send (${at}) whose outcome is unknown — blocked even for different content. Check tiktok: if it is there, send with markPosted: [{ "platform": "tiktok", "at": "${at}" }]. If not, TikTok will not publish the same plan again: make a new plan with tiktok_business_plan_video_post and send its planId with resendUnknown: [{ "platform": "tiktok", "at": "${at}" }].`,
    failedUnrecorded: (p: string, at: string, reason: string) =>
      `Refused, so nothing was posted, but that could not be recorded (${reason}). The next call will find this account blocked as "outcome unknown". Nothing went out, so send again with resendUnknown: [{ "platform": "${p}", "at": "${at}" }].`,
    markNeedsAccount: (p: string) => `To record markPosted, the ${p} account must be resolvable (check its connection or options).`,
    pendingTakenOver: '(While this call\'s lock was stalled, another call started publishing to this account and replaced its marker. This outcome is not on the marker: check the platform directly.)',
    postedUnrecorded: (p: string, at: string, reason: string) =>
      `Posted, but it could not be recorded (${reason}). The next call will find this account blocked as "outcome unknown". Check the post on ${p}, then pass markPosted: [{ "platform": "${p}", "at": "${at}" }] to clear it.`,
    preflightFailed: (p: string, msg: string) => `Pre-send check failed (${p}): ${msg}`,
    notSentPreflight: (p: string) => `Not sent: the pre-send check for ${p} failed, so nothing was posted anywhere.`,
    markedPosted: (at: string) => `the earlier send (${at}) was checked and is live — recorded as posted`,
    planBlocked: 'A plan that failed validation is never published.',
    notSentNoLedger: (reason: string) => `Not sent: the publish record cannot be written (${reason}). Fix it, then send again.`,
    tiktokCaption: 'The caption comes from the TikTok plan (text is ignored).',
  },
);

export function errorText(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 500);
}
