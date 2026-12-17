#!/usr/bin/env python3
"""제안서(docs/proposal/index.html)를 줄 번호와 함께 읽을 수 있는 텍스트로 뽑는다."""
import html, pathlib, re, sys
src = pathlib.Path(__file__).resolve().parent.parent / "docs/proposal/index.html"
s = src.read_text()
t = re.sub(r"<style.*?</style>|<script.*?</script>", "", s, flags=re.S)
t = re.sub(r"<(br|/p|/li|/tr|/h\d|/div|/section)[^>]*>", "\n", t)
t = re.sub(r"<[^>]+>", " ", t)
t = html.unescape(t)
t = re.sub(r"[ \t]+", " ", t)
t = re.sub(r"\n\s*\n+", "\n", t)
sys.stdout.write(t)
