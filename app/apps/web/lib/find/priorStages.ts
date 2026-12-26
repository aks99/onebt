// Prior Stages (6.5): the five described facts, validated the same way on the client and the server.

export interface StageInput { month: number | null; year: number | null; city: string; countryCode: string | null; organization: string; audienceSize: number | null; topic: string; resultLine: string; link: string }

export async function withOneRetry<T>(run: () => Promise<T>, succeeded: (value: T) => boolean): Promise<{ value: T; failed: boolean }> {
  let value = await run();
  if (succeeded(value)) return { value, failed: false };
  value = await run();
  return { value, failed: !succeeded(value) };
}

export function validateStage(s: StageInput): Record<string, string> {
  const e: Record<string, string> = {};
  if ((s.organization ?? "").trim().length < 2) e.organization = "Which organization or event?";
  if ((s.topic ?? "").trim().length < 5) e.topic = "What did you speak about, in one line?";
  if (s.year !== null && (!Number.isInteger(s.year) || s.year < 1950 || s.year > 2100)) e.year = "Check the year.";
  if (s.month !== null && (!Number.isInteger(s.month) || s.month < 1 || s.month > 12)) e.month = "Pick a month.";
  if (s.audienceSize !== null && (!Number.isInteger(s.audienceSize) || s.audienceSize < 0)) e.audienceSize = "Audience size must be a whole number, zero or more.";
  if (s.link && !/^https?:\/\/\S+$/i.test(s.link)) e.link = "A public link starts with http:// or https://. Leave it empty if there is none.";
  return e;
}
