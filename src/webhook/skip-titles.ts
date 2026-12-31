/** Repository names match whatever their case, as on GitHub; titles do not. */
export const isSkippedTitle = (
  skipTitles: Record<string, string[]> | undefined,
  repo: string,
  title: string
): boolean =>
  Object.entries(skipTitles ?? {}).some(
    ([key, patterns]) =>
      (key === '*' || key.toLowerCase() === repo.toLowerCase()) &&
      patterns.some((pattern) => new RegExp(pattern).test(title))
  );
