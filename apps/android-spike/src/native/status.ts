/** Messages shown on the connect screen, and how each kind is presented. */
export interface Status {
  kind: "info" | "error";
  message: string;
  /** True when what the user typed is the problem (not the network or the desktop). */
  invalidField: boolean;
}

export const infoStatus = (message: string): Status => ({ kind: "info", message, invalidField: false });
export const addressError = (message: string): Status => ({ kind: "error", message, invalidField: true });
export const connectionError = (message: string): Status => ({ kind: "error", message, invalidField: false });

export interface StatusPresentation {
  role: "status" | "alert";
  className: string;
  text: string;
  invalidField: boolean;
}

/** Errors are announced as alerts and say "Error:" so colour is never the only cue. */
export function statusPresentation(status: Status): StatusPresentation {
  const isError = status.kind === "error";
  return {
    role: isError ? "alert" : "status",
    className: `phone-banner ${isError ? "phone-banner--bad" : "connect-info"}`,
    text: isError ? `Error: ${status.message}` : status.message,
    invalidField: status.invalidField,
  };
}
