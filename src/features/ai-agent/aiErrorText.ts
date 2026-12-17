import { userErrorText } from "../../userErrorText";

export function aiErrorMessage(error: unknown): string {
  const text = userErrorText(error);
  return text.replace(/^Error invoking remote method '[^']+': (?:[A-Za-z]*Error: )?/, "");
}

export function errorText(reason: unknown): string {
  return aiErrorMessage(reason).replace(/^\[[A-Z_]+\]\s*/, "").replace(/（可重试）$/, "");
}
