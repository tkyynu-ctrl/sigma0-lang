"""Σ0 lexer.

Symbols: ≔ λ ▷ ▽ ✓ ✗ ≫ ▸ ∧ ∨ ¬ ≤ ≥ ≠ →
ASCII identifiers are the canonical form (best token efficiency in the
Phase 1 measurements); non-ASCII identifiers are still accepted for
compatibility. Newlines separate statements. # starts a comment.
"""
from dataclasses import dataclass

from .errors import SigmaError

SYMBOLS = set("≔λ▷▽✓✗≫▸∧∨¬≤≥≠→!?:.,(){}[]<> =+-*/%;".replace(" ", ""))


@dataclass
class Token:
    kind: str  # INT / STR / IDENT / SYM / NEWLINE / EOF
    value: object
    line: int
    col: int


def tokenize(src):
    toks = []
    i, line, col = 0, 1, 1
    n = len(src)
    while i < n:
        c = src[i]
        if c in " \t\r":
            i += 1
            col += 1
            continue
        if c == "#":
            while i < n and src[i] != "\n":
                i += 1
                col += 1
            continue
        if c == "\n":
            toks.append(Token("NEWLINE", "\n", line, col))
            i += 1
            line += 1
            col = 1
            continue
        start_col = col
        if c.isdigit():
            j = i
            while j < n and src[j].isdigit():
                j += 1
            toks.append(Token("INT", int(src[i:j]), line, start_col))
            col += j - i
            i = j
            continue
        if c == '"':
            j = i + 1
            out = []
            while j < n and src[j] != '"':
                if src[j] == "\\" and j + 1 < n:
                    esc = src[j + 1]
                    out.append({"n": "\n", "t": "\t", '"': '"', "\\": "\\"}.get(esc, esc))
                    j += 2
                elif src[j] == "\n":
                    raise SigmaError("unterminated string", line, start_col, ja="文字列が閉じていない")
                else:
                    out.append(src[j])
                    j += 1
            if j >= n:
                raise SigmaError("unterminated string", line, start_col, ja="文字列が閉じていない")
            toks.append(Token("STR", "".join(out), line, start_col))
            col += (j + 1) - i
            i = j + 1
            continue
        if (c == "_" or c.isalpha()) and c not in SYMBOLS:
            j = i
            while j < n and (src[j] == "_" or src[j].isalnum()) \
                    and src[j] not in SYMBOLS:
                j += 1
            toks.append(Token("IDENT", src[i:j], line, start_col))
            col += j - i
            i = j
            continue
        if c in SYMBOLS:
            toks.append(Token("SYM", c, line, start_col))
            i += 1
            col += 1
            continue
        raise SigmaError(f"unknown character {c!r}", line, col,
                         ja=f"未知の文字 {c!r}")
    toks.append(Token("EOF", None, line, col))
    return toks
