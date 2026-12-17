# 메뉴 막대 아이콘(아기 곰, こぐま)을 그린다. 18pt 정사각 canvas, supersampling으로 곡선을 매끈하게.
# 쓰는 법: python3 scripts/tray-icon.py assets
import math, zlib, struct, sys
S = 18.0
def ell(x, y, cx, cy, rx, ry):
    return ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 < 1
def sup(x, y, cx, cy, rx, ry, n=2.5):
    return abs((x - cx) / rx) ** n + abs((y - cy) / ry) ** n < 1
def rot(x, y, deg, cx=9, cy=9.5):
    t = math.radians(deg); dx, dy = x - cx, y - cy
    return cx + dx * math.cos(t) + dy * math.sin(t), cy - dx * math.sin(t) + dy * math.cos(t)
def inside(x, y):
    x, y = rot(x, y, -6)   # 살짝 갸웃한 기울기
    head = sup(x, y, 9, 10.6, 7.6, 6.5) or ell(x, y, 3.7, 5.2, 2.7, 2.7) or ell(x, y, 14.3, 5.2, 2.7, 2.7)
    return head and not (ell(x, y, 6.4, 10.6, 1.15, 1.8) or ell(x, y, 11.6, 10.6, 1.15, 1.8))
def alpha(px, py, scale, ss=6):
    return sum(inside((px + (i + .5) / ss) / scale, (py + (j + .5) / ss) / scale) for i in range(ss) for j in range(ss)) / (ss * ss)
def chunk(t, d): return struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d))
def write(name, scale, mul=1.0):
    n = int(S * scale); raw = b''
    for py in range(n):
        raw += b'\0' + b''.join(bytes((0, 0, 0, round(alpha(px, py, scale) * mul * 255))) for px in range(n))
    open(name, 'wb').write(b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', n, n, 8, 6, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(raw)) + chunk(b'IEND', b''))
out = sys.argv[1]
write(f'{out}/trayTemplate.png', 1); write(f'{out}/trayTemplate@2x.png', 2)
write(f'{out}/trayOffTemplate.png', 1, .4); write(f'{out}/trayOffTemplate@2x.png', 2, .4)
