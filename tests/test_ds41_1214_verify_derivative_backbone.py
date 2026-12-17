#!/usr/bin/env python3
"""Unit tests for scripts/inference/deepseek/ds41-1214-native/verify-derivative-backbone.py.

Small safetensors files made here stand in for DeepSeek's Backbone and a derivative's. The tests
prove: a derivative that edits exactly the declared tensors passes; one that also changes another
tensor, leaves a declared one alone, holds another layout or is cut short fails and names it; a rule
matching the wrong number of tensors fails. Standard library only:

    python3 -I tests/test_ds41_1214_verify_derivative_backbone.py
"""

import importlib.util
import io
import json
import pathlib
import re
import struct
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout

ROOT = pathlib.Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts" / "inference" / "deepseek" / "ds41-1214-native" / "verify-derivative-backbone.py"
spec = importlib.util.spec_from_file_location("verify_derivative_backbone", SCRIPT)
vdb = importlib.util.module_from_spec(spec)
spec.loader.exec_module(vdb)

# The WARMIND-1214 rule from pins.sh, over a toy model of 6 layers where layers 1-4 are edited.
RULE = r"layers\.([1-4])\.(attn\.wo_b|ffn\.shared_experts\.w2)\.(weight|scale)"
NAMES = [f"layers.{i}.{t}.{p}" for i in range(6) for t in ("attn.wo_b", "ffn.shared_experts.w2", "attn.wq") for p in ("weight", "scale")]
DECLARED = [n for n in NAMES if re.fullmatch(RULE, n)]


def safetensors(tensors: dict[str, bytes], dtype: str = "F8_E4M3") -> bytes:
    header, at, data = {"__metadata__": {"source": "test"}}, 0, b""
    for name, payload in tensors.items():
        header[name] = {"dtype": dtype, "shape": [len(payload)], "data_offsets": [at, at + len(payload)]}
        at += len(payload)
        data += payload
    raw = json.dumps(header).encode()
    return struct.pack("<Q", len(raw)) + raw + data


def payload(name: str, edited: bool = False) -> bytes:
    seed = (name + ("!" if edited else "")).encode()
    return (seed * 8)[:64]


BASE = {n: payload(n) for n in NAMES}


class VerifyDerivativeBackbone(unittest.TestCase):
    def run_check(self, derived: dict[str, bytes], count: int = len(DECLARED), base: bytes | None = None):
        with tempfile.TemporaryDirectory() as d:
            b, v = pathlib.Path(d, "base.safetensors"), pathlib.Path(d, "derived.safetensors")
            b.write_bytes(base if base is not None else safetensors(BASE))
            v.write_bytes(safetensors(derived) if isinstance(derived, dict) else derived)
            out, err = io.StringIO(), io.StringIO()
            with redirect_stdout(out), redirect_stderr(err):
                status = vdb.main(["--edited", RULE, "--count", str(count), str(b), str(v)])
            return status, out.getvalue(), err.getvalue()

    def warmind(self) -> dict[str, bytes]:
        return {n: payload(n, edited=n in DECLARED) for n in NAMES}

    def test_exactly_the_declared_edits_pass(self):
        status, out, err = self.run_check(self.warmind())
        self.assertEqual((status, err), (0, ""))
        self.assertIn(f"{len(NAMES)} tensors, {len(DECLARED)} edited as declared", out)

    def test_an_unlisted_change_fails(self):
        derived = self.warmind()
        derived["layers.0.attn.wq.weight"] = payload("layers.0.attn.wq.weight", edited=True)
        status, _, err = self.run_check(derived)
        self.assertEqual(status, 1)
        self.assertIn("unlisted change: layers.0.attn.wq.weight", err)

    def test_a_declared_tensor_left_alone_fails(self):
        derived = self.warmind()
        derived["layers.2.attn.wo_b.scale"] = BASE["layers.2.attn.wo_b.scale"]
        status, _, err = self.run_check(derived)
        self.assertEqual(status, 1)
        self.assertIn("not edited: layers.2.attn.wo_b.scale", err)

    def test_the_rule_must_name_the_stated_count(self):
        status, _, err = self.run_check(self.warmind(), count=len(DECLARED) + 1)
        self.assertEqual(status, 1)
        self.assertIn(f"declared: {len(DECLARED)} tensors match the edit rule, not {len(DECLARED) + 1}", err)

    def test_another_layout_fails_before_any_byte_is_read(self):
        derived = self.warmind()
        del derived["layers.5.attn.wq.scale"]
        status, _, err = self.run_check(derived)
        self.assertEqual(status, 1)
        self.assertIn("layout: layers.5.attn.wq.scale is absent from the derivative", err)
        status, _, err = self.run_check(safetensors(self.warmind(), dtype="BF16"))
        self.assertEqual(status, 1)
        self.assertIn("layout: layers.0.attn.wo_b.weight is F8_E4M3[64] in the base, BF16[64] in the derivative", err)

    def test_a_truncated_derivative_is_refused_not_read_as_edited(self):
        # Cut inside a declared tensor's bytes: a short read must not pass for an edit.
        whole = safetensors(self.warmind())
        status, _, err = self.run_check(whole[:-10])
        self.assertEqual(status, 1)
        self.assertIn("layout: the derivative is", err)
        self.assertIn("its header needs", err)

    def test_a_bad_rule_is_an_argument_error(self):
        with redirect_stderr(io.StringIO()):
            self.assertEqual(vdb.main(["--edited", "(", "--count", "1", "a", "b"]), 2)

    def test_edit_findings_is_pure_over_a_same_predicate(self):
        unchanged = {n for n in NAMES if n not in DECLARED}
        self.assertEqual(vdb.edit_findings(NAMES, re.compile(RULE), len(DECLARED), unchanged.__contains__), [])


if __name__ == "__main__":
    unittest.main()
