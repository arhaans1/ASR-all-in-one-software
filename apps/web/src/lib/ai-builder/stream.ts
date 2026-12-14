/**
 * One message of a Build with AI chat from the browser (docs/AI-BUILDER.md): posts it to the turn route and calls
 * `onEvent` for each server-sent event (text, assistant, tool_start, tool_end, status, version, done, error).
 */
export type TurnEvent = Record<string, unknown> & { type: string };

export async function streamBuildTurn(subAccountId: string, sessionId: string, body: Record<string, unknown>, onEvent: (event: TurnEvent) => void, signal?: AbortSignal): Promise<void> {
  const res = await fetch(`/api/ai-build/${subAccountId}/${sessionId}/turn`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal });
  if (!res.ok || !res.body) {
    const err = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(err?.error ?? "The AI couldn't start. Try again.");
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let i: number;
    while ((i = buffer.indexOf("\n\n")) >= 0) {
      const chunk = buffer.slice(0, i);
      buffer = buffer.slice(i + 2);
      const line = chunk.split("\n").find((l) => l.startsWith("data: "));
      if (line) onEvent(JSON.parse(line.slice(6)) as TurnEvent);
    }
  }
}
