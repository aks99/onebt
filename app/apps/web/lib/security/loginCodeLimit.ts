import { supabaseAdmin } from "@/lib/supabase/admin";
import { LIMITS, clientAddress, subjectHash, underLimit } from "./rateLimit";

// Tries at a typed login code (P1-H2), counted per email address and per visitor with the shared limiter. Fails
// closed like its neighbours: if the limiter cannot be reached the try is refused. Kept out of the server action file
// so that no action builds the service-role client itself.
export async function loginCodeAllowed(email: string, requestHeaders: Headers): Promise<boolean> {
  const db = supabaseAdmin();
  const request = new Request("http://local.invalid", { headers: requestHeaders });
  return (await underLimit(db, "login_code", subjectHash(email), LIMITS.loginCodePerEmail))
    && (await underLimit(db, "login_code:ip", subjectHash(clientAddress(request)), LIMITS.loginCodePerAddress));
}
