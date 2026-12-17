#!/usr/bin/env python3
"""Check a derivative's Backbone against DeepSeek's, tensor by tensor, without its maker's manifest.

    python3 -I verify-derivative-backbone.py --edited REGEX --count N BASE.safetensors DERIVED.safetensors

jcartu's WARMIND-1214 ships a DERIVATIVE.json that names the edited families and layers but not each
tensor's digests (1017's listed them, which ds4-native's `hf-backbone verify` checks). So this check
derives the edits from the rule the card states and compares the bytes themselves:

  - both files hold the same tensors, each with the same dtype, shape and length, and each file
    holds every byte its header promises (layout: a truncated file is refused, not read as edited);
  - exactly N tensor names match REGEX (the declared edits), and every one of them differs;
  - every other tensor is byte-identical to the base (no unlisted change).

The base is the Backbone hf-backbone fetched from DeepSeek's pinned revision, so "every other byte is
DeepSeek's" is checked against DeepSeek's own bytes. Standard library only. Exit 0 and one summary
line when the derivative passes, 1 with every finding otherwise, 2 for bad arguments.
"""

import argparse
import json
import os
import re
import struct
import sys
from collections.abc import Callable, Iterable, Mapping
from dataclasses import dataclass
from typing import BinaryIO

CHUNK = 64 * 1024 * 1024


@dataclass(frozen=True)
class Tensor:
    dtype: str
    shape: tuple[int, ...]
    begin: int
    end: int


Header = Mapping[str, Tensor]


# --- functional core ---------------------------------------------------------------------------


def parse_header(raw: bytes) -> Header:
    """A safetensors header's tensors (its __metadata__ left out), offsets relative to the data."""
    entries = json.loads(raw)
    return {
        name: Tensor(e["dtype"], tuple(e["shape"]), e["data_offsets"][0], e["data_offsets"][1])
        for name, e in entries.items()
        if name != "__metadata__"
    }


def layout_findings(base: Header, derived: Header) -> list[str]:
    """Tensors present in one file only, or present in both with another dtype, shape or length."""
    findings = []
    for name in sorted(base.keys() | derived.keys()):
        b, d = base.get(name), derived.get(name)
        if b is None or d is None:
            findings.append(f"layout: {name} is absent from the {'base' if b is None else 'derivative'}")
        elif (b.dtype, b.shape, b.end - b.begin) != (d.dtype, d.shape, d.end - d.begin):
            findings.append(f"layout: {name} is {b.dtype}{list(b.shape)} in the base, {d.dtype}{list(d.shape)} in the derivative")
    return findings


def size_findings(label: str, header: Header, data_start: int, file_size: int) -> list[str]:
    """A file shorter than its header's data: its tensors cannot all be read."""
    need = data_start + max((t.end for t in header.values()), default=0)
    return [] if file_size >= need else [f"layout: the {label} is {file_size} bytes, its header needs {need}"]


def edit_findings(names: Iterable[str], edited: re.Pattern[str], count: int, same: Callable[[str], bool]) -> list[str]:
    """The declared edits: exactly COUNT names match, each changed; every other tensor unchanged."""
    names = sorted(names)
    declared = {n for n in names if edited.fullmatch(n)}
    findings = [] if len(declared) == count else [f"declared: {len(declared)} tensors match the edit rule, not {count}"]
    for name in names:
        unchanged = same(name)
        if name in declared and unchanged:
            findings.append(f"not edited: {name} is the base's bytes, but the edit rule names it")
        elif name not in declared and not unchanged:
            findings.append(f"unlisted change: {name} differs from the base")
    return findings


# --- imperative shell --------------------------------------------------------------------------


def read_header(path: str) -> tuple[Header, int]:
    """The file's tensors and where its data begins."""
    with open(path, "rb") as f:
        (length,) = struct.unpack("<Q", f.read(8))
        return parse_header(f.read(length)), 8 + length


def same_bytes(fb: BinaryIO, base_data: int, fd: BinaryIO, derived_data: int, base: Header, derived: Header) -> Callable[[str], bool]:
    """Whether a tensor's bytes are equal in the two open files (their sizes are checked first)."""
    def same(name: str) -> bool:
        b, d = base[name], derived[name]
        fb.seek(base_data + b.begin)
        fd.seek(derived_data + d.begin)
        left = b.end - b.begin
        while left:
            n = min(CHUNK, left)
            if fb.read(n) != fd.read(n):
                return False
            left -= n
        return True

    return same


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--edited", required=True, help="the edited tensors' names, as a full-match regex")
    parser.add_argument("--count", required=True, type=int, help="how many tensors the rule must name")
    parser.add_argument("base")
    parser.add_argument("derived")
    args = parser.parse_args(argv)
    try:
        edited = re.compile(args.edited)
    except re.error as e:
        print(f"error: --edited is not a regex: {e}", file=sys.stderr)
        return 2

    base, base_data = read_header(args.base)
    derived, derived_data = read_header(args.derived)
    findings = (
        layout_findings(base, derived)
        + size_findings("base", base, base_data, os.path.getsize(args.base))
        + size_findings("derivative", derived, derived_data, os.path.getsize(args.derived))
    )
    if not findings:
        with open(args.base, "rb") as fb, open(args.derived, "rb") as fd:
            findings = edit_findings(base.keys(), edited, args.count, same_bytes(fb, base_data, fd, derived_data, base, derived))
    if findings:
        print("\n".join(findings), file=sys.stderr)
        return 1
    print(f"derivative OK: {len(base)} tensors, {args.count} edited as declared, every other tensor the base's bytes")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
