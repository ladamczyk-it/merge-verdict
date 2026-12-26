// The object is the seam the spec watches the output through.
export const stderr = { write: console.error.bind(console) };

// The line @octokit/plugin-request-log writes for a failed request.
const requestLine = /^([A-Z]+ \S+) - \d{3} with id (\S+) in \d+ms$/;

console.error = (...args: unknown[]): void => {
  const [line] = args;

  stderr.write(
    ...(args.length === 1 && typeof line === 'string'
      ? [line.replace(requestLine, '$1 - # with id $2 in #ms')]
      : args)
  );
};
