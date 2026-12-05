"""Finds the corner markers in raw.webm (cyan = start, magenta = cut) and exports a silent H.264 MP4."""
import subprocess, sys
ff, raw, out = sys.argv[1], sys.argv[2], sys.argv[3]
FPS = 25  # Playwright records at 25 fps
data = subprocess.run([ff, '-v', 'error', '-i', raw, '-vf', f'fps={FPS},crop=4:4:1:1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'],
                      capture_output=True).stdout
n = len(data) // 48
def colour(i):
    px = data[i * 48:(i * 48) + 3]
    r, g, b = px
    if r > 200 and g < 80 and b > 200: return 'magenta'
    if r < 80 and g > 200 and b > 200: return 'cyan'
    return None
marks = [colour(i) for i in range(n)]
start = next(i for i, c in enumerate(marks) if c == 'cyan')
start = max(i for i, c in enumerate(marks[:start + 30]) if c == 'cyan') + 1  # first frame after the cyan flash
# Contiguous magenta runs are cuts.
cuts, i = [], start
while i < n:
    if marks[i] == 'magenta':
        j = i
        while j + 1 < n and marks[j + 1] == 'magenta': j += 1
        cuts.append((i, j + 1)); i = j + 1
    else:
        i += 1
end = n - 1
t = lambda i: i / FPS
print(f'frames={n} start={t(start):.2f}s cuts={[(round(t(a),2), round(t(b),2)) for a,b in cuts]} end={t(end):.2f}s')
keep, cur = [], t(start) + 0.05
for a, b in cuts:
    keep.append((cur, t(a) - 0.04)); cur = t(b) + 0.04
keep.append((cur, t(end)))
fade = 0.25
f = [f"[0:v]trim=start={a:.3f}:end={b:.3f},setpts=PTS-STARTPTS,fps=30,format=yuv420p[v{i}]" for i, (a, b) in enumerate(keep)]
label, offset = 'v0', keep[0][1] - keep[0][0]
for k in range(1, len(keep)):
    f.append(f"[{label}][v{k}]xfade=transition=fade:duration={fade}:offset={offset - fade:.3f}[x{k}]")
    offset += (keep[k][1] - keep[k][0]) - fade
    label = f'x{k}'
r = subprocess.run([ff, '-y', '-v', 'error', '-i', raw, '-filter_complex', ';'.join(f), '-map', f'[{label}]', '-an',
                    '-c:v', 'libx264', '-preset', 'slow', '-crf', '19', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', out],
                   capture_output=True, text=True)
print('exit', r.returncode, r.stderr[-300:])
