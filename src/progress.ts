/**
 * What the person (or the screen recording) sees while it runs. In a
 * terminal, counters update in place on one line; when the output is piped
 * (Claude Code runs it this way), they print a line every tenth of the way.
 */
export type Reporter = {
  tty: boolean;
  line(text: string): void;
  /** A counter's current state; `final` ends its line. */
  status(text: string, final?: boolean): void;
};

export function consoleReporter(stream: NodeJS.WriteStream = process.stdout): Reporter {
  const tty = !!stream.isTTY;
  let open = false;
  return {
    tty,
    line(text) {
      if (open) stream.write("\n");
      open = false;
      stream.write(`${text}\n`);
    },
    status(text, final) {
      if (!tty) {
        stream.write(`${text}\n`);
        return;
      }
      stream.write(`\r\x1b[2K${text}`);
      open = !final;
      if (final) stream.write("\n");
    },
  };
}

/** Collects lines, for tests. */
export function memoryReporter(): Reporter & { lines: string[] } {
  const lines: string[] = [];
  return { tty: false, lines, line: (t) => lines.push(t), status: (t) => lines.push(t) };
}

/** Counts up to `total`, reporting in place on a terminal, else at every tenth. */
export function counter(r: Reporter, total: number, render: (done: number) => string): { tick(): void; finish(): void } {
  let done = 0;
  let lastTenth = -1;
  let finished = false;
  return {
    tick() {
      done++;
      const tenth = Math.floor((done * 10) / Math.max(total, 1));
      if (done >= total) return this.finish();
      if (r.tty || tenth !== lastTenth) {
        lastTenth = tenth;
        r.status(render(done));
      }
    },
    finish() {
      if (finished) return;
      finished = true;
      r.status(render(done), true);
    },
  };
}
