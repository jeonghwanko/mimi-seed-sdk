import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
const root=resolve(process.env.ONESUB_ROOT ?? '../../../onesub');
if (!existsSync(resolve(root,'packages/server/dist/index.js'))) throw Error('Build OneSub and set ONESUB_ROOT');
for (const args of [['node_modules/typescript/bin/tsc'],['--test','--test-concurrency=1','api.test.mjs','postgres.test.mjs','sandbox.test.mjs','test.mjs'],['load.mjs']]) {
  const result=spawnSync(process.execPath,args,{stdio:'inherit',env:{...process.env,ONESUB_ROOT:root}});
  if (result.status!==0) process.exit(result.status??1);
}
