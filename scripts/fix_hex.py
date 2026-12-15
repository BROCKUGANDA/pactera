#!/usr/bin/env python3
"""Repair pass: restore the '#' prefix on bare 6-hex tokens introduced by retheme."""
import pathlib, re

ROOT = pathlib.Path("/home/z/my-project/src")
TOKENS = ["0B0E09","0F130B","121710","1A2214","222C1B","29331F","354229","141007",
          "E88A5C","58D9A0","DCB264","B49BD9","C97F52","62C795","DFA84E","E4656F",
          "EE9BA3","8FDCC0","82AEDC","F5F2E8","C8CCBB","97A18B","6E7A62","1A1206"]
pat = re.compile(r"(?<![#\wA-Fa-f0-9])(" + "|".join(TOKENS) + r")(?![\wA-Fa-f0-9])")
fixed = 0
for path in ROOT.rglob("*"):
    if path.suffix not in {".tsx", ".ts", ".css"}:
        continue
    text = path.read_text()
    new = pat.sub(r"#\1", text)
    if new != text:
        path.write_text(new)
        fixed += 1
        print(f"fixed {path.relative_to(ROOT.parent)}")
print(f"--- {fixed} files repaired")
