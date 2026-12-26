// Plain-word labels for the catalogue's stored values. The stored value stays as it is; only the words change.
export const EVENT_TYPE_LABEL: Record<string, string> = {
  standard: "Standard", university: "University", youth: "Youth", salon: "Salon (small event)", women: "Women", business: "Business", other: "Other",
};

export const CALL_STATUS_LABEL: Record<string, string> = {
  open: "Open", announced: "Opens soon", rolling: "Rolling (always open)", closed: "Closed", nomination: "By nomination",
  invitation_only: "Invitation only", stale: "Not checked recently", unknown: "Unknown",
};
