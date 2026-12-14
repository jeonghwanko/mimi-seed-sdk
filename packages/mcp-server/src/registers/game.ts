import { z } from 'zod';
import type { ToolRegistrar } from '../lib/tool-registrar.js';
import { jsonResult } from '../lib/mcp-response.js';
import { gameAdmin } from '../game/tools.js';

export function registerGameTools(server: ToolRegistrar) {
  const uid = z.string().min(1).max(128);
  const grant = {
    uid,
    id: z.string().regex(/^[a-zA-Z0-9_-]{8,80}$/).describe('작업별 고유 ID. 재시도 시 같은 ID 사용'),
    rewards: z.record(z.string().regex(/^(gold|freeDiamonds|energy|mana|cores|slots|item:[a-z0-9_-]{1,64})$/), z.number().int().positive()),
  };
  server.tool('game_get_player', '게임 계정 재화, 인벤토리, 출석 및 우편 조회', { uid },
    async ({ uid }) => jsonResult(await gameAdmin('player', { uid })));
  server.tool('game_send_mail', '한 계정에 만료 시각이 있는 보상 우편 발송',
    { ...grant, title: z.string().min(1).max(120), expires: z.number().int().positive().describe('UTC Unix seconds') },
    async input => jsonResult(await gameAdmin('mail', input)));
  server.tool('game_grant_reward', '한 계정에 무료 재화 및 아이템 즉시 지급', grant,
    async input => jsonResult(await gameAdmin('grant', input)));
}
