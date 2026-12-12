import kleur from "kleur";
import { M, log } from "./deploy-messages.js";
import { consumeDeployStream, DeployStreamError } from "./deploy-stream.js";
import { fetchWithTimeout, HTTP_STREAM_TIMEOUT_MS, readBodyWithTimeout } from "./lib/http.js";

const PHASE_ICON: Record<string, string> = {
  init: "🚀",
  verify: "🔍",
  notes: "📝",
  apply: "📤",
  promote: "🎯",
  done: "🎉",
  error: "❌",
};

export async function streamDeploy(webBase: string, token: string, body: object): Promise<void> {
  const res = await fetchWithTimeout(`${webBase}/api/deploy`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
    // SSE: signal 은 스트림을 다 읽을 때까지 유효하다 — 기본 30초면 파이프라인 도중에 잘린다.
  }, HTTP_STREAM_TIMEOUT_MS);

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(M().serverDeployFailed(res.status, text.slice(0, 200)));
  }

  const reader = res.body?.getReader();
  if (!reader) throw new Error(M().noSseStream);

  try {
    // 스트림 도중 상한이 지나면 reader.read() 가 날것의 AbortError 로 끊긴다 — 안내 메시지로 바꾼다.
    await readBodyWithTimeout(`${webBase}/api/deploy`, HTTP_STREAM_TIMEOUT_MS, () => consumeDeployStream(reader, (event) => {
      const icon = PHASE_ICON[event.phase] ?? "▸";
      const color = event.status === "done" ? kleur.green :
        event.status === "failed" ? kleur.red :
        event.status === "skipped" ? kleur.yellow : kleur.dim;
      log(`  ${icon} ${color(event.message)}`);
    }));
  } catch (error) {
    if (error instanceof DeployStreamError) {
      if (error.reason === "malformed") throw new Error(M().malformedSse, { cause: error });
      if (error.reason === "incomplete") throw new Error(M().incompleteSse, { cause: error });
    }
    throw error;
  }
}
