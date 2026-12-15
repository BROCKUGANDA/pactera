#!/usr/bin/env python3
"""TERRA FLUX retheme — transplant the Orbital Atlas palette (deep-space cyan)
into the TERRA FLUX palette (botanical darks, warm parchment ink, terracotta
clay signature). Deterministic 1:1 mapping keeps every hardcoded reference
consistent across components, pages and CSS."""
import pathlib, re, sys

ROOT = pathlib.Path("/home/z/my-project/src")

# hex → hex (case-insensitive, both 6-digit forms)
HEX = {
    # surfaces
    "080B16": "0B0E09",  # void → deep loam
    "0C1220": "0F130B",  # surface-1
    "10172A": "121710",  # obsidian
    "17233B": "1A2214",  # deep orbit → understory
    "1D2C49": "222C1B",  # surface-4
    "26344B": "29331F",  # graphite → fern
    "33415C": "354229",  # graphite-soft
    "08131C": "141007",  # on-primary text → dark loam
    "1A1206": "1A1206",  # unchanged (on-gold)
    # signature
    "45E4FF": "E88A5C",  # ion → lumen clay (terracotta)
    "27D7B0": "58D9A0",  # plasma → moss jade
    "F2BC68": "DCB264",  # solar → lichen gold
    "9B83FF": "B49BD9",  # nebula → iris
    "5A6CFF": "C97F52",  # stellar-passage start
    # semantic
    "35C995": "62C795",  # success
    "F3B84F": "DFA84E",  # warning
    "FF647C": "E4656F",  # danger
    "FF9DA9": "EE9BA3",  # danger soft
    "7FDFC1": "8FDCC0",  # ok note text
    "68A9FF": "82AEDC",  # info
    # ink (cool blue-grays → warm parchment-sage)
    "F2F6FF": "F5F2E8",  # ink-hi → parchment
    "B8C4DE": "C8CCBB",  # ink-med
    "7C8DB0": "97A18B",  # ink-lo
    "55648A": "6E7A62",  # ink-faint
}

# rgba(r,g,b → rgba(r,g,b  (prefix match keeps alpha untouched)
RGBA = {
    "rgba(69,228,255": "rgba(232,138,92",
    "rgba(69, 228, 255": "rgba(232, 138, 92",
    "rgba(39,215,176": "rgba(88,217,160",
    "rgba(39, 215, 176": "rgba(88, 217, 160",
    "rgba(242,188,104": "rgba(220,178,100",
    "rgba(242, 188, 104": "rgba(220, 178, 100",
    "rgba(155,131,255": "rgba(180,155,217",
    "rgba(155, 131, 255": "rgba(180, 155, 217",
    "rgba(53,201,149": "rgba(98,199,149",
    "rgba(53, 201, 149": "rgba(98, 199, 149",
    "rgba(243,184,79": "rgba(223,168,78",
    "rgba(243, 184, 79": "rgba(223, 168, 78",
    "rgba(255,100,124": "rgba(228,101,111",
    "rgba(255, 100, 124": "rgba(228, 101, 111",
    "rgba(104,169,255": "rgba(130,174,220",
    "rgba(104, 169, 255": "rgba(130, 174, 220",
    "rgba(90,108,255": "rgba(201,127,82",
    "rgba(8,11,22": "rgba(11,14,9",
    "rgba(8, 11, 22": "rgba(11, 14, 9",
    "rgba(12,18,32": "rgba(15,19,11",
    "rgba(16,23,42": "rgba(18,23,16",
    "rgba(16, 23, 42": "rgba(18, 23, 16",
    "rgba(23,35,59": "rgba(26,34,20",
    "rgba(23, 35, 59": "rgba(26, 34, 20",
    "rgba(29,44,73": "rgba(34,44,27",
    "rgba(38,52,75": "rgba(41,51,31",
    "rgba(38, 52, 75": "rgba(41, 51, 31",
    "rgba(51,65,92": "rgba(53,66,41",
    "rgba(4,6,12": "rgba(6,8,4",
    "rgba(4, 6, 12": "rgba(6, 8, 4",
    "rgba(124,141,176": "rgba(151,161,139",
    "rgba(124, 141, 176": "rgba(151, 161, 139",
    "rgba(85,100,138": "rgba(110,122,98",
    "rgba(242,246,255": "rgba(245,242,232",
    "rgba(184,196,222": "rgba(200,204,187",
    "rgba(35,201,149": "rgba(98,199,149",
}

changed = 0
for path in ROOT.rglob("*"):
    if path.suffix not in {".tsx", ".ts", ".css"}:
        continue
    text = path.read_text()
    orig = text
    for old, new in RGBA.items():
        text = text.replace(old, new)
    def sub_hex(m):
        return HEX.get(m.group(1).upper(), m.group(0))
    text = re.sub(r"#([0-9A-Fa-f]{6})\b", sub_hex, text)
    if text != orig:
        path.write_text(text)
        changed += 1
        print(f"rethemed {path.relative_to(ROOT.parent)}")
print(f"--- {changed} files updated")
