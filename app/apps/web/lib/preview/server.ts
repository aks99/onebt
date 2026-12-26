import { headers } from "next/headers";
import { PREVIEW_HEADER, isPreviewEnabled, parsePreviewRole, type PreviewRole } from "./gate";
import { previewClient, type PreviewClient } from "./client";

// Server-side entry to the preview roles. The role of a request is whatever the middleware wrote in the internal
// header after removing any copy the client sent; this file only reads it, and only while the gate is open.
// With the gate closed nothing here touches the request at all, so no page becomes dynamic because of it.

/** The preview role of the current request, or null. Null whenever the gate is closed, whatever the header says. */
export async function activePreviewRole(): Promise<PreviewRole | null> {
  if (!isPreviewEnabled()) return null;
  try {
    return parsePreviewRole((await headers()).get(PREVIEW_HEADER));
  } catch {
    return null; // outside a request (a build step, a script, a test)
  }
}

/** The sample-data client for the current request, or null when no preview role is active. */
export async function previewSupabase(): Promise<PreviewClient | null> {
  const role = await activePreviewRole();
  return role ? previewClient(role) : null;
}

/**
 * `real()` unless a preview role is active, in which case the sample-data client stands in for it and `real` is
 * never called. Used where a page or a server action a preview visitor can reach asks for the service-role
 * client: `await orPreview(supabaseAdmin)`. Webhooks, cron routes, billing and the AI runner do not use this, so a
 * preview request can never stand in for the service role there.
 */
export async function orPreview<T>(real: () => T): Promise<T> {
  const preview = await previewSupabase();
  return preview ? (preview as unknown as T) : real();
}
