// The workspace_v2 switch for server actions. A page checks it before it opens (openWorkspaceScreen), but an action can be
// called straight from a browser, so every workspace action asks here too. An action must answer, not redirect.

type Client = { from: (t: string) => any }; // eslint-disable-line @typescript-eslint/no-explicit-any
type Refusal = { ok: false; code: string; message: string };

/** Null when the workspace is on. A switch that could not be read is not "on": the member is asked to try again. */
export async function workspaceRefusal(sb: Client): Promise<Refusal | null> {
  const { data, error } = await sb.from("feature_flags").select("enabled").eq("key", "workspace_v2").maybeSingle();
  if (error) return { ok: false, code: "TRY_AGAIN", message: "We could not check that just now. Nothing was changed. Try again." };
  return data?.enabled === true ? null : { ok: false, code: "FEATURE_OFF", message: "This part of the workspace is switched off just now. Nothing was changed." };
}
