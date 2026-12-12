import readline from 'node:readline';
import { Writable } from 'node:stream';
import { setupMessages } from './setup-messages.js';

export interface SetupIO {
  interactive: boolean;
  ask(question: string, mode?: 'hidden' | 'optional'): Promise<string>;
  log(text: string): void;
  error(text: string): void;
}

export function createSetupTerminal(
  input: NodeJS.ReadableStream & { isTTY?: boolean }, output: NodeJS.WritableStream, onInterrupt: () => void,
) {
  const interactive = Boolean(input.isTTY);
  let muted = false;
  let closed = false;
  // Keep pasted secrets out of terminal output and readline's up-arrow history.
  const terminal = new Writable({
    write(chunk: Buffer, _encoding, done) {
      // Decide at keystroke time. A slow stdout must not defer this check past unmuting.
      if (!muted) output.write(chunk);
      done();
    },
  });
  const rl = readline.createInterface({ input, output: terminal, terminal: interactive, historySize: 0 });
  rl.on('SIGINT', onInterrupt);
  rl.once('close', () => { closed = true; });

  // A pipe can deliver several answers in one chunk, before the next question is asked.
  const lines = interactive ? undefined : rl[Symbol.asyncIterator]();
  const cancel = () => new Error(setupMessages().cancelled);
  const ask: SetupIO['ask'] = async (question, mode) => {
    if (lines) {
      output.write(question);
      const line = await lines.next();
      if (!line.done) return line.value.trim();
      if (mode === 'optional') return '';
      throw cancel();
    }
    if (closed) throw cancel();
    muted = mode === 'hidden';
    try {
      if (muted) output.write(question);
      return await new Promise<string>((resolve, reject) => {
        const onClose = () => reject(cancel());
        rl.once('close', onClose);
        rl.question(muted ? '' : question, (answer) => {
          rl.off('close', onClose);
          resolve(answer.trim());
        });
      });
    } finally {
      if (muted) output.write('\n');
      muted = false;
    }
  };
  return { interactive, ask, log: console.log, error: console.error, close: () => rl.close() };
}
