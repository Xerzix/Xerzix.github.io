/** Runs at most `max` jobs at once; the rest wait their turn. */
export function limiter(max) {
  const queue = [];
  let running = 0;
  const next = () => {
    if (running >= max || !queue.length) return;
    running++;
    const { job, resolve, reject } = queue.shift();
    job().then(resolve, reject).finally(() => {
      running--;
      next();
    });
  };
  return (job) => new Promise((resolve, reject) => {
    queue.push({ job, resolve, reject });
    next();
  });
}
