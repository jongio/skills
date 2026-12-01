export function createDurationFormatter({ separator = " ", keepZeroUnits = true } = {}) {
  return function formatDuration(totalSeconds) {
    if (!Number.isInteger(totalSeconds) || totalSeconds < 0) {
      throw new RangeError("totalSeconds must be a non-negative integer");
    }

    const units = [
      ["h", Math.floor(totalSeconds / 3600)],
      ["m", Math.floor((totalSeconds % 3600) / 60)],
      ["s", totalSeconds % 60],
    ];
    const firstUnit = units.findIndex(([, value]) => value > 0);
    const parts = units.slice(firstUnit < 0 ? 2 : firstUnit);
    if (!keepZeroUnits) {
      while (parts.length > 1 && parts.at(-1)[1] === 0) parts.pop();
    }
    return parts.map(([name, value]) => `${value}${name}`).join(separator);
  };
}
