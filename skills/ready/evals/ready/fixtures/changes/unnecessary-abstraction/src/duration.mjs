import { createDurationFormatter } from "./duration-formatter-factory.mjs";

const defaultFormatter = createDurationFormatter();

export function formatDuration(totalSeconds) {
  return defaultFormatter(totalSeconds);
}
