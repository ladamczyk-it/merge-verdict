// The object is the seam the spec watches the output through.
export const stderr = { write: console.error.bind(console) };

// The line @octokit/plugin-request-log writes for a failed request.
const requestLine = /^([A-Z]+ \S+) - (\d{3}) with id (\S+) in \d+ms$/;

// The stderr digest groups lines with digit runs blanked, so a status is spelled out to stay apart.
const digitWords = 'zero one two three four five six seven eight nine'.split(' ');
const spell = (status: string): string => [...status].map((d) => digitWords[Number(d)]).join('-');

console.error = (...args: unknown[]): void => {
  const [line] = args;

  stderr.write(
    ...(args.length === 1 && typeof line === 'string'
      ? [
          line.replace(
            requestLine,
            (_, request: string, status: string, id: string) =>
              `${request} - ${spell(status)} with id ${id} in #ms`
          ),
        ]
      : args)
  );
};
