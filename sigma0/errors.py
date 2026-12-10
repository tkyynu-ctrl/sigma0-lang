"""Error type for Σ0.

Every error carries a position (line/column) and a message in English
(default) plus an optional Japanese translation. The active language is
selected with set_lang(); the CLI exposes it as --lang {en,ja}.
"""

_lang = "en"


def set_lang(lang):
    global _lang
    _lang = lang if lang in ("en", "ja") else "en"


def get_lang():
    return _lang


class SigmaError(Exception):
    def __init__(self, message, line=None, col=None, ja=None):
        super().__init__(message)
        self._en = message
        self._ja = ja
        self.line = line
        self.col = col

    @property
    def message(self):
        if _lang == "ja" and self._ja is not None:
            return self._ja
        return self._en

    def format(self, filename=None):
        loc = ""
        if filename:
            loc += f"{filename}:"
        if self.line is not None:
            loc += f"{self.line}:{self.col}: "
        elif loc:
            loc += " "
        prefix = "エラー" if _lang == "ja" else "error"
        return f"{prefix}: {loc}{self.message}"
