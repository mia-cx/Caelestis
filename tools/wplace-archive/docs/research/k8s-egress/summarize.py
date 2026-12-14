"""summarize.py <label> <workdir>: one TSV result line from samples.tsv and archiver.log."""
import os
import re
import sys

label, work = sys.argv[1], sys.argv[2]
rows = [(lambda v: (v[0] / 1000, *v[1:]))(tuple(map(float, l.split()))) for l in open(os.path.join(work, "samples.tsv")) if l.strip()]
tick = os.sysconf("SC_CLK_TCK")
log = open(os.path.join(work, "archiver.log")).read()
rates = [float(m) for m in re.findall(r"^(\d+) req/s", log, re.M)]
stopped = re.search(r"stopped\. (.*)", log)
peak = max(r[1] for r in rows) / 1024
end = rows[-1]
mid = sorted(r[1] for r in rows)[len(rows) // 2] / 1024
# CPU over the steady window: from the first sample at >= 10 s to the last sample.
win = [r for r in rows if r[0] >= 10] or rows
cpu = (win[-1][2] - win[0][2]) / tick / max(win[-1][0] - win[0][0], 1e-9)
learned = os.path.join(work, "archive", "learned.bin")
size = os.path.getsize(learned) / 1e6 if os.path.exists(learned) else 0
print(
    f"{label}\tpeak_rss_mib={peak:.1f}\tp50_rss_mib={mid:.1f}\tend_rss_mib={end[1]/1024:.1f}\tcpu_cores={cpu:.3f}"
    f"\tthreads={int(end[3])}\twall_s={end[0]:.0f}\treq_s={'/'.join(f'{r:.0f}' for r in rates)}"
    f"\tlearned_mb={size:.1f}\t{stopped.group(1) if stopped else 'NO STOP LINE'}"
)
