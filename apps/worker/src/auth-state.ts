/**
 * Baileys' authentication state (WhatsApp Web credentials and signal keys) kept in the database
 * instead of files, so a restart or a new server keeps the client's WhatsApp linked.
 */
import { BufferJSON, initAuthCreds, proto, type AuthenticationCreds, type AuthenticationState, type SignalDataTypeMap } from "@whiskeysockets/baileys";
import type { WorkerStore } from "./store";

export async function dbAuthState(store: WorkerStore, channelId: string): Promise<{ state: AuthenticationState; saveCreds: () => Promise<void> }> {
  const parse = (s: string | undefined) => (s === undefined ? undefined : JSON.parse(s, BufferJSON.reviver));
  const json = (v: unknown) => JSON.stringify(v, BufferJSON.replacer);
  const creds: AuthenticationCreds = parse((await store.read(channelId, ["creds"])).creds) ?? initAuthCreds();
  return {
    state: {
      creds,
      keys: {
        async get<T extends keyof SignalDataTypeMap>(type: T, ids: string[]) {
          const found = await store.read(channelId, ids.map((id) => `${type}-${id}`));
          const out: { [id: string]: SignalDataTypeMap[T] } = {};
          for (const id of ids) {
            let value = parse(found[`${type}-${id}`]);
            if (value !== undefined && type === "app-state-sync-key") value = proto.Message.AppStateSyncKeyData.fromObject(value);
            if (value !== undefined) out[id] = value;
          }
          return out;
        },
        async set(data) {
          const values: Record<string, string | null> = {};
          for (const type of Object.keys(data) as (keyof SignalDataTypeMap)[]) {
            for (const [id, value] of Object.entries(data[type] ?? {})) values[`${type}-${id}`] = value ? json(value) : null;
          }
          await store.write(channelId, values);
        },
      },
    },
    saveCreds: () => store.write(channelId, { creds: json(creds) }),
  };
}
