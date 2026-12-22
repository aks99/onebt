export function hideEventDeadlines<T extends { application_deadline?: string | null; deadline_time?: string | null; deadline_timezone?: string | null; deadline_timezone_status?: string | null }>(event: T, sparkFree: boolean): T {
  return sparkFree ? { ...event, application_deadline: null, deadline_time: null, deadline_timezone: null, deadline_timezone_status: null } : event;
}
