/** Runs at once when `date` is not ahead. The timer is lost on a restart, and doesn't delay one. */
export const runAt = (date: Date, run: () => void): void => {
  const wait = date.getTime() - Date.now();

  if (wait <= 0) {
    run();
    return;
  }

  // A little late, because a timer may fire a millisecond before the clock shows the time.
  setTimeout(run, wait + 10).unref();
};
