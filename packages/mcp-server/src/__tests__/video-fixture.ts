import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach } from 'vitest';
import { addLocalAsset, buildTimeline } from '../video/project.js';
import type { VideoProject } from '../video/types.js';

const dirs: string[] = [];
export const PROJECT_ID = '00000000-0000-4000-8000-000000000001';

export function temporaryVideoDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mimi-seed-video-'));
  dirs.push(dir);
  return dir;
}

export function fixtureProject(
  { width = 1080, height = 1920, fps = 30 } = {},
): string {
  const dir = temporaryVideoDir();
  mkdirSync(path.join(dir, 'assets', 'local'), { recursive: true });
  mkdirSync(path.join(dir, 'render'), { recursive: true });
  mkdirSync(path.join(dir, '.jobs'), { recursive: true });
  const project: VideoProject = {
    version: 1,
    projectId: PROJECT_ID,
    title: 'Test',
    story: 'A test story',
    language: 'ko',
    createdAt: new Date(0).toISOString(),
    settings: {
      aspectRatio: '9:16',
      width,
      height,
      fps,
      targetDurationSec: 5,
    },
    scenes: [{
      id: 'scene-1',
      durationSec: 5,
      narration: '',
      onScreenText: '',
      visualPrompt: 'test visual',
      searchQuery: 'test',
    }],
  };
  writeFileSync(path.join(dir, 'project.json'), JSON.stringify(project));
  writeFileSync(path.join(dir, 'assets.json'), JSON.stringify({ version: 1, projectId: PROJECT_ID, assets: [] }));
  return dir;
}

export function createRenderFixture(): string {
  const projectDir = fixtureProject();
  const source = path.join(projectDir, 'source.png');
  writeFileSync(source, Buffer.from('fake image'));
  const asset = addLocalAsset({
    projectDir,
    filePath: source,
    kind: 'image',
    sourceType: 'user-owned',
    license: 'Owned by test user',
  });
  buildTimeline(projectDir, [
    { id: 'scene-1', assetId: asset.id, durationSec: 2.5, onScreenText: '첫 장면' },
    { id: 'scene-2', assetId: asset.id, durationSec: 2.5, onScreenText: '둘째 장면' },
  ]);
  return projectDir;
}

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});
